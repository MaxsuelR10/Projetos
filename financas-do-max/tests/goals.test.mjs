import test from 'node:test';
import assert from 'node:assert/strict';
import webpush from 'web-push';
import {accountBalance, financialReport, seedState, validateState} from '../dist/domain.mjs';
import {appendAudit} from '../dist/audit.mjs';
import {summaryFor} from '../dist/summary.mjs';
import {projectOpenFinance} from '../open-finance-map.mjs';
import {financialNotifications} from '../dist/notification-rules.mjs';
import {createPushService, validateSubscription, vapidPairMatches} from '../push-service.mjs';
import {createApi} from '../http-api.mjs';
import {createServer} from 'node:http';
import {deleteGoal, deleteGoalEntry, deleteGoalItem, goalHint, goalMessage, goalProgress, monthGoals, moveGoal, saveGoal, saveGoalItem, spendingTip} from '../dist/goals.mjs';

const TODAY = '2027-01-10';
let counter = 0;
const deps = (today = TODAY) => ({newId: () => 'id' + ++counter, today});
const base = () => { const state = seedState(TODAY); state.transactions = []; state.cards = []; state.installments = []; state.categories.forEach(c => { c.budget = 0; }); return state; };
const withGoal = (extra = {}, today = TODAY) => { const state = base(), goal = saveGoal(state, {name: 'Computador', target: 300000, ...extra}, deps(today)); return {state, goal}; };
const spend = (amount, categoryId = 'food', extra = {}) => ({id: 't' + ++counter, type: 'expense', amount, description: 'Gasto fictício', date: '2027-01-05', settledAt: '2027-01-05', status: 'completed', categoryId, accountId: 'bank', cardId: '', toAccountId: '', hidden: false, source: 'manual', ...extra});

test('meta: R$ 300 de R$ 3.000 são 10%; submetas não mudam nada', () => {
  const {state, goal} = withGoal({saved: 30000, description: 'Peças'});
  const before = goalProgress(goal, TODAY);
  assert.deepEqual([before.saved, before.percent, before.remaining], [30000, 10, 270000]);
  saveGoalItem(state, goal.id, {name: 'Processador', description: 'Fictício', amount: 50000}, deps());
  saveGoalItem(state, goal.id, {name: 'Placa de vídeo', amount: 900000}, deps());
  assert.deepEqual(goalProgress(goal, TODAY), before);
  saveGoalItem(state, goal.id, {itemId: goal.items[0].id, name: 'Processador novo', amount: 60000}, deps());
  deleteGoalItem(state, goal.id, goal.items[1].id);
  assert.deepEqual(goal.items.map(item => [item.name, item.amount]), [['Processador novo', 60000]]);
  validateState(state);
});

test('guardar e retirar não criam lançamento nem mudam saldo, gastos ou relatórios', () => {
  const {state, goal} = withGoal(), snapshot = () => [accountBalance(state, 'bank'), summaryFor(state, '2027-01', {today: TODAY}).spending, financialReport(state, '2027-01').summary.expense, state.transactions.length];
  const before = snapshot();
  moveGoal(state, goal.id, {type: 'deposit', amount: 50000, date: TODAY}, deps());
  moveGoal(state, goal.id, {type: 'withdraw', amount: 20000, date: TODAY, note: 'Ajuste'}, deps());
  assert.equal(goalProgress(goal, TODAY).saved, 30000);
  assert.deepEqual(snapshot(), before);
  assert.throws(() => moveGoal(state, goal.id, {type: 'withdraw', amount: 30001, date: TODAY}, deps()), /guardados/);
  assert.throws(() => moveGoal(state, goal.id, {type: 'deposit', amount: 100, date: '2027-01-11'}, deps()), /hoje/);
  assert.throws(() => deleteGoalEntry(state, goal.id, goal.entries[0].id), /negativo/);
  deleteGoalEntry(state, goal.id, goal.entries[1].id);
  assert.equal(goalProgress(goal, TODAY).saved, 50000);
  validateState(state);
});

test('editar preserva o histórico e excluir remove só a meta', () => {
  const {state, goal} = withGoal({saved: 1000});
  saveGoal(state, {id: goal.id, name: 'Casa', target: 500000, deadline: '2027-12-31'}, deps());
  assert.deepEqual([goal.name, goal.target, goal.entries.length], ['Casa', 500000, 1]);
  const next = structuredClone(state); deleteGoal(next, goal.id);
  appendAudit(state, next, {action: 'Meta excluída'});
  assert.deepEqual([next.goals.length, next.auditLog.at(-1).changes[0].entity], [0, 'goals']);
  validateState(next);
});

