import {validCivilDate} from './dist/billing.mjs';

export const defaultOpenFinanceStartDate = '2026-12-01';
const saoPaulo = new Intl.DateTimeFormat('en-CA', {
  timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit',
});

export function pluggyCivilDate(value) {
  if (typeof value !== 'string') return null;
  const date = value.slice(0,10);
  if (!validCivilDate(date)) return null;
  // Pluggy encodes date-only statement fields as midnight UTC or as local
  // dates with no suffix. Those are calendar dates, not instants.
  if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ||
      /T00:00:00(?:\.0+)?(?:Z|[+]00:?00)$/i.test(value)) return date;
  const timestamp = new Date(value);
  if (Number.isNaN(timestamp.getTime())) return null;
  const parts = Object.fromEntries(saoPaulo.formatToParts(timestamp).map(({type,value})=>[type,value]));
  return parts.year+'-'+parts.month+'-'+parts.day;
}

export function currentTransactionDate(row, cardDueDate) {
  return cardDueDate || pluggyCivilDate(row.date);
}

export function onOrAfterStart(date, startDate) {
  return !startDate || (Boolean(date) && date >= startDate);
}

export function configuredStartDate(value) {
  const startDate = value?.trim() || defaultOpenFinanceStartDate;
  if (!validCivilDate(startDate)) throw Object.assign(new Error('Data inicial do Open Finance inválida.'),{status:503});
  return startDate;
}
