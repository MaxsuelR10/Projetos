const origin = 'https://api.pluggy.ai';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const failure = (status, message = 'Não foi possível consultar o MeuPluggy.') =>
  Object.assign(new Error(message), {status: 502, upstreamStatus: status});

export function createPluggyClient({clientId, clientSecret, fetcher = fetch}) {
  let apiKey, expires = 0, authenticating;

  async function request(path, options = {}, deadline) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const remaining = deadline - Date.now();
      if (remaining < 1000) throw failure(504, 'A leitura excedeu o tempo disponível. Tente novamente.');
      let response;
      try {
        response = await fetcher(origin + path, {
          ...options, redirect: 'error', signal: AbortSignal.timeout(Math.min(remaining, 12000)),
        });
      } catch {
        if (attempt === 2) throw failure(503);
        await sleep(250 * 2 ** attempt);
        continue;
      }
      if (response.ok) {
        try { return await response.json(); } catch { throw failure(502); }
      }
      if (attempt === 2 || (response.status !== 429 && response.status < 500)) throw failure(response.status);
      const header = response.headers.get('retry-after');
      const retry = header ? (/^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now()) : 0;
      const pause = Math.max(250 * 2 ** attempt, Number.isFinite(retry) ? retry : 0);
      if (pause > 8000) throw failure(response.status);
      await sleep(pause);
    }
  }

  async function authenticate(deadline) {
    if (expires > Date.now()) return apiKey;
    authenticating ??= (async () => {
      const data = await request('/auth', {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({clientId, clientSecret}),
      }, deadline);
      if (typeof data?.apiKey !== 'string' || !data.apiKey) throw failure(502);
      apiKey = data.apiKey;
      expires = Date.now() + 110 * 60_000;
      return apiKey;
    })().finally(() => { authenticating = undefined; });
    return authenticating;
  }

  async function get(path, query, deadline) {
    const url = path + (query ? '?' + new URLSearchParams(query) : '');
    const key = await authenticate(deadline);
    try { return await request(url, {headers: {'X-API-KEY': key}}, deadline); }
    catch (error) {
      if (error.upstreamStatus !== 401) throw error;
      if (apiKey === key) expires = 0;
      return request(url, {headers: {'X-API-KEY': await authenticate(deadline)}}, deadline);
    }
  }

  async function list(path, query, deadline, cursor = false) {
    const rows = [], seen = new Set();
    let params = query;
    for (let index = 1; index <= 500; index++) {
      const page = await get(path, params, deadline);
      if (!Array.isArray(page?.results)) throw failure(502);
      rows.push(...page.results);
      if (!cursor) {
        if (!Number.isInteger(page.totalPages) || page.totalPages < 0) throw failure(502);
        if (index >= page.totalPages) return rows;
        params = {...query, page: index + 1};
        continue;
      }
      if (page.next === null) return rows;
      if (typeof page.next !== 'string' || !page.next.startsWith('?')) throw failure(502);
      const after = new URLSearchParams(page.next.slice(1)).get('after');
      if (!after || seen.has(after)) throw failure(502);
      seen.add(after);
      params = {...query, after};
    }
    throw failure(502, 'O volume de dados excede o limite da sincronização.');
  }

  async function item(id, deadline) {
    const data = await get('/items/' + encodeURIComponent(id), null, deadline);
    if (data?.id !== id) throw failure(502);
    return data;
  }
  async function snapshot(id, deadline, startDate) {
    const connection = await item(id, deadline);
    if (connection.status !== 'UPDATED') return {connection};
    const accounts = await list('/accounts', {itemId: id}, deadline);
    const transactions = [], bills = [];
    const unavailable = [];
    async function optional(read, product) {
      try { return await read(); }
      catch (error) {
        if (![403, 404, 422].includes(error.upstreamStatus)) throw error;
        unavailable.push(product);
        return [];
      }
    }
    for (const account of accounts) {
      if (account.itemId !== id || typeof account.id !== 'string') throw failure(502);
      if (account.type !== 'BANK' && account.subtype !== 'CREDIT_CARD') continue;
      // Card transactions may predate the cutoff and be linked to future bills.
      const query = account.type === 'BANK' && startDate
        ? {accountId:account.id,dateFrom:startDate} : {accountId:account.id};
      const rows = await list('/v2/transactions',query,deadline,true);
      if (rows.some(row => row.accountId !== account.id)) throw failure(502);
      transactions.push(...rows);
      if (account.subtype === 'CREDIT_CARD') {
        const statements = await optional(() => list('/bills', {accountId: account.id}, deadline), 'Faturas');
        bills.push(...statements.map(bill => ({...bill, accountId: account.id})));
      }
    }
    const investments = await optional(() => list('/v2/investments', {itemId: id}, deadline, true), 'Investimentos');
    if (investments.some(position => position.itemId !== id)) throw failure(502);
    const investmentMovements = [];
    for (const position of investments) {
      const rows = await optional(() => list('/v2/investments/' + encodeURIComponent(position.id) + '/transactions',
        {}, deadline, true), 'Movimentos de investimentos');
      investmentMovements.push(...rows);
    }
    return {connection, accounts, transactions, bills, investments, investmentMovements, unavailable:[...new Set(unavailable)]};
  }
  return {item, snapshot};
}