test('quanto guardar por mês, atraso no ritmo e prazo vencido', () => {
  const {goal} = withGoal({target: 120000, deadline: '2028-01-10'});
  assert.equal(goalProgress(goal, TODAY).monthly, 10000);
  assert.equal(goalProgress(goal, '2027-01-20').behind, 0, 'folga nos primeiros 15 dias');
  const late = goalProgress(goal, '2027-07-10');
  assert.ok(late.behind > 50000); assert.match(goalMessage(goal, late), /atrás do ritmo/);
  const overdue = goalProgress(goal, '2028-02-01');
  assert.deepEqual([overdue.overdue, overdue.monthly], [true, null]); assert.match(goalMessage(goal, overdue), /novo prazo/);
});

test('sem prazo, a sugestão usa o ritmo real', () => {
  const {state, goal} = withGoal({target: 120000});
  assert.match(goalHint(goal, goalProgress(goal, TODAY), TODAY).replace(/\u00a0/g, ' '), /R\$ 100,00 por mês, você chega em um ano/);
  moveGoal(state, goal.id, {type: 'deposit', amount: 20000, date: TODAY}, deps());
  assert.match(goalHint(goal, goalProgress(goal, TODAY), TODAY), /cerca de 5 meses/);
});

test('incentivos em 25, 50, 75 e 100%, cada um com chave própria e só quando recentes', () => {
  const {state, goal} = withGoal({target: 100000}), keys = today => financialNotifications(state, today).filter(e => e.kind === 'goal').map(e => e.key);
  for (const mark of [25, 50, 75, 100]) {
    moveGoal(state, goal.id, {type: 'deposit', amount: 25000, date: TODAY}, deps());
    assert.deepEqual(keys(TODAY), [`goal:${goal.id}:${mark}`]);
    assert.ok(goalMessage(goal, goalProgress(goal, TODAY)));
  }
  assert.deepEqual(keys('2027-01-18'), [], 'marco antigo não volta a avisar');
  const started = withGoal({target: 100000, saved: 60000});
  assert.equal(financialNotifications(started.state, TODAY).length, 0, 'o que já estava guardado não gera aviso');
});

test('alerta de ritmo sai uma vez por mês', () => {
  const {state, goal} = withGoal({target: 120000, deadline: '2028-01-10'});
  const key = today => financialNotifications(state, today).find(e => e.key.startsWith('goal-pace'))?.key;
  assert.equal(key('2027-03-10'), key('2027-03-28')); assert.equal(key('2027-03-10'), `goal-pace:${goal.id}:2027-03`);
});

test('gasto máximo: valor igual ao Início, porcentagem, resto, por dia e níveis', () => {
  const state = base(); state.profile.monthlyBudget = 100000; state.transactions = [spend(45000)];
  let {spending} = monthGoals(state, TODAY);
  assert.deepEqual([spending.spent, spending.percent, spending.remaining, spending.daysLeft, spending.perDay, spending.level], [45000, 45, 55000, 22, 2500, 0]);
  assert.equal(spending.spent, summaryFor(state, '2027-01', {today: TODAY}).spending);
  for (const [amount, level] of [[79999, 0], [80000, 80], [99999, 80], [100000, 100], [130000, 100]]) {
    state.transactions = [spend(amount)]; ({spending} = monthGoals(state, TODAY)); assert.equal(spending.level, level);
    assert.deepEqual(financialNotifications(state, TODAY).map(e => e.key), level ? [`budget:monthly:2027-01:${level}`] : []);
  }
  assert.equal(spending.perDay, 0);
  state.profile.monthlyBudget = 0; assert.equal(monthGoals(state, TODAY).spending.level, 0);
});

test('categorias que mais gastam, com porcentagem, limite e sugestão', () => {
  const state = base(); state.transactions = [spend(60000, 'food'), spend(30000, 'market'), spend(10000, 'home')];
  state.categories.find(c => c.id === 'food').budget = 50000;
  const data = monthGoals(state, TODAY);
  assert.deepEqual(data.categories.map(c => [c.id, c.share, c.level]), [['food', 60, 100], ['market', 30, 0], ['home', 10, 0]]);
  assert.match(spendingTip(state, data).replace(/\u00a0/g, ' '), /passou R\$ 100,00 do limite/);
  state.categories.find(c => c.id === 'food').budget = 0;
  assert.match(spendingTip(state, monthGoals(state, TODAY)).replace(/\u00a0/g, ' '), /R\$ 60,00/);
});

test('metas inválidas são recusadas; dados e backups sem metas continuam válidos', () => {
  validateState(base());
  for (const change of [g => { g.target = 0; }, g => { g.deadline = '2027-02-30'; }, g => { g.entries.push({id: 'x', type: 'withdraw', amount: 1, date: TODAY, note: ''}); }, g => { g.items = null; }, g => { g.name = ' '; }]) {
    const {state, goal} = withGoal(); change(goal); assert.throws(() => validateState(state));
  }
  for (const bad of [{name: ' '}, {target: 0}, {deadline: TODAY}, {saved: -1}]) assert.throws(() => withGoal(bad));
});

