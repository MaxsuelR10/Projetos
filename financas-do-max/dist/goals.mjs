import {currency} from './domain.mjs';
import {validCivilDate} from './billing.mjs';
import {summaryFor, uncategorizedOption} from './summary.mjs';

export const MILESTONES = [25, 50, 75, 100];
const DAY = 86400000;
const time = date => Date.parse(date + 'T12:00:00Z');
const days = (from, to) => Math.round((time(to) - time(from)) / DAY);
const text = (value, max, required = true) => typeof value === 'string' && value.length <= max && (!required || value.trim().length > 0);
const money = value => Number.isSafeInteger(value) && value > 0;
const signed = entry => entry.type === 'deposit' ? entry.amount : -entry.amount;

/** Metas de guardar dinheiro são um registro à parte: nunca entram em lançamentos, saldo ou relatórios. */
export function validateGoals(state) {
  if (state.goals === undefined) return state;
  const ids = new Set(), unique = id => text(id, 100) && !ids.has(id) && Boolean(ids.add(id));
  if (!Array.isArray(state.goals) || state.goals.length > 100) throw new Error('Lista de metas inválida.');
  for (const goal of state.goals) {
    if (!goal || !unique(goal.id) || !text(goal.name, 80) || !text(goal.description, 240, false) || !money(goal.target) ||
        !validCivilDate(goal.createdAt) || goal.deadline !== null && !validCivilDate(goal.deadline) ||
        !Array.isArray(goal.entries) || goal.entries.length > 5000 || !Array.isArray(goal.items) || goal.items.length > 200) throw new Error('Meta inválida.');
    for (const entry of goal.entries)
      if (!entry || !unique(entry.id) || !['deposit', 'withdraw'].includes(entry.type) || !money(entry.amount) || !validCivilDate(entry.date) ||
          !text(entry.note, 120, false) || entry.initial !== undefined && entry.initial !== true) throw new Error('Registro da meta inválido.');
    for (const item of goal.items)
      if (!item || !unique(item.id) || !text(item.name, 80) || !text(item.description, 240, false) || !money(item.amount)) throw new Error('Submeta inválida.');
    if (savedIn(goal) < 0) throw new Error('O valor guardado na meta não pode ficar negativo.');
  }
  return state;
}

export const savedIn = goal => goal.entries.reduce((sum, entry) => sum + signed(entry), 0);
const find = (state, id) => {
  const goal = (state.goals || []).find(row => row.id === id);
  if (!goal) throw new Error('Meta não encontrada.');
  return goal;
};

export function saveGoal(state, {id, name, description = '', target, deadline = null, saved = 0}, {newId, today}) {
  name = name.trim(); description = description.trim(); deadline = deadline || null;
  if (!name) throw new Error('Dê um nome para a meta.');
  if (!money(target)) throw new Error('Informe um valor total maior que zero.');
  if (deadline && !validCivilDate(deadline)) throw new Error('Informe um prazo válido.');
  state.goals ??= [];
  if (id) return Object.assign(find(state, id), {name, description, target, deadline});
  if (deadline && deadline <= today) throw new Error('O prazo precisa ser depois de hoje.');
  if (!Number.isSafeInteger(saved) || saved < 0) throw new Error('O valor já guardado não pode ser negativo.');
  const goal = {id: newId(), name, description, target, deadline, createdAt: today, items: [],
    entries: saved ? [{id: newId(), type: 'deposit', amount: saved, date: today, note: 'Valor inicial', initial: true}] : []};
  state.goals.push(goal);
  return goal;
}
export function deleteGoal(state, id) { find(state, id); state.goals = state.goals.filter(row => row.id !== id); }

