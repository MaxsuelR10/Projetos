import {createHmac, randomUUID, timingSafeEqual} from 'node:crypto';
import {neon} from '@neondatabase/serverless';
import {createPluggyClient} from './pluggy-client.mjs';
import {hasPreexistingFinance, projectOpenFinance} from './open-finance-map.mjs';
import {configuredStartDate,pluggyCivilDate} from './open-finance-period.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const error = (status, message) => Object.assign(new Error(message), {status});
export const openFinanceEvents = new Set([
  'item/created','item/updated','item/error','item/deleted',
  'transactions/created','transactions/updated','transactions/deleted',
]);

export function verifyPluggySignature(raw, header, secret, now = Date.now()) {
  if (!secret || typeof header !== 'string' || header.length > 256) return false;
  const parts = new Map(header.split(',').map(part => part.trim().split('=')));
  const t = parts.get('t'), signature = parts.get('v1');
  if (!/^\d{1,12}$/.test(t) || !/^[0-9a-f]{64}$/.test(signature) || Math.abs(now / 1000 - Number(t)) > 300) return false;
  const expected = createHmac('sha256', secret).update(t + '.').update(raw).digest();
  return timingSafeEqual(expected, Buffer.from(signature,'hex'));
}

export function createOpenFinanceRepository(url) {
  const sql = neon(url);
  return {
    async claim(workspace, token, throttle) {
      const rows = await sql`
        INSERT INTO public.financas_max_open_finance_sync (workspace_id, lease_token, lease_until)
        VALUES (${workspace}, ${token}, now() + interval '5 min')
        ON CONFLICT (workspace_id) DO UPDATE SET lease_token = EXCLUDED.lease_token,
          lease_until = EXCLUDED.lease_until, attempted_at = now()
        WHERE (financas_max_open_finance_sync.lease_until IS NULL OR financas_max_open_finance_sync.lease_until <= now())
          AND (NOT ${throttle} OR financas_max_open_finance_sync.attempted_at <= now() - interval '2 min')
        RETURNING workspace_id`;
      return rows.length > 0;
    },
    async release(workspace, token, ok) {
      await sql`UPDATE public.financas_max_open_finance_sync SET lease_token = NULL, lease_until = NULL,
        needs_retry = NOT ${ok}, synchronized_at = CASE WHEN ${ok} THEN now() ELSE synchronized_at END
        WHERE workspace_id = ${workspace} AND lease_token = ${token}`;
    },
    async status(workspace) {
      const [row] = await sql`SELECT lease_until > now() AS running, synchronized_at, needs_retry
        FROM public.financas_max_open_finance_sync WHERE workspace_id = ${workspace}`;
      return row || {};
    },
    async event(workspace, event, deleted) {
      const rows = await sql`INSERT INTO public.financas_max_open_finance_event
        (workspace_id, event_id, item_id, event_type, deleted_ids)
        VALUES (${workspace}, ${event.eventId}, ${event.itemId}, ${event.event}, ${deleted}::uuid[])
        ON CONFLICT DO NOTHING RETURNING event_id`;
      return rows.length > 0;
    },
    async deletions(workspace, ids) {
      const rows = await sql`SELECT item_id, deleted_ids FROM public.financas_max_open_finance_event
        WHERE workspace_id = ${workspace} AND item_id = ANY(${ids}::uuid[]) AND event_type = 'transactions/deleted'`;
      return rows.flatMap(row => row.deleted_ids.map(transaction => ({item:row.item_id,transaction})));
    },
  };
}

