// Liga um lançamento feito à mão ao mesmo lançamento importado do banco.
// O manual fica guardado como cancelado (fora de todas as contas) e pode voltar.
const WINDOW_DAYS = 7;
const gap = (a, b) => Math.abs(Date.parse(a + 'T12:00:00Z') - Date.parse(b + 'T12:00:00Z')) / 86_400_000;
const imported = row => row.source === 'open-finance';
const manualDates = row => [row.date, row.dueDate, row.settledAt].filter(Boolean);
const distance = (manual, bank) => Math.min(...manualDates(manual).map(date => gap(date, bank.date)));

export const isReconciled = row => Boolean(row.reconciliation);
export const reconciledManual = (state, bankId) => state.transactions.find(row => row.reconciliation?.transactionId === bankId);

const canBeManual = row => !imported(row) && !isReconciled(row) && row.status !== 'cancelled' && !row.cardId && !row.invoicePaymentId;
const canBeBank = (row, startDate) => imported(row) && row.status !== 'cancelled' && !row.openFinance?.movement && !row.openFinance?.credit &&
  (!startDate || ((row.cardId && row.openFinance?.dueDate) || row.date) >= startDate);
const linkedIds = state => new Set(state.transactions.map(row => row.reconciliation?.transactionId).filter(Boolean));

/** Lançamentos do banco que podem ser o mesmo; os mais parecidos primeiro. */
export function reconciliationCandidates(state, manualId) {
  const manual = state.transactions.find(row => row.id === manualId);
  if (!manual || !canBeManual(manual)) return [];
  const used = linkedIds(state);
  return state.transactions.filter(row => canBeBank(row, state.openFinance?.startDate) && !used.has(row.id) && row.type === manual.type &&
    Math.abs(row.amount - manual.amount) <= manual.amount * .2 && distance(manual, row) <= 31)
    .sort((a, b) => Math.abs(a.amount - manual.amount) - Math.abs(b.amount - manual.amount) ||
      Number(b.accountId === manual.accountId) - Number(a.accountId === manual.accountId) || distance(manual, a) - distance(manual, b));
}

/** Pares muito prováveis: mesma conta, tipo e valor, com até sete dias de diferença. */
export function reconciliationSuggestions(state) {
  const taken = linkedIds(state), pairs = [], banks = new Map();
  for (const bank of state.transactions) {
    if (taken.has(bank.id) || !canBeBank(bank, state.openFinance?.startDate)) continue;
    const key = [bank.type, bank.amount, bank.accountId].join('|');
    if (!banks.has(key)) banks.set(key, []);
    banks.get(key).push(bank);
  }
  for (const manual of state.transactions) {
    if (!canBeManual(manual)) continue;
    for (const bank of banks.get([manual.type, manual.amount, manual.accountId].join('|')) || []) {
      const days = distance(manual, bank);
      if (days <= WINDOW_DAYS && !manual.notSameAs?.includes(bank.id) &&
          (manual.type !== 'transfer' || manual.toAccountId === bank.toAccountId)) pairs.push({manual, bank, days});
    }
  }
  const seen = new Set();
  return pairs.sort((a, b) => a.days - b.days).filter(({manual, bank}) => {
    if (seen.has(manual.id) || seen.has(bank.id)) return false;
    seen.add(manual.id); seen.add(bank.id);
    return true;
  });
}

export function reconcileTransactions(state, manualId, bankId) {
  const manual = state.transactions.find(row => row.id === manualId), bank = state.transactions.find(row => row.id === bankId);
  if (!manual || !canBeManual(manual)) throw new Error('Este lançamento não pode ser conciliado.');
  if (!bank || !canBeBank(bank)) throw new Error('Escolha um lançamento importado do banco.');
  if (bank.type !== manual.type) throw new Error('Os dois lançamentos precisam ser do mesmo tipo.');
  if (reconciledManual(state, bankId)) throw new Error('Este lançamento do banco já foi conciliado com outro.');
  manual.reconciliation = {transactionId: bankId, status: manual.status || 'completed', settledAt: manual.settledAt || null};
  // A categoria escolhida por você vale quando o banco não trouxe nenhuma.
  if (!bank.categoryId && manual.categoryId) {
    manual.reconciliation.categoryId = manual.categoryId;
    bank.categoryId = manual.categoryId;
    bank.openFinance.categoryOverride = true;
  }
  manual.status = 'cancelled';
  manual.settledAt = null;
  return manual;
}

function restore(state, manual) {
  const {transactionId, status, settledAt, categoryId} = manual.reconciliation;
  const bank = state.transactions.find(row => row.id === transactionId);
  if (categoryId && bank?.categoryId === categoryId) {
    bank.categoryId = '';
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
