// Liga um lançamento feito à mão ao mesmo lançamento importado do banco.
// O manual fica guardado como cancelado (fora de todas as contas) e pode voltar.
import {installmentAmount} from './billing.mjs';

const WINDOW_DAYS = 7, CARD_DAYS = 5;
const gap = (a, b) => Math.abs(Date.parse(a + 'T12:00:00Z') - Date.parse(b + 'T12:00:00Z')) / 86_400_000;
const imported = row => row.source === 'open-finance';
const bankDate = row => row.openFinance?.purchaseDate || row.date;
const manualDates = row => [row.date, row.dueDate, row.settledAt].filter(Boolean);
const distance = (manual, bank) => Math.min(...manualDates(manual).map(date => gap(date, bankDate(bank))));

export const isReconciled = row => Boolean(row.reconciliation);
export const reconciledManual = (state, bankId) => state.transactions.find(row => row.reconciliation?.transactionId === bankId);

const canBeManual = row => !imported(row) && !isReconciled(row) && row.status !== 'cancelled' && !row.invoicePaymentId;
// Compra no cartão só combina com o mesmo cartão. Parcelada, combina com a primeira parcela enviada.
const sameCard = (manual, bank) => !manual.cardId || manual.cardId === bank.cardId;
const expectedAmount = (manual, bank) => {
  const count = manual.installmentCount || 1;
  return manual.cardId && count > 1 && bank.openFinance?.installments === count ? installmentAmount(manual.amount, count, 0) : manual.amount;
};
const sameAmount = (manual, bank) => {
  const count = manual.installmentCount || 1;
  if (!manual.cardId || count === 1) return manual.amount === bank.amount && !(manual.cardId && bank.openFinance?.installments > 1);
  // Cada banco distribui os centavos da divisão de um jeito.
  return bank.openFinance?.installments === count && bank.openFinance.installment === 1 && Math.abs(bank.amount - manual.amount / count) < count;
};
const samePurchase = (manual, bank) => bank.type === manual.type && bank.accountId === manual.accountId && sameCard(manual, bank) &&
  sameAmount(manual, bank) && !manual.notSameAs?.includes(bank.id) && (manual.type !== 'transfer' || manual.toAccountId === bank.toAccountId);
const canBeBank = (row, startDate) => imported(row) && row.status !== 'cancelled' && !row.openFinance?.movement && !row.openFinance?.credit &&
  (!startDate || ((row.cardId && row.openFinance?.dueDate) || row.date) >= startDate);
const linkedIds = state => new Set(state.transactions.map(row => row.reconciliation?.transactionId).filter(Boolean));

/** Lançamentos do banco que podem ser o mesmo; os mais parecidos primeiro. */
export function reconciliationCandidates(state, manualId) {
  const manual = state.transactions.find(row => row.id === manualId);
  if (!manual || !canBeManual(manual)) return [];
  const used = linkedIds(state);
  return state.transactions.filter(row => canBeBank(row, state.openFinance?.startDate) && !used.has(row.id) && row.type === manual.type && sameCard(manual, row) &&
    Math.abs(row.amount - expectedAmount(manual, row)) <= expectedAmount(manual, row) * .2 && distance(manual, row) <= 31)
    .sort((a, b) => Math.abs(a.amount - expectedAmount(manual, a)) - Math.abs(b.amount - expectedAmount(manual, b)) ||
      Number(b.accountId === manual.accountId) - Number(a.accountId === manual.accountId) || distance(manual, a) - distance(manual, b));
}

/** Pares muito prováveis: mesma conta, tipo e valor, com até sete dias de diferença. */
function likelyPairs(state, {window = WINDOW_DAYS, manualRow = () => true, bankRow = () => true} = {}) {
  const taken = linkedIds(state), pairs = [], banks = new Map();
  for (const bank of state.transactions) {
    if (taken.has(bank.id) || !bankRow(bank) || !canBeBank(bank, state.openFinance?.startDate)) continue;
    const key = [bank.type, bank.openFinance.installments > 1 ? 'parcelas' : bank.amount, bank.accountId].join('|');
    if (!banks.has(key)) banks.set(key, []);
    banks.get(key).push(bank);
  }
  for (const manual of state.transactions) {
    if (!canBeManual(manual) || !manualRow(manual)) continue;
    for (const kind of [manual.amount, 'parcelas']) for (const bank of banks.get([manual.type, kind, manual.accountId].join('|')) || []) {
      const days = distance(manual, bank);
      if (days <= window && samePurchase(manual, bank)) pairs.push({manual, bank, days});
    }
  }
  const seen = new Set();
  return pairs.sort((a, b) => a.days - b.days).filter(({manual, bank}) => {
    if (seen.has(manual.id) || seen.has(bank.id)) return false;
    seen.add(manual.id); seen.add(bank.id);
    return true;
  });
}