export function createOpenFinance(env, {storeFactory, repository, pluggy} = {}) {
  const owner = env.OPEN_FINANCE_OWNER_ID?.trim();
  const namedItems = new Map([
    [env.PLUGGY_ITEM_IDS_NU?.trim(),'Nubank'],
    [env.PLUGGY_ITEM_IDS_INT?.trim(),'Inter'],
    [env.PLUGGY_ITEM_IDS_MPAG?.trim(),'Mercado Pago'],
  ].filter(([id])=>id));
  const ids = [...new Set([...(env.PLUGGY_ITEM_IDS || '').split(',').map(value => value.trim()).filter(Boolean),...namedItems.keys()])];
  const configured = Boolean(owner && env.PLUGGY_CLIENT_ID && env.PLUGGY_CLIENT_SECRET &&
    ids.length && ids.length <= 5 && ids.every(id => uuid.test(id)));
  const enabled = configured && env.OPEN_FINANCE_IMPORT_ENABLED === 'true';
  const workspace = 'user:' + owner;
  const repo = () => repository ??= createOpenFinanceRepository(env.DATABASE_URL);
  const client = () => pluggy ??= createPluggyClient({clientId:env.PLUGGY_CLIENT_ID,clientSecret:env.PLUGGY_CLIENT_SECRET});
  const store = () => storeFactory(env.DATABASE_URL,workspace);
  const accessible = user => Boolean(owner && user === owner);

  async function sync({manual = false, scheduled = false} = {}) {
    if (!enabled) throw error(409,'Importação aguardando ativação após o backup e a limpeza confirmada.');
    const startDate = configuredStartDate(env.OPEN_FINANCE_START_DATE);
    const initial = await store().read();
    if (!initial.state || hasPreexistingFinance(initial.state)) throw error(409,'A primeira importação requer uma carteira vazia.');
    const token = randomUUID();
    if (!await repo().claim(workspace,token,true)) {
      if (manual) throw error(409,'Já existe uma sincronização em andamento ou muito recente. Aguarde dois minutos.');
      return {scheduled:true};
    }
    let ok = false;
    try {
      const deadline = Date.now() + 210_000;
      const snapshots = [];
      for (const id of ids) {
        try { snapshots.push({...await client().snapshot(id,deadline,startDate), institutionName:namedItems.get(id)}); }
        catch (failure) {
          if (failure.upstreamStatus !== 404) throw failure;
          const name = initial.state.openFinance?.sources.find(source => source.id === id)?.name;
          snapshots.push({connection:{id,connector:{name},status:'ITEM_UNAVAILABLE'}});
        }
      }
      const deletions = await repo().deletions(workspace,ids);
      const now = new Date();
      const next = projectOpenFinance(initial.state,snapshots,deletions,now,startDate);
      if (scheduled && snapshots.some(snapshot=>snapshot.accounts)) next.openFinance.lastScheduledAt = now.toISOString();
      await store().write(next,initial.revision);
      ok = true;
      return {updated:snapshots.filter(item => item.accounts).length};
    } finally {
      await repo().release(workspace,token,ok);
    }
  }

  return {
    accessible,
    get enabled(){return enabled;},
    async status(user) {
      if (!accessible(user)) return {available:false};
      return {available:true, configured, enabled, startDate:configuredStartDate(env.OPEN_FINANCE_START_DATE),
        ...(enabled ? await repo().status(workspace) : {})};
    },
    async check(user) {
      if (!accessible(user)) throw error(404,'Rota não encontrada.');
      if (!configured) throw error(409,'Cadastre os itens autorizados para consultar o MeuPluggy.');
      const deadline = Date.now()+210_000;
      const connections = [];
      for (const id of ids) {
        let snapshot;
        try { snapshot = await client().snapshot(id,deadline,configuredStartDate(env.OPEN_FINANCE_START_DATE)); }
        catch (failure) {
          connections.push({name:namedItems.get(id)||'Conexão MeuPluggy',status:'CHECK_FAILED',
            httpStatus:failure.upstreamStatus||null});
          continue;
        }
        const {connection:item,accounts,transactions,bills,investments,unavailable} = snapshot;
        const bank = accounts?.filter(account=>account.type==='BANK');
        const cardAccounts = accounts?.filter(account=>account.subtype==='CREDIT_CARD');
        const start = configuredStartDate(env.OPEN_FINANCE_START_DATE);
        const cardData = cardAccounts?.map(card=>{
          const rows=transactions.filter(row=>row.accountId===card.id);
          return {
            due:pluggyCivilDate(card.creditData?.balanceDueDate),closing:pluggyCivilDate(card.creditData?.balanceCloseDate),
            currentBalance:card.balance??null,records:rows.length,withoutBill:rows.filter(row=>!row.creditCardMetadata?.billId).length,
            withForecast:rows.filter(row=>row.creditCardMetadata?.billForecastDate>=start.slice(0,7)).length,
            statements:bills.filter(bill=>bill.accountId===card.id&&pluggyCivilDate(bill.dueDate)>=start&&bill.totalAmountCurrencyCode==='BRL')
              .map(bill=>({due:pluggyCivilDate(bill.dueDate),total:bill.totalAmount,payments:bill.payments?.length||0})),
          };
        });
        connections.push({name:namedItems.get(id) || item.connector?.name || 'MeuPluggy',
          connector:item.connector?.name || null, status:item.status,
          detail:item.error?.code || item.executionStatus || null, consentExpiresAt:item.consentExpiresAt || null,
          accounts:bank?.length, balances:bank?.filter(account=>Number.isFinite(account.balance)).length,
          hasReportedReserve:bank?.some(account=>Number.isFinite(account.bankData?.automaticallyInvestedBalance)&&account.bankData.automaticallyInvestedBalance>0),
          cards:cardAccounts?.length,cardData,
          transactions:transactions?.length,bills:bills?.length,investments:investments?.length,unavailable,
          hasNamedReserve:investments?.some(position=>/cofrinho|caixinha|reserva/i.test(position.name||''))});
      }
      return {connections};
    },
    async manual(user) {
      if (!accessible(user)) throw error(404,'Rota não encontrada.');
      return sync({manual:true});
    },
    async reconcile() {
      if (!enabled) return;
      await sync({scheduled:true});
    },
    async webhook(raw, signature) {
      if (!enabled || !verifyPluggySignature(raw,signature,env.PLUGGY_WEBHOOK_SECRET)) {
        throw error(401,'Notificação não autorizada.');
      }
      let data;
      try {data = JSON.parse(raw.toString('utf8'));} catch {throw error(400,'JSON inválido.');}
      if (!data || data.clientId !== env.PLUGGY_CLIENT_ID || !ids.includes(data.itemId) || !openFinanceEvents.has(data.event)) return;
      if (!uuid.test(data.eventId)) throw error(400,'Identificador de evento inválido.');
      const idsToDelete = data.event === 'transactions/deleted' ? data.transactionIds : [];
      if (!Array.isArray(idsToDelete) || idsToDelete.length > 10000 || idsToDelete.some(id => !uuid.test(id))) {
        throw error(400,'Lista de transações inválida.');
      }
      const fresh = await repo().event(workspace,data,[...new Set(idsToDelete)]);
      if (fresh || (await repo().status(workspace)).needs_retry) await sync();
    },
  };
}