export function moveGoal(state, id, {type, amount, date, note = ''}, {newId, today}) {
  const goal = find(state, id);
  if (!money(amount)) throw new Error('Informe um valor maior que zero.');
  if (!validCivilDate(date) || date > today) throw new Error('Informe uma data de hoje ou anterior.');
  if (type === 'withdraw' && amount > savedIn(goal)) throw new Error(`Você tem ${currency(savedIn(goal))} guardados nesta meta.`);
  goal.entries.push({id: newId(), type, amount, date, note: note.trim()});
  return goal;
}
export function deleteGoalEntry(state, id, entryId) {
  const goal = find(state, id), entries = goal.entries.filter(entry => entry.id !== entryId);
  if (entries.length === goal.entries.length) throw new Error('Registro não encontrado.');
  if (savedIn({entries}) < 0) throw new Error('Sem este registro, o valor guardado ficaria negativo. Apague antes a retirada.');
  goal.entries = entries;
}

export function saveGoalItem(state, id, {itemId, name, description = '', amount}, {newId}) {
  const goal = find(state, id);
  name = name.trim(); description = description.trim();
  if (!name) throw new Error('Dê um nome para a submeta.');
  if (!money(amount)) throw new Error('Informe um valor maior que zero.');
  if (!itemId) { goal.items.push({id: newId(), name, description, amount}); return; }
  const item = goal.items.find(row => row.id === itemId);
  if (!item) throw new Error('Submeta não encontrada.');
  Object.assign(item, {name, description, amount});
}
export function deleteGoalItem(state, id, itemId) { const goal = find(state, id); goal.items = goal.items.filter(row => row.id !== itemId); }

const ordered = goal => goal.entries.map((entry, index) => ({entry, index})).sort((a, b) => a.entry.date.localeCompare(b.entry.date) || a.index - b.index).map(row => row.entry);
export const percentValue = (value, total) => total > 0 ? Math.max(0, Math.floor(value * 100 / total)) : 0;

export function goalProgress(goal, today) {
  const saved = savedIn(goal), percent = percentValue(saved, goal.target), remaining = Math.max(0, goal.target - saved), done = remaining === 0;
  const daysLeft = goal.deadline ? days(today, goal.deadline) : null, overdue = !done && daysLeft !== null && daysLeft < 0;
  const monthly = !done && daysLeft !== null && daysLeft >= 0 ? Math.ceil(remaining / Math.max(1, Math.round(daysLeft / 30.4375))) : null;
  // Ritmo: caminho reto entre o que havia no início e o valor total no prazo, com folga de 10% e de 15 dias.
  let behind = 0;
  if (!done && goal.deadline && !overdue) {
    const total = days(goal.createdAt, goal.deadline), elapsed = days(goal.createdAt, today);
    const start = goal.entries.filter(entry => entry.initial).reduce((sum, entry) => sum + entry.amount, 0);
    const expected = Math.round(start + (goal.target - start) * Math.min(1, elapsed / Math.max(1, total)));
    if (elapsed >= 15 && saved < expected * .9) behind = expected - saved;
  }
  const milestone = [...MILESTONES].reverse().find(mark => percent >= mark) || 0;
  let reachedAt = null, sum = 0;
  if (milestone) for (const entry of ordered(goal)) {
    const before = percentValue(sum, goal.target); sum += signed(entry);
    if (before < milestone && percentValue(sum, goal.target) >= milestone) reachedAt = entry.initial ? null : entry.date;
  }
  return {saved, percent, remaining, done, daysLeft, overdue, monthly, behind, milestone, reachedAt};
}

const cheers = {25: 'Você já passou de 25%. Ótimo começo!', 50: 'Metade do caminho! Continue assim.', 75: 'Passou de 75%. Falta pouco!', 100: 'Meta alcançada! Parabéns.'};
export function goalMessage(goal, progress) {
  if (progress.done) return cheers[100];
  if (progress.overdue) return `O prazo passou e faltam ${currency(progress.remaining)}. Escolha um novo prazo para continuar.`;
  if (progress.behind) return `Você está ${currency(progress.behind)} atrás do ritmo. Guardando ${currency(progress.monthly)} por mês, ainda chega no prazo.`;
  if (progress.milestone) return cheers[progress.milestone];
  return progress.saved ? 'Você já começou. O próximo passo é chegar a 25%.' : 'Guarde o primeiro valor, mesmo que pequeno.';
}
/** Uma sugestão prática, sempre calculada com os números da própria meta. */
export function goalHint(goal, progress, today) {
  if (progress.done || progress.overdue || progress.monthly) return '';
  const since = new Date(time(today) - 90 * DAY).toISOString().slice(0, 10);
  const recent = goal.entries.filter(entry => !entry.initial && entry.date > since).reduce((sum, entry) => sum + signed(entry), 0);
  const span = Math.max(1, Math.min(3, Math.ceil((days(goal.createdAt, today) + 1) / 30)));
  const pace = Math.floor(recent / span);
  if (pace > 0) { const months = Math.ceil(progress.remaining / pace); return `No seu ritmo, ${currency(pace)} por mês, faltam cerca de ${months} ${months === 1 ? 'mês' : 'meses'}.`; }
  return `Guardando ${currency(Math.ceil(progress.remaining / 12))} por mês, você chega em um ano.`;
}