test('sincronizar o banco não mexe nas metas', () => {
  const {state, goal} = withGoal({saved: 30000});
  const next = projectOpenFinance(state, [{connection: {id: '11111111-1111-4111-8111-111111111111', status: 'UPDATED', connector: {name: 'Banco Teste'}},
    accounts: [{id: 'b', type: 'BANK', name: 'Banco Teste', balance: 300, currencyCode: 'BRL'}], transactions: [], bills: [], investments: [{id: 'i', balance: 300, name: 'Caixinha', type: 'FIXED_INCOME', currencyCode: 'BRL'}]}], [], new Date(TODAY + 'T12:00:00Z'), '2026-12-01');
  assert.deepEqual(next.goals, [goal]);
});

const keys = webpush.generateVAPIDKeys(), env = {DATABASE_URL: 'x', CRON_SECRET: 's', VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey, VAPID_SUBJECT: 'https://app.test'};
const sub = {id: 's', user_id: 'u', subscription: {endpoint: 'https://fcm.googleapis.com/x'}};
const repo = () => { const done = new Set(); return {overview: async () => ({devices: 1, lastSentAt: null}), subscriptions: async () => [sub], pendingKeys: async () => [], claim: async (id, key) => done.has(key) ? null : (done.add(key), 't'), finish: async () => {}, release: async (id, key) => done.delete(key), remove: async () => { done.removed = true; }, done}; };

test('push das metas não repete e não mostra nome nem valor na tela bloqueada', async () => {
  const {state, goal} = withGoal({target: 100000}), sent = [];
  moveGoal(state, goal.id, {type: 'deposit', amount: 50000, date: TODAY}, deps());
  const push = createPushService(env, {repository: repo(), now: () => new Date(TODAY + 'T12:00:00Z'), send: async (s, payload) => { sent.push(JSON.parse(payload)); }});
  await push.dispatch('u', state); await push.dispatch('u', state);
  assert.equal(sent.length, 1); assert.equal(sent[0].url, '/#/goals'); assert.match(sent[0].body, /50%/); assert.doesNotMatch(sent[0].body, /Computador|R\$/);
});

test('situação do servidor: aponta variável ausente, chaves trocadas e banco fora', async () => {
  const other = webpush.generateVAPIDKeys();
  assert.equal(vapidPairMatches(keys.publicKey, keys.privateKey), true); assert.equal(vapidPairMatches(keys.publicKey, other.privateKey), false); assert.equal(vapidPairMatches('', ''), false);
  const overview = (extra, repository = repo()) => createPushService({...env, ...extra}, {repository}).overview('u');
  assert.match((await overview({CRON_SECRET: ''})).problem, /CRON_SECRET/);
  assert.match((await overview({VAPID_PRIVATE_KEY: other.privateKey})).problem, /não combinam/);
  assert.match((await overview({}, {overview: async () => { throw new Error('segredo interno'); }})).problem, /não conseguiu consultar/);
  assert.equal((await overview({})).devices, 1);
});

test('teste de aviso: inscrição vencida é removida e a falha é explicada', async () => {
  for (const [statusCode, status, text] of [[410, 410, /venceu/], [403, 502, /chaves/], [500, 502, /não respondeu/]]) {
    const repository = repo(), push = createPushService(env, {repository, send: async () => { throw Object.assign(new Error('x'), {statusCode}); }});
    await assert.rejects(push.test('u', sub.subscription.endpoint), error => error.status === status && text.test(error.message));
    assert.equal(Boolean(repository.done.removed), statusCode === 410);
  }
  const input = host => ({endpoint: `https://${host}/fcm/send/abc`, keys: {p256dh: 'a'.repeat(87), auth: 'b'.repeat(22)}});
  assert.ok(validateSubscription(input('jmt17.google.com'))); assert.throws(() => validateSubscription(input('google.com.evil.test')));
});

test('cron: atualiza os bancos antes de enviar os avisos, e envia mesmo se o banco falhar', async t => {
  const order = []; let broken = false;
  const api = createApi({CRON_SECRET: 's'}, {assistant: {}, auth: {user: async () => null}, push: {status: () => ({configured: true}), run: async () => { order.push('avisos'); return {sent: 1, failed: 0}; }},
    openFinance: {reconcile: async () => { await new Promise(r => setTimeout(r, 20)); order.push('bancos'); if (broken) throw new Error('fora'); }}});
  const server = createServer(api); await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => { server.closeAllConnections(); server.close(); });
  const call = () => fetch(`http://127.0.0.1:${server.address().port}/api/notifications/cron`, {headers: {Authorization: 'Bearer s'}});
  assert.equal((await call()).status, 200); broken = true; assert.equal((await call()).status, 503);
  assert.deepEqual(order, ['bancos', 'avisos', 'bancos', 'avisos']);
});
