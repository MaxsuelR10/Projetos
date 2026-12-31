// Pure billing rules. Dates are civil ISO dates; amounts are integer cents.
const isDay = day => Number.isInteger(day) && day >= 1 && day <= 31;
export function validMonth(month) {
  return typeof month === 'string' && /^(?:[1-9]\d{3})-(?:0[1-9]|1[0-2])$/.test(month);
}
export function addMonth(month, offset) {
  if (!validMonth(month) || !Number.isInteger(offset)) throw new Error('Mês inválido.');
  const [year, number] = month.split('-').map(Number);
  const date = new Date(Date.UTC(year, number - 1 + offset, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}
export function civilDate(month, day) {
  if (!validMonth(month) || !isDay(day)) throw new Error('Dia ou mês inválido.');
  const [year, number] = month.split('-').map(Number);
  const last = new Date(Date.UTC(year, number, 0)).getUTCDate();
  return `${month}-${String(Math.min(day, last)).padStart(2, '0')}`;
}
export function validCivilDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  return validMonth(date.slice(0, 7)) && isDay(Number(date.slice(8))) && civilDate(date.slice(0, 7), Number(date.slice(8))) === date;
}
export const cycleConfigured = card => isDay(card.closingDay) && isDay(card.dueDay);
export function invoiceDates(card, month) {
  if (!cycleConfigured(card)) throw new Error('Informe o dia de fechamento do cartão.');
  const closingMonth = addMonth(month, card.dueDay <= card.closingDay ? -1 : 0);
  return {startDate: civilDate(addMonth(closingMonth, -1), card.closingDay), closingDate: civilDate(closingMonth, card.closingDay), dueDate: civilDate(month, card.dueDay)};
}
export function purchaseInvoiceMonth(card, date, installmentIndex = 0) {
  if (!validCivilDate(date) || !Number.isInteger(installmentIndex) || installmentIndex < 0) throw new Error('Compra ou parcela inválida.');
  // Legacy cards keep their calendar-month behavior until the user supplies a closing day.
  if (!cycleConfigured(card)) return addMonth(date.slice(0, 7), installmentIndex);
  const onOrAfterClosing = date >= civilDate(date.slice(0, 7), card.closingDay);
  const dueNextMonth = card.dueDay <= card.closingDay;
  return addMonth(date.slice(0, 7), Number(onOrAfterClosing) + Number(dueNextMonth) + installmentIndex);
}
// Compra lançada à mão em cartão do Open Finance: usa o fechamento real de cada fatura, quando conhecido.
export function manualInvoiceMonth(state, card, date) {
  let month = purchaseInvoiceMonth(card, date);
  if (!card.openFinance) return month;
  const closings = new Map();
  for (const {dueDate, closingDate} of [card.openFinance, ...(state.openFinance?.bills || []).filter(bill=>bill.cardId===card.id)])
    if (dueDate && closingDate) closings.set(dueDate.slice(0,7),closingDate);
  const previous = closings.get(addMonth(month,-1)), current = closings.get(month);
  if (previous && date<previous) month = addMonth(month,-1);
  else if (current && date>=current) month = addMonth(month,1);
  return month;
}
const civilToday = () => new Date().toLocaleDateString('sv-SE',{timeZone:'America/Sao_Paulo'});
const isManualPurchase = row => row.source !== 'open-finance';
const manualItem = (state, card, row, month) => {
  if (!isManualPurchase(row) || !cycleConfigured(card)) return null;
  const first = manualInvoiceMonth(state,card,row.date), count = row.installmentCount || 1;
  const index = (Number(month.slice(0,4))-Number(first.slice(0,4)))*12+Number(month.slice(5))-Number(first.slice(5));
  if (index<0 || index>=count) return null;
  return {transactionId:row.id,description:row.description,categoryId:row.categoryId,purchaseDate:row.date,index,count,
    amount:installmentAmount(row.amount,count,index),manual:true};
};
export function installmentAmount(total, count, index) {
  if (!Number.isSafeInteger(total) || total <= 0 || !Number.isInteger(count) || count < 1 || count > 600 || count > total || !Number.isInteger(index) || index < 0 || index >= count) throw new Error('Quantidade de parcelas incompatível com o valor da compra.');
  return Math.floor(total / count) + Number(index < total % count);
}
const payments = state => state.invoicePayments || [];
const activePayments = state => payments(state).filter(payment => !payment.cancelledAt);
const purchases = (state, cardId) => state.transactions.filter(t => t.cardId === cardId && t.type === 'expense' && t.status !== 'cancelled');
export const hasPaidPurchase = (state, transactionId) => activePayments(state).some(p => p.items.some(i => i.transactionId === transactionId));
function importedInvoice(state, card, month, today) {
  const start = state.openFinance?.startDate;
  const inMonth = date=>date?.startsWith(month) && (!start || date>=start);
  const bills = (state.openFinance?.bills || []).filter(bill => bill.cardId === card.id && inMonth(bill.dueDate));
  const rows = purchases(state,card.id).filter(row=>inMonth(row.openFinance?.dueDate));
  const manualDue = cycleConfigured(card) ? card.openFinance.dueDate?.startsWith(month) ? card.openFinance.dueDate : civilDate(month,card.dueDay) : null;
  const manualItems = manualDue && inMonth(manualDue) ? purchases(state,card.id).map(row=>manualItem(state,card,row,month)).filter(Boolean) : [];
  const dueDate = bills.map(bill=>bill.dueDate).sort().at(-1) || rows[0]?.openFinance.dueDate || (manualItems.length ? manualDue : null);
  const closingDate = bills.find(bill=>bill.dueDate===dueDate)?.closingDate || rows.find(row=>row.openFinance.closingDate)?.openFinance.closingDate || (manualItems.length ? invoiceDates(card,month).closingDate : null);
  // Fatura já fechada: vale o total do banco, e a compra lançada à mão que não veio nele fica separada, sem somar.
  const now = today || civilToday(), outside = bills.length > 0 && !bills.every(bill=>bill.closingDate>now);
  const items = [...rows.map(row=>({
    transactionId:row.id,description:row.description,categoryId:row.categoryId,
    purchaseDate:'purchaseDate' in row.openFinance ? row.openFinance.purchaseDate : row.date,
    postedDate:row.openFinance.postedDate,cycleBasis:row.openFinance.cycleBasis,
    index:(row.openFinance.installment || 1)-1,count:row.openFinance.installments || 1,
    amount:row.openFinance.credit ? -row.amount : row.amount,
  })),...(outside ? [] : manualItems)];
  const statementTotal = bills.length ? bills.reduce((sum,bill)=>sum+bill.total,0) : null;
  const transactionTotal = items.reduce((sum,item)=>sum+item.amount,0);
  // Pagamentos informados na fatura ou, na falta deles, o identificado no extrato do banco.
  const bankPayments = bills.flatMap(bill=>bill.inferredPayments?.length ? bill.inferredPayments.map(payment=>({...payment,inferred:true})) :
    bill.payments || (bill.paid>0 ? [{amount:bill.paid,date:bill.paymentDate}] : []));
  const paidAmount = bills.reduce((sum,bill)=>sum+bill.paid+(bill.inferredPayments||[]).reduce((value,payment)=>value+payment.amount,0),0);
  const paymentDate = bankPayments.filter(payment=>payment.amount>0).map(payment=>payment.date).filter(Boolean).sort().at(-1) || null;
  const billIds = new Set(bills.map(bill=>bill.id));
  const unlinkedPayments = paidAmount>0 ? [] : (state.openFinance?.unlinkedPayments || []).filter(payment=>payment.billIds.some(id=>billIds.has(id)));
  const manualTotal = outside ? 0 : manualItems.reduce((sum,item)=>sum+item.amount,0);
  const total = statementTotal === null ? transactionTotal : statementTotal+manualTotal;
  const remainingAmount = Math.max(0,total-paidAmount);
  const status = total>0 && paidAmount>=total?'paid':
    !bills.length && !items.length?'unavailable':
    bills.length && remainingAmount>0 && today>dueDate?'overdue':
    paidAmount>0?'partial':bills.length?'closed':closingDate&&today>=closingDate?'awaiting-statement':'open';
  return {cardId:card.id,month,dueDate,closingDate,configured:false,
    items,total,statementTotal,transactionTotal,paidAmount,paymentDate,remainingAmount,payments:[],bankPayments,unlinkedPayments,status,imported:true,
    outsideItems:outside ? manualItems : []};
}
export function invoiceFor(state, card, month, today) {
  if (!validMonth(month)) throw new Error('Mês da fatura inválido.');
  if (card.openFinance) return importedInvoice(state,card,month,today);
  const history = payments(state).filter(p => p.cardId === card.id && p.month === month);
  const recorded = history.filter(p => !p.cancelledAt);
  const items = [];
  for (const transaction of purchases(state, card.id)) {
    const firstMonth = purchaseInvoiceMonth(card, transaction.date);
    const index = (Number(month.slice(0, 4)) - Number(firstMonth.slice(0, 4))) * 12 + Number(month.slice(5)) - Number(firstMonth.slice(5));
    const count = transaction.installmentCount || 1;
    if (index < 0 || index >= count) continue;
    items.push({transactionId: transaction.id, description: transaction.description, categoryId: transaction.categoryId, purchaseDate: transaction.date, index, count, amount: installmentAmount(transaction.amount, count, index)});
  }
  items.sort((a, b) => b.purchaseDate.localeCompare(a.purchaseDate) || a.description.localeCompare(b.description));
  const dates = cycleConfigured(card) ? invoiceDates(card, month) : {closingDate: null, dueDate: civilDate(month, card.dueDay)};
  const total = items.reduce((sum, item) => sum + item.amount, 0);
  const paidAmount = recorded.reduce((sum, payment) => sum + payment.amount, 0);
  const remainingAmount = total - paidAmount;
  const payment = total > 0 && remainingAmount === 0
    ? recorded.reduce((latest, item) => !latest || item.date >= latest.date ? item : latest, undefined)
    : undefined;
  const status = payment ? 'paid'
    : remainingAmount > 0 && today > dates.dueDate ? 'overdue'
    : dates.closingDate && today >= dates.closingDate ? 'closed' : 'open';
  return {cardId: card.id, month, ...dates, configured: cycleConfigured(card), items, total, paidAmount, remainingAmount, payment, payments: history, status};
}
export function invoiceMonths(state, card, beforeMonth) {
  if (card.openFinance) return [...new Set([
    ...(state.openFinance?.bills||[]).filter(bill=>bill.cardId===card.id).map(bill=>bill.dueDate),
    ...purchases(state,card.id).flatMap(row=>row.openFinance ? [row.openFinance.dueDate] : !cycleConfigured(card) ? [] :
      Array.from({length:row.installmentCount||1},(_,index)=>civilDate(addMonth(manualInvoiceMonth(state,card,row.date),index),card.dueDay))),
  ].filter(date=>date&&(!state.openFinance?.startDate||date>=state.openFinance.startDate))
    .map(date=>date.slice(0,7)).filter(month=>month<beforeMonth))].sort();
  const months = new Set();
  for (const transaction of purchases(state, card.id)) {
    const firstMonth = purchaseInvoiceMonth(card, transaction.date);
    for (let index = 0; index < (transaction.installmentCount || 1); index++) {
      const month = addMonth(firstMonth, index);
      if (month >= beforeMonth) break;
      months.add(month);
    }
  }
  return [...months].sort();
}
export function cardCommitment(state, card) {
  if (card.openFinance) {
    const {limit, available} = card.openFinance;
    return {used: limit!=null&&available!=null ? Math.max(0,limit-available) : null,available,overLimit:0};
  }
  const total = purchases(state, card.id).reduce((sum, t) => sum + t.amount, 0);
  const paid = activePayments(state).filter(p => p.cardId === card.id).reduce((sum, p) => sum + p.amount, 0);
  const used = Math.max(0, total - paid);
  return {used, available: Math.max(0, card.limit - used), overLimit: Math.max(0, used - card.limit)};
}
export function creditInstallmentPlans(state) {
  const paidByInvoice = new Map();
  for (const payment of activePayments(state)) {
    const key = JSON.stringify([payment.cardId, payment.month]);
    const records = paidByInvoice.get(key) || [];
    records.push(payment);
    paidByInvoice.set(key, records);
  }
  const paidByPurchase = new Map();
  for (const records of paidByInvoice.values()) {
    let paid = records.reduce((sum, item) => sum + item.amount, 0);
    const latest = records.reduce((fullest, item) => item.items.length >= fullest.items.length ? item : fullest);
    for (const item of latest.items) {
      const installments = paidByPurchase.get(item.transactionId) || new Map();
      installments.set(item.index, Math.min(item.amount, paid));
      paidByPurchase.set(item.transactionId, installments);
      paid = Math.max(0, paid - item.amount);
    }
  }
  return state.transactions.filter(t=>t.cardId&&t.type==='expense'&&t.status!=='cancelled'&&(t.installmentCount||1)>1).map(transaction=>{
    const count=transaction.installmentCount,card=state.cards.find(c=>c.id===transaction.cardId);
    const paidItems=paidByPurchase.get(transaction.id) || new Map();
    const paidIndexes=new Set([...paidItems].filter(([index, amount])=>amount===installmentAmount(transaction.amount,count,index)).map(([index])=>index));
    let nextIndex=0;while(nextIndex<count&&paidIndexes.has(nextIndex))nextIndex++;
    return {id:transaction.id,transactionId:transaction.id,cardId:card.id,name:transaction.description,accountId:transaction.accountId,categoryId:transaction.categoryId,amount:installmentAmount(transaction.amount,count,Math.min(nextIndex,count-1))-(paidItems.get(nextIndex)||0),count,paid:paidIndexes.size,totalAmount:transaction.amount,paidAmount:[...paidItems.values()].reduce((sum,amount)=>sum+amount,0),nextMonth:addMonth(manualInvoiceMonth(state,card,transaction.date),Math.min(nextIndex,count-1)),hidden:false};
  });
}
// No Open Finance cada parcela chega como um lançamento; aqui elas viram uma compra só.
// Parcelas que o banco ainda não enviou são estimadas pelo valor da última recebida.
export function importedInstallmentPlans(state, today) {
  const plans = new Map(), invoices = new Map();
  for (const row of state.transactions) {
    const {installment, installments, dueDate, credit} = row.openFinance || {};
    if (!row.cardId || row.status === 'cancelled' || credit || !(installments>1) || !(installment>=1) || installment>installments || !dueDate) continue;
    const card = state.cards.find(item=>item.id===row.cardId);
    if (!card?.openFinance) continue;
    const month = dueDate.slice(0,7), firstMonth = addMonth(month,1-installment);
    const name = row.description.replace(/\s*[-(]?\s*(?:parc(?:ela)?\.?\s*)?\d{1,3}\s*(?:\/|de)\s*\d{1,3}\s*\)?\s*$/i,'').trim() || row.description;
    let copy = 0, key;
    do key = JSON.stringify([card.id,name.toLowerCase(),installments,firstMonth,copy++]); while (plans.get(key)?.rows.has(installment));
    const plan = plans.get(key) || {card,name,count:installments,firstMonth,rows:new Map()};
    plan.rows.set(installment,row);
    plans.set(key,plan);
  }
  const paidInvoice = (card,month) => {
    const key = card.id+month;
    if (!invoices.has(key)) invoices.set(key,invoiceFor(state,card,month,today).status==='paid');
    return invoices.get(key);
  };
  return [...plans.values()].map(({card,name,count,firstMonth,rows})=>{
    const known = [...rows.keys()].sort((a,b)=>a-b);
    const open = known.find(number=>!paidInvoice(card,addMonth(firstMonth,number-1)));
    const paid = open ? open-1 : known.at(-1), latest = rows.get(known.at(-1));
    const value = number => (rows.get(number) || latest).amount;
    const sum = (from,to) => {let total=0;for(let number=from;number<=to;number++)total+=value(number);return total;};
    return {id:latest.id,transactionId:latest.id,cardId:card.id,name,accountId:latest.accountId,categoryId:latest.categoryId,
      amount:value(Math.min(paid+1,count)),count,paid,totalAmount:sum(1,count),paidAmount:sum(1,paid),
      nextMonth:addMonth(firstMonth,Math.min(paid,count-1)),hidden:false,imported:true};
  });
}
export function assertPurchaseEditable(state, id) {
  if (hasPaidPurchase(state, id)) throw new Error('Esta compra compõe uma fatura já paga. Seu registro está protegido.');
}
export function assertPurchaseAllowed(state, transaction) {
  if (!transaction.cardId || transaction.status === 'cancelled') return;
  const card = state.cards.find(c => c.id === transaction.cardId);
  if (!card || card.accountId !== transaction.accountId || transaction.type !== 'expense') throw new Error('A compra precisa usar um cartão da conta selecionada.');
  const count = transaction.installmentCount || 1;
  installmentAmount(transaction.amount, count, 0);
  if (card.openFinance) {
    if (!cycleConfigured(card)) throw new Error('Informe o fechamento e o vencimento deste cartão em Cartões, Editar, antes de lançar a compra.');
    const month = manualInvoiceMonth(state,card,transaction.date), start = state.openFinance?.startDate, now = civilToday();
    if (start && civilDate(month,card.dueDay)<start) throw new Error('A compra cairia em uma fatura anterior ao período importado do banco.');
    const saved = state.transactions.find(row=>row.id===transaction.id);
    const unchanged = saved && saved.status!=='cancelled' && saved.date===transaction.date && saved.cardId===transaction.cardId;
    if (!unchanged && (state.openFinance?.bills||[]).some(bill=>bill.cardId===card.id&&bill.month===month&&!(bill.closingDate>now)))
      throw new Error('O banco já fechou a fatura dessa data. Se a compra não veio nela, use a data da próxima fatura.');
    return;
  }
  const paidMonths = new Set(activePayments(state).filter(payment => payment.cardId === card.id).map(payment => payment.month));
  for (let i = 0; i < count; i++) {
    const reference = purchaseInvoiceMonth(card, transaction.date, i);
    if (paidMonths.has(reference) && invoiceFor(state, card, reference).status === 'paid') throw new Error('A compra cairia em uma fatura já paga. Revise a data ou o cartão.');
  }
}
function validatePaymentDetails(state, accountId, date, amount, available) {
  if (!validCivilDate(date)) throw new Error('Informe uma data válida para o pagamento.');
  if (!state.accounts.some(a => a.id === accountId)) throw new Error('Selecione uma conta de pagamento válida.');
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > available) throw new Error('Informe um valor de pagamento entre um centavo e o saldo da fatura.');
}
export function registerInvoicePayment(state, {cardId, month, accountId, date, id, amount}) {
  if (state.cards.find(card=>card.id===cardId)?.openFinance) throw new Error('Pagamentos deste cartão são recuperados pelo Open Finance.');
  if (!id || state.transactions.some(t => t.id === id)) throw new Error('Identificador de pagamento inválido ou já utilizado.');
  const card = state.cards.find(c => c.id === cardId);
  if (!card) throw new Error('Cartão não encontrado.');
  const invoice = invoiceFor(state, card, month);
  if (!invoice.configured) throw new Error('Configure o fechamento do cartão antes de registrar pagamentos.');
  if (invoice.payment) throw new Error('Esta fatura já foi paga. Nenhum débito adicional foi registrado.');
  if (!invoice.total) throw new Error('Uma fatura vazia não pode ser paga.');
  amount ??= invoice.remainingAmount;
  validatePaymentDetails(state, accountId, date, amount, invoice.remainingAmount);
  const payment = {id, cardId, month, accountId, date, amount, originalAmount: invoice.total, items: invoice.items.map(item => ({transactionId: item.transactionId, index: item.index, amount: item.amount, purchaseAmount: state.transactions.find(t=>t.id===item.transactionId).amount, purchaseDate: item.purchaseDate, installmentCount: item.count}))};
  const categoryId=state.categories.find(c=>c.id==='other')?.id||state.categories[0]?.id||'';
  const transaction = {id, description: `Pagamento de fatura · ${card.name} · ${month}`, amount, date, settledAt: date, type: 'expense', status: 'completed', categoryId, accountId, cardId: '', hidden: false, source: 'invoice', invoicePaymentId: id};
  // Caller commits a cloned state once; validation/storage failure leaves the original intact.
  (state.invoicePayments ||= []).push(payment);
  state.transactions.push(transaction);
  return payment;
}
export function editInvoicePayment(state, id, {accountId, date, amount}) {
  const payment = activePayments(state).find(item => item.id === id);
  if (!payment) throw new Error('Pagamento ativo não encontrado.');
  const card = state.cards.find(item => item.id === payment.cardId);
  const invoice = invoiceFor(state, card, payment.month);
  validatePaymentDetails(state, accountId, date, amount, invoice.remainingAmount + payment.amount);
  payment.originalAmount ??= invoice.total;
  Object.assign(payment, {accountId, date, amount});
  Object.assign(state.transactions.find(item => item.id === id), {accountId, date, settledAt: date, amount});
}
export function cancelInvoicePayment(state, id, date) {
  if (!validCivilDate(date)) throw new Error('Data de cancelamento inválida.');
  const payment = activePayments(state).find(item => item.id === id);
  if (!payment) throw new Error('Pagamento ativo não encontrado.');
  payment.cancelledAt = date;
  state.transactions.find(item => item.id === id).status = 'cancelled';
}
