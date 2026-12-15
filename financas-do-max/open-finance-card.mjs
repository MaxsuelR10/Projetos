import {addMonth, civilDate, cycleConfigured, invoiceDates, purchaseInvoiceMonth, validMonth} from './dist/billing.mjs';
import {pluggyCivilDate as civil} from './open-finance-period.mjs';

// Provider ids win over an inferred cycle, including links to old statements.
export function cardChargeCycle(row, account, bills, closingDates) {
  const card = account.card;
  if (!card) return {};
  const meta = row.creditCardMetadata || {};
  const bill = meta.billId && bills.get(meta.billId);
  if (bill?.cardId === card.id) return {...bill,basis:'statement'};

  const originalDate = civil(meta.purchaseDate || meta.transactionDateTime);
  const postedDate = civil(meta.billPostDate);
  const date = civil(row.date);
  const laterInstallment = Number.isInteger(meta.installmentNumber) && meta.installmentNumber > 1;
  const originalIsOnlyDate = laterInstallment && originalDate && date === originalDate;
  const cycleDate = postedDate || (laterInstallment && !originalIsOnlyDate ? date : originalDate || date);
  const anchor = card.openFinance.dueDate;
  let month = meta.billForecastDate;
  let basis = 'provider-forecast';
  if (!validMonth(month)) {
    basis = 'card-cycle';
    if (cycleDate && cycleConfigured(card)) {
      month = purchaseInvoiceMonth(card,cycleDate,originalIsOnlyDate && !postedDate ? meta.installmentNumber - 1 : 0);
      if (!originalIsOnlyDate || postedDate) {
        // An explicit posting date on closing day belongs to the closing cycle.
        const current = invoiceDates(card,month);
        const previousMonth = addMonth(month,-1);
        const previous = closingDates.get(previousMonth);
        const currentClose = closingDates.get(month);
        if ((previous && cycleDate < previous) || (postedDate && cycleDate === (previous || current.startDate))) month = previousMonth;
        else if (currentClose && cycleDate >= currentClose && !(postedDate && cycleDate === currentClose)) month = addMonth(month,1);
      }
    } else if (row.status === 'PENDING' && !meta.billId && !laterInstallment && anchor && date?.startsWith(anchor.slice(0,7))) {
      month = anchor.slice(0,7);
    } else return {};
  }
  const statement = account.billsByMonth.get(month);
  const dueDate = statement?.dueDate || (anchor?.startsWith(month) ? anchor : card.dueDay ? civilDate(month,card.dueDay) : null);
  const closingDate = statement?.closingDate || closingDates.get(month) || (cycleConfigured(card) ? invoiceDates(card,month).closingDate : null);
  return {dueDate,closingDate,month,basis};
}