export const reconciliationSuggestions = state => likelyPairs(state);

/** Compra lançada à mão no cartão: quando a mesma chega do banco pela primeira vez, junta sozinho. Dá para desfazer. */
export function autoReconcileCards(state, knownIds) {
  const pairs = likelyPairs(state, {window: CARD_DAYS, manualRow: row => Boolean(row.cardId), bankRow: row => Boolean(row.cardId) && !knownIds.has(row.id)});
  for (const {manual, bank} of pairs) reconcileTransactions(state, manual.id, bank.id).reconciliation.auto = true;
  return pairs.length;
}

export function reconcileTransactions(state, manualId, bankId) {
  const manual = state.transactions.find(row => row.id === manualId), bank = state.transactions.find(row => row.id === bankId);
  if (!manual || !canBeManual(manual)) throw new Error('Este lançamento não pode ser conciliado.');
  if (!bank || !canBeBank(bank)) throw new Error('Escolha um lançamento importado do banco.');
  if (bank.type !== manual.type) throw new Error('Os dois lançamentos precisam ser do mesmo tipo.');
  if (!sameCard(manual, bank)) throw new Error('Escolha uma compra do mesmo cartão.');
  if (reconciledManual(state, bankId)) throw new Error('Este lançamento do banco já foi conciliado com outro.');
  manual.reconciliation = {transactionId: bankId, status: manual.status || 'completed', settledAt: manual.settledAt || null};
  // Vale a categoria escolhida por você, menos quando ficou em “Outros” ou a do banco já foi ajustada.
  if (manual.categoryId && manual.categoryId !== bank.categoryId && (!bank.categoryId || manual.categoryId !== 'other' && !bank.openFinance.categoryOverride)) {
    manual.reconciliation.categoryId = manual.categoryId;
    manual.reconciliation.bankCategoryId = bank.categoryId || '';
    bank.categoryId = manual.categoryId;
    bank.openFinance.categoryOverride = true;
  }
  manual.status = 'cancelled';
  manual.settledAt = null;
  return manual;
}

function restore(state, manual) {
  const {transactionId, status, settledAt, categoryId, bankCategoryId = ''} = manual.reconciliation;
  const bank = state.transactions.find(row => row.id === transactionId);
  if (categoryId && bank?.categoryId === categoryId) {
    bank.categoryId = state.categories.some(row => row.id === bankCategoryId) ? bankCategoryId : '';
    bank.openFinance.categoryOverride = false;
  }
  manual.status = status;
  manual.settledAt = settledAt;
  delete manual.reconciliation;
  return transactionId;
}

export function undoReconciliation(state, manualId) {
  const manual = state.transactions.find(row => row.id === manualId);
  if (!manual?.reconciliation) throw new Error('Este lançamento não está conciliado.');
  const transactionId = restore(state, manual);
  // Desfazer significa "não são o mesmo": não sugerir este par de novo.
  manual.notSameAs = [...new Set([...(manual.notSameAs || []), transactionId])].slice(-20);
  return manual;
}

export function dismissSuggestion(state, manualId, bankId) {
  const manual = state.transactions.find(row => row.id === manualId);
  if (!manual) throw new Error('Lançamento não encontrado.');
  manual.notSameAs = [...new Set([...(manual.notSameAs || []), bankId])].slice(-20);
}

/** Se o lançamento do banco foi excluído ou saiu do período, o manual volta a valer para o gasto não sumir. */
export function releaseOrphans(state) {
  const active = new Set(state.transactions.filter(row => canBeBank(row, state.openFinance?.startDate)).map(row => row.id));
  for (const row of state.transactions) if (row.reconciliation && !active.has(row.reconciliation.transactionId)) restore(state, row);
}
