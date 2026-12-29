// Quando a instituição não informa o pagamento dentro da fatura, procura a prova no
// próprio extrato: o crédito no cartão ou o débito "pagamento de fatura" na conta.
// Só vincula quando existe uma única resposta possível; o resto é avisado na tela.
const days = (from, to) => (Date.parse(to + 'T12:00:00Z') - Date.parse(from + 'T12:00:00Z')) / 86_400_000;
const AFTER_DUE = 60, SAME_PAYMENT = 3;

export function linkBankPayments(bills, evidence, {itemOf, addMonth}) {
  const links = [], unlinked = [];
  for (const bill of bills) delete bill.inferredPayments;
  const opening = bill => bill.closingDate || addMonth(bill.dueDate.slice(0, 7), -1) + '-28';
  const waiting = bills.filter(bill => bill.total > 0 && !bill.payments?.length && !(bill.paid > 0));
  const reported = bills.flatMap(bill => (bill.payments || []).map(payment => ({...payment, cardId: bill.cardId})));
  const paidOf = bill => (bill.inferredPayments || []).reduce((sum, payment) => sum + payment.amount, 0);
  const fits = (bill, payment) => itemOf.get(bill.cardId) === payment.item && payment.date >= opening(bill) && days(bill.dueDate, payment.date) <= AFTER_DUE &&
    payment.amount <= bill.total - paidOf(bill);
  const isReported = payment => reported.some(item => item.amount === payment.amount && item.date && itemOf.get(item.cardId) === payment.item &&
    (!payment.cardId || item.cardId === payment.cardId) && Math.abs(days(item.date, payment.date)) <= SAME_PAYMENT);

  // O mesmo pagamento aparece no cartão e na conta: junta os dois antes de contar.
  const card = evidence.filter(row => row.cardId && !isReported(row)).map(row => ({...row, rows: [row]}));
  const bank = [];
  for (const row of evidence.filter(row => !row.cardId && !isReported(row))) {
    const pair = card.filter(item => item.rows.length === 1 && item.item === row.item && item.amount === row.amount && Math.abs(days(item.date, row.date)) <= SAME_PAYMENT);
    if (pair.length === 1) pair[0].rows.push(row);
    else if (!pair.length) bank.push({...row, rows: [row]});
  }
  const link = (bill, payment) => {
    (bill.inferredPayments ||= []).push({amount: payment.amount, date: payment.date});
    links.push({billId: bill.id, ids: payment.rows.map(row => row.id), reviewIds: payment.rows.map(row => row.reviewId)});
  };
  const keep = (payment, candidates) => candidates.length && unlinked.push({amount: payment.amount, date: payment.date, billIds: candidates.map(bill => bill.id)});
  const order = (a, b) => a.date.localeCompare(b.date);
  for (const payment of card.sort(order)) {
    const candidates = waiting.filter(bill => bill.cardId === payment.cardId && fits(bill, payment));
    const exact = candidates.filter(bill => bill.total - paidOf(bill) === payment.amount);
    const [only] = exact.length === 1 ? exact : candidates.length === 1 ? candidates : [];
    if (only) link(only, payment); else keep(payment, candidates);
  }
  // Na conta não dá para saber qual cartão foi pago: exige valor igual e uma só fatura e um só débito.
  const exactFor = payment => waiting.filter(bill => fits(bill, payment) && !paidOf(bill) && bill.total === payment.amount);
  const choices = bank.sort(order).map(payment => [payment, exactFor(payment)]);
  for (const [payment, exact] of choices) {
    const rivals = choices.filter(([, other]) => exact.length === 1 && other.includes(exact[0])).length;
    if (exact.length === 1 && rivals === 1) link(exact[0], payment);
    else keep(payment, exact.length ? exact : waiting.filter(bill => fits(bill, payment)));
  }
  return {links, unlinked: unlinked.slice(0, 200)};
}
