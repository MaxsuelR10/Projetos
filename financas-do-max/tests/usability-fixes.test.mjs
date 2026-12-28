import test from 'node:test';
import assert from 'node:assert/strict';
import {projectOpenFinance} from '../open-finance-map.mjs';
import {invoiceFor, importedInstallmentPlans} from '../dist/billing.mjs';
import {assistantReply, currency, financialReport, seedState, validateState} from '../dist/domain.mjs';
import {summaryFor} from '../dist/summary.mjs';
import {settleTransaction} from '../dist/financial-operations.mjs';
import {reconciliationCandidates, reconciliationSuggestions, reconcileTransactions, undoReconciliation, dismissSuggestion} from '../dist/reconciliation.mjs';

const START = '2026-12-01', TODAY = '2026-12-28', NOW = new Date('2026-12-28T15:00:00Z');
const item = '11111111-1111-4111-8111-111111111111';
const tx = (id, accountId, amount, date, extra = {}) => ({id, accountId, amount, date, description: id, currencyCode: 'BRL', status: 'POSTED',
  type: accountId === 'bank' ? (amount < 0 ? 'DEBIT' : 'CREDIT') : (amount > 0 ? 'DEBIT' : 'CREDIT'), ...extra});
const card = id => ({id, type: 'CREDIT', subtype: 'CREDIT_CARD', name: id, currencyCode: 'BRL',
  creditData: {creditLimit: 5000, availableCreditLimit: 3000, balanceDueDate: '2027-01-15', balanceCloseDate: '2027-01-05'}});
const bill = (id, accountId, totalAmount, payments = [], dueDate = '2026-12-15') => ({id, accountId, dueDate, billClosingDate: dueDate.slice(0, 8) + '05', totalAmount,
  totalAmountCurrencyCode: 'BRL', payments: payments.map((payment, index) => ({id: id + index, currencyCode: 'BRL', ...payment}))});
const debit = (id, amount, date) => tx(id, 'bank', -amount, date, {description: 'Pagamento de fatura'});
const credit = (id, accountId, amount, date) => tx(id, accountId, -amount, date, {description: 'Pagamento recebido', operationType: 'PAGAMENTO_FATURA'});
const snapshot = ({cards = ['A'], transactions = [], bills = []}) => ({connection: {id: item, status: 'UPDATED', connector: {name: 'Banco Teste'}},
  accounts: [{id: 'bank', type: 'BANK', name: 'Banco Teste', balance: 3000, currencyCode: 'BRL'}, ...cards.map(card)], transactions, bills, investments: []});
const base = () => { const state = seedState(TODAY); state.transactions = []; state.installments = []; return state; };
const sync = (input, state = base()) => projectOpenFinance(state, [snapshot(input)], [], NOW, START);
const invoice = (state, name, month = '2026-12') => invoiceFor(state, state.cards.find(row => row.name === name), month, TODAY);

test('fatura do banco: pagamento informado na própria fatura não é contado de novo pelo extrato', () => {
  const state = sync({bills: [bill('b', 'A', 800, [{amount: 300, paymentDate: '2026-12-10'}])],
    transactions: [debit('d', 300, '2026-12-10'), credit('c', 'A', 300, '2026-12-10')]});
  const result = invoice(state, 'A');
  assert.deepEqual([result.paidAmount, result.remainingAmount], [30000, 50000]);
  assert.equal(result.bankPayments.length, 1);
});

test('fatura do banco: débito na conta e crédito no cartão são o mesmo pagamento e quitam a fatura', () => {
  const state = sync({bills: [bill('b', 'A', 500)], transactions: [debit('d', 500, '2026-12-14'), credit('c', 'A', 500, '2026-12-15')]});
  const result = invoice(state, 'A');
  assert.equal(result.status, 'paid');
  assert.equal(result.paidAmount, 50000);
  assert.equal(result.payments.length, 0, 'não cria registro manual');
  assert.equal(state.invoicePayments.length, 0);
  assert.equal(result.bankPayments[0].inferred, true);
});

test('fatura do banco: pagamento parcial creditado no cartão mostra o que falta', () => {
  const result = invoice(sync({bills: [bill('b', 'A', 500)], transactions: [credit('c', 'A', 200, '2026-12-14')]}), 'A');
  assert.deepEqual([result.paidAmount, result.remainingAmount], [20000, 30000]);
});

test('fatura do banco: débito que serve para duas faturas só gera aviso', () => {
  const state = sync({cards: ['A', 'B'], bills: [bill('a', 'A', 500), bill('b', 'B', 500)], transactions: [debit('d', 500, '2026-12-14')]});
  for (const name of ['A', 'B']) {
    const result = invoice(state, name);
    assert.equal(result.paidAmount, 0);
    assert.equal(result.unlinkedPayments.length, 1);
  }
});

test('fatura do banco: valor diferente na conta não quita nem reduz a fatura', () => {
  const result = invoice(sync({bills: [bill('b', 'A', 500)], transactions: [debit('d', 480, '2026-12-14')]}), 'A');
  assert.deepEqual([result.paidAmount, result.unlinkedPayments.length], [0, 1]);
});

