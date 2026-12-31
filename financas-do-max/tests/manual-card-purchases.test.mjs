import test from 'node:test';
import assert from 'node:assert/strict';
import {projectOpenFinance} from '../open-finance-map.mjs';
import {invoiceFor, assertPurchaseAllowed, registerInvoicePayment} from '../dist/billing.mjs';
import {accountBalance, financialReport, seedState, validateState} from '../dist/domain.mjs';
import {summaryFor} from '../dist/summary.mjs';
import {cancelTransaction, changeCategory, deleteTransaction, settleTransaction} from '../dist/financial-operations.mjs';
import {reconcileTransactions, reconciliationSuggestions, undoReconciliation} from '../dist/reconciliation.mjs';

const START = '2026-12-01', TODAY = '2026-12-28', NOW = new Date('2026-12-28T15:00:00Z');
const item = '11111111-1111-4111-8111-111111111111';
const buy = (id, amount, date, extra = {}) => ({id, accountId: 'A', amount, date, description: id, currencyCode: 'BRL', status: 'POSTED', type: amount > 0 ? 'DEBIT' : 'CREDIT', ...extra});
const snapshot = (transactions = [], bills = []) => ({connection: {id: item, status: 'UPDATED', connector: {name: 'Banco Teste'}},
  accounts: [{id: 'bank', type: 'BANK', name: 'Banco Teste', balance: 3000, currencyCode: 'BRL'},
    {id: 'A', type: 'CREDIT', subtype: 'CREDIT_CARD', name: 'Cartão Teste', currencyCode: 'BRL',
      creditData: {creditLimit: 5000, availableCreditLimit: 3000, balanceDueDate: '2027-01-15', balanceCloseDate: '2027-01-05'}}], transactions, bills, investments: []});
const base = () => { const state = seedState(TODAY); state.transactions = []; state.installments = []; return state; };
const sync = (transactions, state = base(), bills) => projectOpenFinance(state, [snapshot(transactions, bills)], [], NOW, START);
const cardOf = state => state.cards.find(row => row.name === 'Cartão Teste');
const invoice = (state, month = '2027-01', today = TODAY) => invoiceFor(state, cardOf(state), month, today);
const manual = (state, extra = {}) => {
  const card = cardOf(state), row = {id: 'manual', type: 'expense', amount: 9990, description: 'Tênis', date: '2026-12-20', status: 'completed',
    categoryId: 'shopping', accountId: card.accountId, cardId: card.id, toAccountId: '', hidden: false, source: 'manual', installmentCount: 1, ...extra};
  assertPurchaseAllowed(state, row); state.transactions.push(row); return validateState(state);
};
const usd = (extra = {}) => buy('usd', 10, '2026-12-22', {description: 'Assinatura Fictícia', currencyCode: 'USD', ...extra});

test('compra em dólar entra na fatura pelo valor em reais informado pelo banco', () => {
  const state = sync([usd({amountInAccountCurrency: 54.2}), usd({id: 'usd2', date: '2027-01-22', amountInAccountCurrency: 55.1})]);
  assert.equal(state.openFinance.review.length, 0);
  assert.equal(invoice(state).total, 5420);
  assert.deepEqual(state.transactions.find(row => row.date === '2026-12-22').openFinance.foreign, {currency: 'USD', amount: 1000});
  assert.ok(state.transactions.some(row => row.amount === 5510), 'a cobrança do mês seguinte também entra');
});

test('estorno em dólar mantém o sinal de amount, seja qual for o sinal do valor em reais', () => {
  for (const amountInAccountCurrency of [20, -20]) {
    const state = sync([buy('compra', 100, '2026-12-20'), usd({amount: -4, type: 'CREDIT', operationType: 'ESTORNO', amountInAccountCurrency})]);
    assert.equal(invoice(state).total, 8000);
  }
});

test('sem valor em reais a compra em dólar continua em conferência e sai de lá quando o valor chega', () => {
  for (const amountInAccountCurrency of [undefined, null, 0, 'abc']) {
    const state = sync([usd({amountInAccountCurrency})]);
    assert.equal(state.openFinance.review.length, 1);
    assert.match(state.openFinance.review[0].reason, /não informou o valor em reais/);
    assert.equal(state.transactions.length, 0);
    const later = sync([usd({amountInAccountCurrency: 54.2})], state);
    assert.deepEqual([later.openFinance.review.length, invoice(later).total], [0, 5420]);
  }
});

test('compra à mão no cartão do banco entra na fatura e não conta em dobro quando o banco envia', () => {
  let state = manual(sync([buy('mercado', 50, '2026-12-19')]));
  assert.equal(invoice(state).total, 14990);
  const bought = buy('LOJA TENIS', 99.9, '2026-12-21');
  state = sync([buy('mercado', 50, '2026-12-19'), bought], state);
  assert.equal(invoice(state).total, 14990);
  assert.equal(financialReport(state, '2027-01', {basis: 'consumption'}).summary.expense, 14990);
  assert.equal(summaryFor(state, '2027-01', {today: TODAY}).spending, 14990);
  const mine = state.transactions.find(row => row.id === 'manual'), bank = state.transactions.find(row => row.amount === 9990 && row.source === 'open-finance');
  assert.deepEqual([mine.reconciliation.auto, bank.categoryId], [true, 'shopping']);
  state = sync([buy('mercado', 50, '2026-12-19'), bought], state);
  assert.equal(invoice(state).total, 14990);
  undoReconciliation(state, 'manual');
  state = sync([buy('mercado', 50, '2026-12-19'), bought], validateState(state));
  assert.equal(invoice(state).total, 24980, 'desfeita por você, não é refeita sozinha');
});

