import {createHash} from 'node:crypto';
import {normalize, validateState} from './dist/domain.mjs';
import {suggestInstitution} from './dist/institutions.mjs';
import {addMonth, cycleConfigured} from './dist/billing.mjs';
import {autoReconcileCards, releaseOrphans} from './dist/reconciliation.mjs';
import {linkBankPayments} from './open-finance-payments.mjs';
import {currentTransactionDate, onOrAfterStart, pluggyCivilDate as civil} from './open-finance-period.mjs';
import {cardChargeCycle} from './open-finance-card.mjs';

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
// Compra em outra moeda: vale o valor em reais que o banco informou, com o sinal original.
// Sem esse valor a linha segue como veio e vai para conferência; o câmbio nunca é estimado.
const inReais = row => {
  const value = row.amountInAccountCurrency;
  if (!row.currencyCode || row.currencyCode === 'BRL' || !cents(value) || !cents(row.amount)) return row;
  return {...row,amount:Math.sign(row.amount)*Math.abs(value),currencyCode:'BRL',foreign:{currency:label(row.currencyCode,3),amount:Math.abs(cents(row.amount))}};
};
const matches = (source, pattern) => pattern.test(normalize(source));
const isPayment = (row, card, amount) => amount < 0 && (row.operationType === 'PAGAMENTO_FATURA' ||
  (card && row.operationType === 'PAGAMENTO') || matches(row.description || row.descriptionRaw,
    /\bpagamento (?:da |de |de uma )?fatura\b|^pagamento recebido\b/));
const transferOperation = row => /^(PIX|TED|DOC|TRANSFERENCIA)/.test(row.operationType || '') ||
  /^(PIX|TED|DOC|TRANSFERENCIA)$/.test(row.paymentData?.paymentMethod || '') ||
  matches(row.description || row.descriptionRaw,/\b(pix|ted|doc|transferencia)\b/);