test('fatura do banco: sincronizar de novo não soma o pagamento outra vez, e o informado pelo banco prevalece', () => {
  const input = {bills: [bill('b', 'A', 500)], transactions: [debit('d', 500, '2026-12-14')]};
  const once = sync(input), twice = sync(input, once);
  assert.equal(invoice(twice, 'A').paidAmount, 50000);
  const official = sync({...input, bills: [bill('b', 'A', 500, [{amount: 500, paymentDate: '2026-12-14'}])]}, twice);
  const result = invoice(official, 'A');
  assert.equal(result.paidAmount, 50000);
  assert.ok(!result.bankPayments[0].inferred);
});

const withPair = () => {
  const state = sync({transactions: [tx('Energia do banco', 'bank', -150, '2026-12-16')]});
  const accountId = state.accounts.find(row => row.name === 'Banco Teste').id;
  state.transactions.push({id: 'manual', date: '2026-12-15', description: 'Conta de luz', amount: 15000, type: 'expense', status: 'pending', categoryId: 'home', accountId, cardId: '', hidden: false, source: 'manual', settledAt: null});
  return validateState(state);
};
const spent = state => summaryFor(state, '2026-12', {today: TODAY}).spending;

test('conciliação: sugere o par, conta uma vez só, não apaga nada e pode ser desfeita', () => {
  const state = withPair(), [pair] = reconciliationSuggestions(state), before = structuredClone(state), count = state.transactions.length;
  assert.equal(pair.manual.id, 'manual');
  assert.equal(spent(state), 30000);
  reconcileTransactions(state, 'manual', pair.bank.id);
  validateState(state);
  assert.equal(spent(state), 15000);
  assert.equal(state.transactions.length, count);
  assert.equal(financialReport(state, '2026-12').categories.find(row => row.id === 'home').total, 15000, 'a categoria escolhida passa para o lançamento do banco');
  assert.equal(reconciliationSuggestions(state).length, 0);
  assert.throws(() => settleTransaction(state, 'manual', TODAY));
  undoReconciliation(state, 'manual');
  validateState(state);
  assert.equal(spent(state), spent(before));
  assert.equal(state.transactions.find(row => row.id === 'manual').status, 'pending');
  assert.equal(reconciliationSuggestions(state).length, 0, 'não insiste no par desfeito');
  assert.equal(reconciliationCandidates(state, 'manual').length, 1, 'ainda dá para conciliar à mão');
});

test('conciliação: continua valendo depois da próxima atualização do banco', () => {
  const state = withPair(), [{bank}] = reconciliationSuggestions(state);
  reconcileTransactions(state, 'manual', bank.id);
  const next = sync({transactions: [tx('Energia do banco', 'bank', -150, '2026-12-16')]}, state);
  assert.equal(spent(next), 15000);
  assert.equal(next.transactions.find(row => row.id === bank.id).categoryId, 'home');
});

test('conciliação: se o banco excluir o lançamento, o manual volta a contar', () => {
  const state = withPair(), [{bank}] = reconciliationSuggestions(state);
  reconcileTransactions(state, 'manual', bank.id);
  const next = projectOpenFinance(state, [snapshot({})], [{item, transaction: 'Energia do banco'}], NOW, START);
  assert.equal(next.transactions.find(row => row.id === 'manual').status, 'pending');
  assert.equal(spent(next), 15000);
});

test('conciliação: “São diferentes” some com a sugestão e mantém os dois gastos', () => {
  const state = withPair(), [{bank}] = reconciliationSuggestions(state);
  dismissSuggestion(state, 'manual', bank.id);
  validateState(state);
  assert.equal(reconciliationSuggestions(state).length, 0);
  assert.equal(spent(state), 30000);
});

test('lançamento do banco não aceita baixa manual que a sincronização desfaria', () => {
  const state = sync({transactions: [tx('Em análise', 'bank', -45, '2026-12-20', {status: 'PENDING'})]});
  assert.throws(() => settleTransaction(state, state.transactions[0].id, TODAY), /banco/);
});

test('parcelas do Open Finance aparecem como uma compra só', () => {
  const parcel = (number, month) => tx('Geladeira ' + number, 'A', 100, '2026-12-10', {description: `Geladeira ${number}/3`,
    creditCardMetadata: {installmentNumber: number, totalInstallments: 3, billForecastDate: month}});
  const plans = importedInstallmentPlans(sync({transactions: [parcel(1, '2027-01'), parcel(2, '2027-02')]}), TODAY);
  assert.equal(plans.length, 1);
  assert.deepEqual([plans[0].name, plans[0].count, plans[0].paid, plans[0].totalAmount], ['Geladeira', 3, 0, 30000]);
});

test('Max responde com os mesmos valores do Início, inclusive quando só há fatura no mês', () => {
  const state = sync({bills: [bill('b', 'A', 270)], transactions: [
    tx('Loja', 'A', 270, '2026-11-20', {creditCardMetadata: {billId: 'b'}}), tx('Salário', 'bank', 1000, '2026-12-05')]});
  const report = summaryFor(state, '2026-12', {today: TODAY});
  assert.equal(report.spending, 27000);
  const reply = assistantReply(state, '2026-12', 'Quanto gastei este mês?', TODAY);
  assert.ok(reply.includes(`você gastou ${currency(report.spending)} e recebeu ${currency(report.income)}`), reply);
  assert.ok(reply.includes(`${report.categories[0].name}, com ${currency(report.categories[0].total)}`), reply);
  assert.ok(assistantReply(state, '2026-12', 'Compare com o mês passado', TODAY).includes(`as despesas foram ${currency(report.spending)}`));
});
