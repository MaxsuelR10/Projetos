import {createHash} from 'node:crypto';
import {normalize, validateState} from './dist/domain.mjs';
import {suggestInstitution} from './dist/institutions.mjs';
import {currentTransactionDate, onOrAfterStart, pluggyCivilDate as civil} from './open-finance-period.mjs';

const idOf = (kind, ...key) => 'of-' + kind + '-' + createHash('sha256').update(JSON.stringify(key)).digest('hex').slice(0, 40);
const fingerprint = (account, name) => account.number
  ? idOf('match', normalize(name), account.type, String(account.number).replace(/[^0-9]/g,'')) : null;
const label = (value, size = 80) => typeof value === 'string' ? value.trim().slice(0, size) : '';
const day = date => date ? Number(date.slice(8)) : null;
const cents = value => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const amount = Math.sign(value) * Math.round((Math.abs(value) + Number.EPSILON) * 100);
  return Number.isSafeInteger(amount) && Math.abs(amount) <= 100_000_000_000 ? amount : null;
};
const matches = (source, pattern) => pattern.test(normalize(source));
function legalDocument(value) {
  if (typeof value !== 'string' || !/^[\d.\/-]+$/.test(value)) return null;
  const digits = value.replace(/\D/g,'');
  return /^(?:\d{11}|\d{14})$/.test(digits) && !/^(\d)\1+$/.test(digits) ? digits : null;
}
const merchantDefaults = [
  [/\bifood\b|\brestaurante\b/, 'Alimentação'],
  [/\bsteam\b/, 'Jogos'],
  [/\bnetflix\b|\bspotify\b/, 'Assinaturas'],
  [/\bposto\b|\bcombustivel\b/, 'Combustível'],
  [/\bfarmacia\b|\bdrogaria\b/, 'Saúde'],
  [/\bsupermercado\b|\batacadao\b/, 'Mercado'],
  [/\buber\b/, 'Transporte'],
  [/\brendimento\b/, 'Rendimentos'],
];

function categoryFor(state, key, description, origin) {
  const rules = state.openFinance?.rules || [];
  const remembered = rules.find(rule => rule.key === key);
  if (remembered && state.categories.some(category => category.id === remembered.categoryId)) return remembered.categoryId;
  const search = normalize(description);
  const custom = state.categories.find(category => category.keywords.some(keyword => keyword.trim() && search.includes(normalize(keyword))));
  if (custom) return custom.id;
  const suggestion = merchantDefaults.find(([pattern]) => pattern.test(search))?.[1];
  const fromOrigin = state.categories.find(category => normalize(category.name) === normalize(origin));
  if (!suggestion) return fromOrigin?.id || '';
  const existing = state.categories.find(category => [suggestion, ...(suggestion === 'Mercado' ? ['Supermercado'] : [])]
    .some(name => normalize(category.name) === normalize(name)));
  if (existing) return existing.id;
  const id = idOf('category', suggestion);
  state.categories.push({id, name: suggestion, icon: '◌', budget: 0, keywords: []});
  return id;
}

export function hasPreexistingFinance(state) {
  return !state.openFinance?.initialized && (
    ['transactions', 'cards', 'installments', 'subscriptions', 'investments', 'invoicePayments'].some(key => state[key]?.length) ||
    state.accounts.some(account => account.id !== 'wallet' || account.openingBalance !== 0)
  );
}