test('compra parcelada à mão combina com a primeira parcela do banco', () => {
  let state = manual(sync([]), {amount: 30000, installmentCount: 3});
  assert.deepEqual(['2027-01', '2027-02', '2027-03', '2027-04'].map(month => invoice(state, month).total), [10000, 10000, 10000, 0]);
  state = sync([buy('LOJA 1/3', 100, '2026-12-20', {creditCardMetadata: {installmentNumber: 1, totalInstallments: 3, purchaseDate: '2026-12-20'}})], state);
  assert.equal(invoice(state).total, 10000);
  assert.ok(state.transactions.find(row => row.id === 'manual').reconciliation);
});

test('duas compras iguais: cada uma do banco combina com uma só das suas', () => {
  let state = manual(manual(sync([])), {id: 'manual2'});
  const first = buy('LOJA', 99.9, '2026-12-20'), second = buy('LOJA de novo', 99.9, '2026-12-20');
  state = sync([first], state);
  assert.deepEqual([invoice(state).total, state.transactions.filter(row => row.reconciliation).length], [19980, 1]);
  state = sync([first, second], state);
  assert.deepEqual([invoice(state).total, state.transactions.filter(row => row.reconciliation).length], [19980, 2]);
});

test('compra do banco que já existia vira só sugestão e pode ser conciliada', () => {
  const state = manual(sync([buy('LOJA', 99.9, '2026-12-20')]));
  const [pair] = reconciliationSuggestions(state);
  reconcileTransactions(state, pair.manual.id, pair.bank.id);
  assert.equal(invoice(validateState(state)).total, 9990);
});

test('fatura fechada pelo banco vale pelo total dele e separa a compra lançada à mão', () => {
  const state = manual(sync([]));
  const closed = sync([], state, [{id: 'b', accountId: 'A', dueDate: '2027-01-15', billClosingDate: '2026-12-27', totalAmount: 200, totalAmountCurrencyCode: 'BRL', payments: []}]);
  const result = invoice(closed);
  assert.deepEqual([result.total, result.items.length, result.outsideItems.length], [20000, 0, 1]);
  assert.equal(summaryFor(closed, '2027-01', {today: TODAY}).spending, 0);
  assert.throws(() => manual(sync([], closed, [{id: 'b', accountId: 'A', dueDate: '2027-01-15', billClosingDate: '2026-12-10', totalAmount: 200, totalAmountCurrencyCode: 'BRL', payments: []}]), {id: 'x', date: '2026-12-05'}), /já fechou/);
});

test('pagamento de cartão do banco continua vindo só do banco', () => {
  const state = manual(sync([]));
  assert.throws(() => registerInvoicePayment(state, {id: 'p', cardId: cardOf(state).id, month: '2027-01', accountId: cardOf(state).accountId, date: TODAY, amount: 100}), /Open Finance/);
});

test('excluir de vez apaga só o que foi lançado no app', () => {
  let state = sync([buy('banco', 50, '2026-12-19')]);
  const before = accountBalance(state, 'bank');
  const row = {id: 'luz', type: 'expense', amount: 4000, description: 'Luz', date: '2026-12-10', status: 'pending', settledAt: null, categoryId: 'home', accountId: 'bank', cardId: '', toAccountId: '', hidden: false, source: 'manual'};
  state.transactions.push(row);
  settleTransaction(state, 'luz', '2026-12-11');
  assert.equal(accountBalance(state, 'bank'), before - 4000);
  assert.throws(() => settleTransaction(state, 'luz', '2026-12-11'), 'marcar como pago duas vezes não duplica');
  deleteTransaction(state, 'luz');
  assert.equal(accountBalance(validateState(state), 'bank'), before);
  assert.throws(() => deleteTransaction(state, state.transactions.find(t => t.source === 'open-finance').id), /Ocultar/);
  state = manual(state); deleteTransaction(state, 'manual');
  assert.equal(invoice(validateState(state)).total, 5000);
});

test('compra de fatura paga não pode ser apagada, mas a categoria pode mudar', () => {
  const state = base();
  state.cards.push({id: 'c', name: 'Manual', accountId: 'bank', limit: 100000, closingDay: 1, dueDay: 10, color: '#7962bf'});
  state.transactions.push({id: 'p', type: 'expense', amount: 5000, description: 'Compra', date: '2026-11-20', status: 'completed', categoryId: 'shopping', accountId: 'bank', cardId: 'c', toAccountId: '', hidden: false, source: 'manual', installmentCount: 1});
  registerInvoicePayment(state, {id: 'pay', cardId: 'c', month: '2026-12', accountId: 'bank', date: '2026-12-10', amount: 5000});
  assert.throws(() => deleteTransaction(state, 'p'));
  assert.throws(() => deleteTransaction(state, 'pay'), /fatura/);
  assert.throws(() => cancelTransaction(state, 'p'));
  changeCategory(state, 'p', 'food');
  assert.equal(validateState(state).transactions.find(row => row.id === 'p').categoryId, 'food');
  assert.throws(() => changeCategory(state, 'p', 'inexistente'), /existente/);
});

test('categoria escolhida em lançamento do banco permanece depois de sincronizar', () => {
  const rows = [buy('LOJA', 99.9, '2026-12-20')], state = sync(rows);
  changeCategory(state, state.transactions[0].id, 'food');
  assert.equal(sync(rows, state).transactions[0].categoryId, 'food');
});