const participant = (row, debit) => legalDocument((debit ? row.paymentData?.receiver : row.paymentData?.payer)?.documentNumber?.value);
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
  of.review = of.review.filter(row => !refreshed.has(row.item) || ((row.dueDate||row.date) && !onOrAfterStart(row.dueDate||row.date,startDate)));
  const accounts = new Map(), bills = new Map(of.bills.map(bill => [bill.id, bill]));
  const returnedBills = new Map(bills), paymentEvidence = [];
  const review = (item, source, reason, row = {}, kind = 'Revisão', choice = '', dueDate = null) => {
    if (of.review.length >= 3000) throw new Error('Volume de lançamentos para revisão excede o limite.');
    const id = idOf('review', item, kind, row.id || reason);
    const prior = of.review.findIndex(entry=>entry.id===id);
    if (prior!==-1) of.review.splice(prior,1);
    of.review.push({id,item,source,reason,kind,choice,date:civil(row.date || row.dueDate),dueDate,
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
      const configuredCycle = existing?.openFinance?.cycle;
      const cycle = configuredCycle && cycleConfigured(configuredCycle) ? configuredCycle : null;
      const card = {...existing,id,accountId,name:existing?.name || label(account.name || source),
        color:existing?.color || brand?.primary || '#344054',institutionId:existing?.institutionId || brand?.id,
        limit:limit !== null && limit >= 0 ? limit : null,dueDay:cycle?.dueDay ?? day(dueDate) ?? existing?.dueDay ?? null,
        closingDay:cycle?.closingDay ?? day(closingDate) ?? existing?.closingDay ?? null,
        openFinance:{limit,available,dueDate,closingDate,cycle,balance:cents(account.balance),item:connection.id,fingerprint:fingerprint(account,source)}};
      records.cards.set(id,card);
      accounts.set(account.id,{id:accountId,cardId:id,item:connection.id,source,card,billsByMonth:new Map(),closingDates:new Map()});
    }
    for (const bill of snapshot.bills) {
      const account = accounts.get(bill.accountId);
      const total = cents(bill.totalAmount), dueDate = civil(bill.dueDate);
      if (!account?.cardId || !dueDate || bill.totalAmountCurrencyCode !== 'BRL' || total === null) continue;
      const payments = [...new Map((bill.payments||[]).filter(payment => payment.id && payment.currencyCode === 'BRL')
        .map(payment => [payment.id,payment])).values()];
      const reported = payments.filter(payment=>cents(payment.amount)).map(payment=>({
        amount:cents(payment.amount),date:civil(payment.paymentDate),
      }));
      const paid = Math.max(0,reported.reduce((sum,payment)=>sum+payment.amount,0));
      const statement={id:bill.id,payments:reported,cardId:account.cardId,dueDate,month:dueDate.slice(0,7),closingDate:civil(bill.billClosingDate),total,paid,
        paymentDate:reported.filter(payment=>payment.amount>0&&payment.date).map(payment=>payment.date).sort().at(-1) || null};
      returnedBills.set(bill.id,statement);
      if (!onOrAfterStart(dueDate,startDate)) continue;
      bills.set(bill.id,statement);
      paymentEvidence.push(...reported.filter(payment=>payment.date&&payment.amount>0).map(payment=>({...payment,account,bill:statement})));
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
  const byCard = new Map([...accounts.values()].filter(account=>account.card).map(account=>[account.cardId,account]));
  for (const bill of [...returnedBills.values()].sort((a,b)=>b.dueDate.localeCompare(a.dueDate))) {
    const account = byCard.get(bill.cardId);
    if (!account) continue;
    const month = bill.dueDate.slice(0,7);
    if (!account.billsByMonth.has(month)) account.billsByMonth.set(month,bill);
    if (bill.closingDate && !account.closingDates.has(month)) account.closingDates.set(month,bill.closingDate);
    account.card.dueDay ??= day(bill.dueDate);
    account.card.closingDay ??= day(bill.closingDate);
  }
  const cycles = new Map();
  const received = active.flatMap(snapshot => snapshot.transactions).map(inReais);
  const inputs = received.filter(row => {
    const account=accounts.get(row.accountId);
    if (!account || !row.id) return false;
    const transactionId = idOf('txn',account.item,row.id);
    if (remove.has(transactionId)) return false;
    const cycle = cardChargeCycle(row,account,returnedBills,account.closingDates);
    cycles.set(row,cycle);
    if (onOrAfterStart(currentTransactionDate(row,cycle.dueDate),startDate)) return true;
    const old = records.transactions.get(transactionId);
    if (old?.source==='open-finance' && cycle.id) {
      Object.assign(old.openFinance,{billId:cycle.id,dueDate:cycle.dueDate,closingDate:cycle.closingDate,month:cycle.month,cycleBasis:cycle.basis});
    }
    return false;
  });
  const pix = new Map();
  for (const row of inputs) {
    const account = accounts.get(row.accountId), key = transferOperation(row) ? row.paymentData?.referenceNumber?.trim?.() : null;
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
    if (of.reviewChoices[idOf('review',sourceAccount.item,'Revisão',debit.id)] || of.reviewChoices[idOf('review',target.item,'Revisão',credit.id)]) continue;
    const documents = new Set([sourceAccount.ownerDocument,target.ownerDocument,participant(debit,true),participant(credit,false)].filter(Boolean));
    const sameOwner = documents.size <= 1;
    if (debit.type === 'DEBIT' && credit.type === 'CREDIT' && debit.accountId !== credit.accountId &&
        sameOwner && civil(debit.date)===civil(credit.date) && cents(debit.amount) < 0 && cents(debit.amount) === -cents(credit.amount)) {
      linked.set(debit,{...target,counterpartId:idOf('txn',target.item,credit.id)});
      linked.set(credit,null);
    }
  }
  const refunds = /^(ESTORNO|REEMBOLSO)$/;
  const bankDebitsByReference = new Map();
  for (const debit of inputs) {
    const reference=debit.paymentData?.referenceNumber;
    const account=accounts.get(debit.accountId);
    if (account.cardId||!reference||debit.status!=='POSTED'||debit.currencyCode!=='BRL'||debit.type!=='DEBIT'||
      !(cents(debit.amount)<0)||isPayment(debit,false,cents(debit.amount))||linked.has(debit)||refunds.test(debit.operationType||'')) continue;
    const key=JSON.stringify([debit.accountId,reference]);
    bankDebitsByReference.set(key,bankDebitsByReference.has(key)?null:debit);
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
      review(item,source,row.currencyCode && row.currencyCode !== 'BRL'
        ? 'Compra em outra moeda: o banco não informou o valor em reais.' : 'Valor, moeda ou data incompatível.',row);
      continue;
    }
    const original = label(row.descriptionRaw || row.description,240);
    const description = label(row.description || row.descriptionRaw,240) || 'Descrição não informada';
    const merchant = label(row.merchant?.name,100);
    const category = label(row.category,100);
    const {id:billId,dueDate,closingDate,month,basis} = cycles.get(row);
    const meta = row.creditCardMetadata || {};
    const operation = row.operationType || '';
    const payment = isPayment(row,cardId,signed);
    const paymentReversal = cardId && signed>0 && operation==='PAGAMENTO_FATURA';
    const paymentCandidates = payment || (!cardId && signed<0 && transferOperation(row)) ? paymentEvidence.filter(entry=>
      entry.account.item===item && (!cardId || entry.account.cardId===cardId) && entry.amount===-signed && entry.date===date) : [];
    const matchedPayment = paymentCandidates.length===1 ? paymentCandidates[0] : null;
    const ownPayment = matchedPayment && (payment || participant(row,true)===account.ownerDocument && account.ownerDocument);
    const patrimonialCode = /^(?:APLICACAO|RESGATE)(?:_|$)/.test(operation);
    const bankYield = !cardId && signed>0 && operation==='RENDIMENTO_APLIC_FINANCEIRA';
    const reserveMovement = matches(description,/\b(cofrinho|caixinha|reserva)\b/) &&
      matches(description,/\b(aplicacao|resgate|guardar|retirada|aporte|transferencia)\b/);
    const balanceMove = !bankYield && (refunds.test(operation) || matches(description,/\b(aplicacao|resgate|cofrinho|caixinha|estorno|reembolso)\b/));
    const choice = signed<0?'expense':'income';
    const counterpartyDocument=participant(row,signed<0);
    const confirmedThirdParty=Boolean(account.ownerDocument && counterpartyDocument && counterpartyDocument!==account.ownerDocument);
    const ownTransfer = Boolean(account.ownerDocument && account.ownerDocument===counterpartyDocument && transferOperation(row));
    const ambiguous = !cardId && !linked.has(row) && !confirmedThirdParty && !ownTransfer && transferOperation(row);
    const reviewId = idOf('review',item,'Revisão',row.id);
    const unpairedTransfer = ambiguous && of.reviewChoices[reviewId]!==choice;
    const manualChoice = of.reviewChoices[reviewId]===choice;
    const debit = !cardId && signed>0 && refunds.test(operation) && row.status==='POSTED' &&
      bankDebitsByReference.get(JSON.stringify([row.accountId,row.paymentData?.referenceNumber]));
    const bankRefund = Boolean(!manualChoice && debit && signed<=-cents(debit.amount) && date>=civil(debit.date));
    const movement = cardId || manualChoice ? null : (ownPayment || payment ? 'invoice-payment' :
      linked.has(row) ? null : patrimonialCode || (reserveMovement && !confirmedThirdParty) ? 'investment' : ownTransfer ? 'own-transfer' : null);
    const cardCredit = /^(ESTORNO|CASHBACK|REEMBOLSO)$/.test(operation) ||
      matches(description,/\b(estorno|reembolso|cashback)\b/);
    const reason = paymentReversal ? 'Estorno de pagamento de cartão sem vínculo confirmado com fatura.'
      : payment && cardId ? ownPayment ? null : 'Pagamento de cartão sem vínculo confirmado com fatura.'
      : movement || bankYield || manualChoice || bankRefund ? null
      : !cardId && balanceMove ? 'Movimento de patrimônio ou estorno a conciliar.'
      : unpairedTransfer ? 'Transferência sem contraparte confirmada.'
      : cardId && signed < 0 && !cardCredit ? 'Crédito de cartão a conciliar.'
      : cardId && !dueDate ? 'Vencimento da compra ainda não informado.'
      : null;
    if (reason || (payment && cardId) || (linked.has(row) && !linked.get(row) && !manualChoice)) {
      if (old) records.transactions.set(id,{...old,status:'cancelled'});
      if (reason) review(item,source,reason,row,'Revisão',unpairedTransfer&&!payment&&!balanceMove?choice:'',dueDate);
      continue;
    }
    const key = normalize(merchant || description);
    const originalRecord = bankRefund && records.transactions.get(idOf('txn',item,debit.id));
    const suggestion = originalRecord?.categoryId ?? categoryFor(state,key,bankYield?'rendimento':merchant+' '+description,category);
    const categoryOverride = Boolean(old && (old.openFinance?.categoryOverride || old.categoryId !== old.openFinance?.suggestion));
    const changedDescription = Boolean(old && (old.openFinance?.descriptionOverride || old.description !== old.openFinance?.display));
    const destination = manualChoice || movement ? null : linked.get(row);
    records.transactions.set(id,{...old,id,date,amount:Math.abs(signed),accountId:account.id,
      cardId:cardId||'',toAccountId:destination?.id||'',type:destination?'transfer':cardId||bankRefund||signed<0?'expense':'income',
      status:row.status==='POSTED'?'completed':'pending',description:changedDescription?old.description:description,
      categoryId:categoryOverride ? old.categoryId : suggestion,source:'open-finance',
      openFinance:{key,suggestion,display:description,original,category,dueDate,
        categoryOverride,descriptionOverride:changedDescription,counterpartId:destination?.counterpartId,
        billId,closingDate,month,cycleBasis:basis,movement,credit:Boolean(cardId&&signed<0)||bankRefund,
        purchaseDate:civil(meta.purchaseDate || meta.transactionDateTime) || (meta.installmentNumber>1 ? null : date),
        postedDate:civil(meta.billPostDate),paymentBillId:matchedPayment?.bill.id,
        installment:meta.installmentNumber||null,installments:meta.totalInstallments||null,...(row.foreign ? {foreign:row.foreign} : {})}});
  }
  const evidence = received.flatMap(row=>{
    const account=accounts.get(row.accountId), amount=-cents(row.amount), date=civil(row.date);
    if (!account || !row.id || row.status!=='POSTED' || row.currencyCode!=='BRL' || !(amount>0) || !date || !isPayment(row,account.cardId,-amount)) return [];
    const id=idOf('txn',account.item,row.id);
    return remove.has(id) ? [] : [{id,item:account.item,cardId:account.cardId||'',amount,date,reviewId:idOf('review',account.item,'Revisão',row.id)}];
  });
  const itemOf = new Map([...records.cards.values()].map(card=>[card.id,card.openFinance?.item]));
  const linkedPayments = linkBankPayments(of.bills.filter(bill=>refreshed.has(itemOf.get(bill.cardId))&&byCard.has(bill.cardId)),evidence,{itemOf,addMonth});
  of.unlinkedPayments = linkedPayments.unlinked;
  for (const {billId,ids,reviewIds} of linkedPayments.links) {
    for (const id of ids) if (records.transactions.get(id)?.openFinance) records.transactions.get(id).openFinance.paymentBillId = billId;
    of.review = of.review.filter(row=>!reviewIds.includes(row.id));
  }
  for (const [key, map] of Object.entries(records)) state[key] = [...map.values()];
  releaseOrphans(state);
  autoReconcileCards(state,new Set(previous.transactions.map(row=>row.id)));
  return validateState(state);
}