/** Usa os mesmos números de “Saídas” do Início e os limites que já existem no perfil e nas categorias. */
export function monthGoals(state, today) {
  const month = today.slice(0, 7), report = summaryFor(state, month, {today});
  const level = (spent, limit) => !(limit > 0) ? 0 : spent >= limit ? 100 : spent * 100 >= limit * 80 ? 80 : 0;
  const lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate(), daysLeft = lastDay - Number(today.slice(8)) + 1;
  const limit = state.profile.monthlyBudget || 0, spent = Math.max(0, report.spending), remaining = limit - spent;
  const spending = {limit, spent, percent: percentValue(spent, limit), remaining, daysLeft, perDay: remaining > 0 ? Math.floor(remaining / daysLeft) : 0, level: level(spent, limit)};
  const categories = report.categories.map(row => ({...row, share: spent > 0 ? Math.round(row.total * 100 / spent) : 0, used: percentValue(row.total, row.budget || 0), level: level(row.total, row.budget)}));
  const need = (state.goals || []).reduce((sum, goal) => sum + (goalProgress(goal, today).monthly || 0), 0);
  const economy = {target: state.profile.monthlyGoal || 0, left: report.income - spent, income: report.income, need};
  return {month, spending, categories, economy};
}
export function spendingTip(state, {categories}) {
  const loose = uncategorizedOption(state).id, named = categories.filter(row => row.id !== loose);
  const over = named.filter(row => row.level === 100).sort((a, b) => (b.total - b.budget) - (a.total - a.budget))[0];
  if (over && over.total > over.budget) return `${over.name} passou ${currency(over.total - over.budget)} do limite. Voltar ao limite no próximo mês libera esse valor para as suas metas.`;
  // Moradia costuma ser fixa: a sugestão olha primeiro para o que dá para reduzir.
  const top = named.find(row => row.id !== 'home') || named[0];
  return top ? `Gastar 10% menos em ${top.name} liberaria ${currency(Math.round(top.total / 10))} para as suas metas.` : '';
}

/** Chaves estáveis: cada marco avisa uma vez, e o alerta de ritmo, uma vez por mês. */
export function goalEvents(state, today) {
  const events = [];
  for (const goal of state.goals || []) {
    const progress = goalProgress(goal, today), url = '/#/goals';
    if (progress.milestone && progress.reachedAt && days(progress.reachedAt, today) <= 7)
      events.push({kind: 'goal', key: `goal:${goal.id}:${progress.milestone}`, url, title: progress.done ? 'Meta alcançada!' : `${progress.milestone}% da meta`,
        message: `${goal.name}: ${goalMessage({...goal}, {...progress, behind: 0})}`, push: progress.done ? 'Você alcançou uma meta. Parabéns!' : `Você passou de ${progress.milestone}% de uma meta. Continue assim!`});
    if (progress.behind || progress.overdue)
      events.push({kind: 'goal', key: `goal-pace:${goal.id}:${today.slice(0, 7)}`, url, title: progress.overdue ? 'Prazo da meta passou' : 'Meta fora do ritmo',
        message: `${goal.name}: ${goalMessage(goal, progress)}`, push: 'Uma meta saiu do ritmo. Veja quanto guardar para voltar ao caminho.'});
  }
  return events;
}