export function projectOpenFinance(previous, snapshots, deletions = [], now = new Date(), startDate = null) {
  const state = structuredClone(previous);
  const of = state.openFinance ??= {initialized: false, rules: [], sources: [], review: [], bills: []};
  of.reviewChoices ??= {};
  if (startDate) of.startDate = startDate;
  const records = Object.fromEntries(['accounts','cards','transactions','investments'].map(key => [key, new Map(state[key].map(row => [row.id,row]))]));
  const remove = new Set(deletions.map(({item, transaction}) => idOf('txn', item, transaction)));
  for (const item of records.transactions.values()) {
    const effective = item.cardId ? item.openFinance?.dueDate || item.date : item.date;
    if (item.source === 'open-finance' && onOrAfterStart(effective,startDate) &&
        (remove.has(item.id) || remove.has(item.openFinance?.counterpartId))) {
      item.status = 'cancelled';
      item.openFinance.removed = true;
    }
  }
  const active = snapshots.filter(snapshot => Array.isArray(snapshot.accounts));
  const refreshed = new Set(active.map(snapshot => snapshot.connection.id));
  of.sources = of.sources.filter(source => !snapshots.some(snapshot => snapshot.connection.id === source.id));
  // Leave older stored records intact until the user approves historical cleanup.
  of.review = of.review.filter(row => !refreshed.has(row.item) || (row.date && !onOrAfterStart(row.date,startDate)));
  const accounts = new Map(), bills = new Map(of.bills.map(bill => [bill.id, bill]));
  const returnedBills = new Map();
  const review = (item, source, reason, row = {}, kind = 'Revisão', choice = '') => {
    if (of.review.length >= 3000) throw new Error('Volume de lançamentos para revisão excede o limite.');
    const id = idOf('review', item, kind, row.id || reason);
    if (of.review.some(entry => entry.id === id)) return;
    of.review.push({id,item,source,reason,kind,choice,date:civil(row.date || row.dueDate),
      description:label(row.description || row.name,240),amount:cents(row.amount),currency:label(row.currencyCode,3)});
  };
  for (const snapshot of snapshots) {
    const {connection, unavailable = []} = snapshot;
    const source = label(snapshot.institutionName || connection.connector?.name || 'MeuPluggy');
    const prior = previous.openFinance?.sources?.find(entry => entry.id === connection.id);
    of.sources.push({id:connection.id,name:source,status:label(connection.error?.code || connection.executionStatus || connection.status),
      consentExpiresAt:civil(connection.consentExpiresAt),updatedAt:connection.lastUpdatedAt || null,
      importedAt:refreshed.has(connection.id) ? now.toISOString() : prior?.importedAt || null,unavailable});
    if (!refreshed.has(connection.id)) continue;
    const replacing = normalize(source).replace(/[^a-z]/g,'') !== 'meupluggy' &&
      previous.openFinance?.sources?.some(entry => entry.id !== connection.id && normalize(entry.name) === normalize(source) && entry.importedAt);
    const matchesPriorAccount = snapshot.accounts.some(account=>{
      const key = fingerprint(account,source);
      if(!key)return false;
      return [...records.accounts.values(),...records.cards.values()].some(row=>
        row.openFinance?.fingerprint===key&&row.openFinance?.item!==connection.id);
    });
    if (replacing || matchesPriorAccount) {
      of.sources.at(-1).importedAt = prior?.importedAt || null;
      review(connection.id,source,'A instituição já tem outro vínculo. Confira a reconexão antes de importar outro histórico.');
      continue;
    }
    of.initialized = true;
    const bankIds = [];
    for (const account of snapshot.accounts.filter(account => account.type === 'BANK')) {
      const amount = cents(account.balance);
      if (account.currencyCode !== 'BRL' || amount === null) {
        review(connection.id,source,'Saldo ou moeda indisponível para contabilização.', account);
        continue;
      }
      const id = idOf('account', account.id);
      const existing = records.accounts.get(id);
      const name = label(account.name || source);
      const brand = suggestInstitution({name:source});
      records.accounts.set(id,{...existing,id,name:existing?.name || name,type:existing?.type || label(account.subtype || 'Conta bancária'),
        color:existing?.color || brand?.primary || '#344054',institutionId:existing?.institutionId || brand?.id,
        openingBalance:existing?.openingBalance ?? 0,openFinance:{balance:amount,item:connection.id,fingerprint:fingerprint(account,source),
          investedBalance:cents(account.bankData?.automaticallyInvestedBalance),asOf:account.updatedAt||connection.lastUpdatedAt||null}});
      bankIds.push(id);
      accounts.set(account.id,{id,item:connection.id,source,ownerDocument:legalDocument(account.taxNumber)});
    }
    for (const account of snapshot.accounts.filter(account => account.subtype === 'CREDIT_CARD')) {
      if (account.currencyCode !== 'BRL') {
        review(connection.id,source,'Cartão em moeda não contabilizada.',account);
        continue;
      }
      const id = idOf('card', account.id);
      const existing = records.cards.get(id);
      let accountId = existing?.accountId || (bankIds.length === 1 ? bankIds[0] : idOf('ledger', account.id));
      if (!records.accounts.has(accountId)) {
        records.accounts.set(accountId,{id:accountId,name:label(source+' · registros do cartão'),type:'Registro de cartão',
          color:'#344054',openingBalance:0,openFinance:{cardLedger:true}});
      }
      const brand = suggestInstitution({name:source});
      const data = account.creditData || {};
      const limit = cents(data.creditLimit);
      const available = cents(data.availableCreditLimit);
      const dueDate = civil(data.balanceDueDate);
      const closingDate = civil(data.balanceCloseDate);
      records.cards.set(id,{...existing,id,accountId,name:existing?.name || label(account.name || source),
        color:existing?.color || brand?.primary || '#344054',institutionId:existing?.institutionId || brand?.id,
        limit:limit >= 0 ? limit : null,dueDay:day(dueDate),closingDay:day(closingDate),
        openFinance:{limit,available,dueDate,closingDate,balance:cents(account.balance),item:connection.id,fingerprint:fingerprint(account,source)}});
      accounts.set(account.id,{id:accountId,cardId:id,item:connection.id,source,dueDate});
    }
    for (const bill of snapshot.bills) {
      const account = accounts.get(bill.accountId);
      const total = cents(bill.totalAmount), dueDate = civil(bill.dueDate);
      if (!account?.cardId || !dueDate || bill.totalAmountCurrencyCode !== 'BRL' || total === null) continue;
      returnedBills.set(bill.id,{cardId:account.cardId,dueDate});
      if (!onOrAfterStart(dueDate,startDate)) continue;
      const payments = [...new Map((bill.payments||[]).filter(payment => payment.id && payment.currencyCode === 'BRL')
        .map(payment => [payment.id,payment])).values()];
      const paid = payments.reduce((sum,payment) => sum+Math.max(0,cents(payment.amount)||0),0);
      bills.set(bill.id,{id:bill.id,cardId:account.cardId,dueDate,closingDate:civil(bill.billClosingDate),total,paid});
    }
    for (const investment of snapshot.investments) {
      const id = idOf('investment',investment.id), amount = cents(investment.balance);
      if (amount === null || amount < 0 || investment.currencyCode !== 'BRL') {
        review(connection.id,source,'Posição sem saldo em reais.', investment);
        continue;
      }
      const existing = records.investments.get(id);
      records.investments.set(id,{...existing,id,name:existing?.name || label(investment.name,100) || source,
        kind:existing?.kind || label(investment.subtype || investment.type || 'Tipo não informado'),amount,
        openFinance:{source,date:civil(investment.date)}});
    }
    for (const movement of snapshot.investmentMovements || []) {
      if (!onOrAfterStart(civil(movement.date || movement.tradeDate),startDate)) continue;
      review(connection.id,source,'Posição financeira separada das receitas e despesas.',movement,'Investimento');
    }
  }
  of.bills = [...bills.values()];
  const cardBill = (row, account) => {
    const id = row.creditCardMetadata?.billId;
    const bill = id && (returnedBills.get(id) || bills.get(id));
    if (bill?.cardId === account.cardId && account.cardId) return {id,dueDate:bill.dueDate};
    return {id:null,dueDate:account.cardId && !id && row.status==='PENDING' ? account.dueDate : null};
  };
  const inputs = active.flatMap(snapshot => snapshot.transactions).filter(row => {
    const account=accounts.get(row.accountId);
    if (!account || remove.has(idOf('txn',account.item,row.id))) return false;
    return onOrAfterStart(currentTransactionDate(row,cardBill(row,account).dueDate),startDate);
  });
  const pix = new Map();
  for (const row of inputs) {
    const account = accounts.get(row.accountId), key = row.paymentData?.paymentMethod === 'PIX' || row.operationType === 'PIX'
      ? row.paymentData?.referenceNumber : null;
    if (!key || account.cardId || row.status !== 'POSTED' || row.currencyCode !== 'BRL') continue;
    const group = pix.get(key) || [];
    group.push(row);
    pix.set(key,group);
  }
  const linked = new Map();
  for (const group of pix.values()) {
    if (group.length !== 2) continue;
    const [debit,credit] = group[0].type === 'DEBIT' ? group : [...group].reverse();
    const sourceAccount=accounts.get(debit.accountId), target=accounts.get(credit.accountId);
    const sameOwner=!sourceAccount.ownerDocument||!target.ownerDocument||sourceAccount.ownerDocument===target.ownerDocument;
    if (debit.type === 'DEBIT' && credit.type === 'CREDIT' && debit.accountId !== credit.accountId &&
        sameOwner && civil(debit.date)===civil(credit.date) && cents(debit.amount) < 0 && cents(debit.amount) === -cents(credit.amount)) {
      linked.set(debit,{...target,counterpartId:idOf('txn',target.item,credit.id)});
      linked.set(credit,null);
    }
  }
  for (const row of inputs) {
    const account = accounts.get(row.accountId);
    const {item,source,cardId} = account;
    const id = idOf('txn',item,row.id);
    if (remove.has(id)) continue;
    const old = records.transactions.get(id);
    const date = civil(row.date), signed = cents(row.amount);
    if (!row.id || !date || !signed || row.currencyCode !== 'BRL' || !['DEBIT','CREDIT'].includes(row.type) ||
      (cardId ? (signed > 0) !== (row.type === 'DEBIT') : (signed < 0) !== (row.type === 'DEBIT'))) {
      review(item,source,'Valor, moeda ou data incompatível.',row);
      continue;
    }
    const original = label(row.descriptionRaw || row.description,240);
    const description = label(row.description || row.descriptionRaw,240) || 'Descrição não informada';
    const merchant = label(row.merchant?.name,100);
    const category = label(row.category,100);
    const {id:billId,dueDate} = cardBill(row,account);
    const operation = row.operationType || '';
    const invoiceDescription = matches(description,/\bpagamento (?:da |de |de uma )?fatura\b|^pagamento recebido\b/);
    // A card charge increases the balance. A payment reduces it, even when the
    // connector describes an ordinary charge with the generic PAGAMENTO code.
    const payment = signed < 0 && (operation === 'PAGAMENTO_FATURA' ||
      (cardId && operation === 'PAGAMENTO') || invoiceDescription);
    const patrimonialCode = /^(APLICACAO|RESGATE_|OPERACAO_CREDITO)/.test(operation);
    const bankYield = !cardId && signed>0 && operation==='RENDIMENTO_APLIC_FINANCEIRA';
    const balanceMove = !bankYield && (patrimonialCode ||
      matches(description,/\b(aplicacao|resgate|cofrinho|caixinha|estorno|reembolso)\b/));
    const choice = signed<0?'expense':'income';
    const counterparty=signed<0?row.paymentData?.receiver:row.paymentData?.payer;
    const counterpartyDocument=legalDocument(counterparty?.documentNumber?.value);
    const confirmedThirdParty=Boolean(account.ownerDocument && counterpartyDocument && counterpartyDocument!==account.ownerDocument);
    const ambiguous = !cardId && !linked.has(row) && !confirmedThirdParty &&
      (/PIX|TED|DOC|TRANSFERENCIA/.test(operation) || matches(description,/\b(pix|ted|doc|transferencia)\b/));
    const reviewId = idOf('review',item,'Revisão',row.id);
    const unpairedTransfer = ambiguous && of.reviewChoices[reviewId]!==choice;
    const reason = payment ? 'Pagamento de fatura separado das compras.'
      : !cardId && balanceMove ? 'Movimento de patrimônio ou estorno a conciliar.'
      : unpairedTransfer ? 'Transferência sem contraparte confirmada.'
      : cardId && signed < 0 && !/^(ESTORNO|CASHBACK)$/.test(operation) ? 'Crédito de cartão a conciliar.'
      : cardId && !dueDate ? 'Vencimento da compra ainda não informado.'
      : null;
    if (reason || (linked.has(row) && !linked.get(row))) {
      if (old) records.transactions.set(id,{...old,status:'cancelled'});
      const kind = payment?'Pagamento':!cardId&&patrimonialCode?'Investimento':'Revisão';
      if (reason) review(item,source,reason,row,kind,
        unpairedTransfer&&!payment&&!balanceMove?choice:'');
      continue;
    }
    const key = normalize(merchant || description);
    const suggestion = categoryFor(state,key,bankYield?'rendimento':merchant+' '+description,category);
    const categoryOverride = Boolean(old && (old.openFinance?.categoryOverride || old.categoryId !== old.openFinance?.suggestion));
    const changedDescription = Boolean(old && (old.openFinance?.descriptionOverride || old.description !== old.openFinance?.display));
    const destination = linked.get(row);
    records.transactions.set(id,{...old,id,date,amount:Math.abs(signed),accountId:account.id,
      cardId:cardId||'',toAccountId:destination?.id||'',type:destination?'transfer':cardId||signed<0?'expense':'income',
      status:row.status==='POSTED'?'completed':'pending',description:changedDescription?old.description:description,
      categoryId:categoryOverride ? old.categoryId : suggestion,source:'open-finance',
      openFinance:{key,suggestion,display:description,original,category,dueDate,
        categoryOverride,descriptionOverride:changedDescription,counterpartId:destination?.counterpartId,
        billId,credit:Boolean(cardId&&signed<0),
        installment:row.creditCardMetadata?.installmentNumber||null,installments:row.creditCardMetadata?.totalInstallments||null}});
  }
  for (const [key, map] of Object.entries(records)) state[key] = [...map.values()];
  return validateState(state);
}
