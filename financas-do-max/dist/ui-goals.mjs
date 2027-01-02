import {deleteGoal, deleteGoalEntry, deleteGoalItem, goalHint, goalMessage, goalProgress, monthGoals, moveGoal, saveGoal, saveGoalItem, spendingTip} from './goals.mjs';

export function createGoalsUI(ctx) {
  const {getState, commit, e, currency, localDate, openModal, closeModal, field, formFooter, button, pageHeader, icon, categoryIcon, moneyInput, uid, monthName} = ctx;
  const open = new Set(), deps = () => ({newId: uid, today: localDate()});
  const fullDate = date => date.split('-').reverse().join('/');
  const amountText = value => value ? (value / 100).toFixed(2).replace('.', ',') : '';
  const goalOf = id => { const goal = (getState().goals || []).find(row => row.id === id); if (!goal) throw new Error('Meta não encontrada.'); return goal; };
  const bar = (percent, label, over = false) => `<div class="progress large ${over ? 'over' : ''}" role="img" aria-label="${e(label)}"><i style="width:${Math.min(100, percent)}%"></i></div>`;
  const notice = level => level === 100 ? 'Passou do limite' : 'Perto do limite';

  function goalCard(goal) {
    const today = localDate(), progress = goalProgress(goal, today), id = `data-id="${e(goal.id)}"`, hint = goalHint(goal, progress, today);
    const planned = goal.items.length, history = [...goal.entries].map((entry, index) => ({entry, index})).sort((a, b) => b.entry.date.localeCompare(a.entry.date) || b.index - a.index).map(row => row.entry);
    const section = (key, title, body) => `<details class="goal-more" data-goal-open="${e(goal.id)}:${key}" ${open.has(goal.id + ':' + key) ? 'open' : ''}><summary>${title}${icon('down', 18)}</summary>${body}</details>`;
    return `<section class="panel goal-card ${progress.done ? 'is-done' : ''}" aria-label="Meta ${e(goal.name)}">
      <div class="goal-head"><div><h3>${e(goal.name)}</h3>${goal.description ? `<p class="muted">${e(goal.description)}</p>` : ''}</div><strong class="goal-percent">${progress.percent}%</strong></div>
      ${bar(progress.percent, `${progress.percent}% guardado`)}
      <div class="goal-figures"><span><strong>${currency(progress.saved)}</strong> de ${currency(goal.target)}</span><span>${progress.done ? 'Valor completo' : `Falta ${currency(progress.remaining)}`}</span></div>
      ${goal.deadline ? `<p class="goal-plan">Prazo: ${fullDate(goal.deadline)}${progress.monthly ? ` · guarde <strong>${currency(progress.monthly)}</strong> por mês` : ''}</p>` : ''}
      <p class="goal-message ${progress.behind || progress.overdue ? 'is-alert' : ''}">${icon(progress.behind || progress.overdue ? 'due' : progress.done ? 'check' : 'spark', 18)}<span>${e(goalMessage(goal, progress))}${hint ? ` ${e(hint)}` : ''}</span></p>
      <div class="goal-actions">${button('Guardar', 'goal-deposit', 'plus', 'btn primary', id)}${button('Retirar', 'goal-withdraw', 'expense', 'btn', `${id} ${progress.saved ? '' : 'disabled'}`)}</div>
      ${section('items', `Submetas${planned ? ` (${planned})` : ''}`, `<p class="hint">Só planejamento: não somam no total nem na porcentagem.</p>
        ${planned ? `<ul class="goal-list">${goal.items.map(item => `<li><span><strong>${e(item.name)}</strong>${item.description ? `<small>${e(item.description)}</small>` : ''}</span><strong>${currency(item.amount)}</strong><span class="goal-tools"><button class="icon-btn" data-action="goal-item" ${id} data-item="${e(item.id)}" aria-label="Editar submeta ${e(item.name)}" title="Editar">${icon('edit', 18)}</button><button class="icon-btn" data-action="goal-item-delete" ${id} data-item="${e(item.id)}" aria-label="Excluir submeta ${e(item.name)}" title="Excluir">${icon('trash', 18)}</button></span></li>`).join('')}</ul>` : ''}
        ${button('Nova submeta', 'goal-item', 'plus', 'btn small', id)}`)}
      ${section('history', `Histórico${history.length ? ` (${history.length})` : ''}`, history.length ? `<ul class="goal-list">${history.map(entry => `<li><span><strong>${entry.type === 'deposit' ? 'Guardado' : 'Retirado'}</strong><small>${fullDate(entry.date)}${entry.note ? ` · ${e(entry.note)}` : ''}</small></span><strong class="${entry.type === 'deposit' ? 'positive' : 'negative'}">${entry.type === 'deposit' ? '+' : '−'} ${currency(entry.amount)}</strong><span class="goal-tools"><button class="icon-btn" data-action="goal-entry-delete" ${id} data-item="${e(entry.id)}" aria-label="Apagar registro de ${fullDate(entry.date)}" title="Apagar registro">${icon('trash', 18)}</button></span></li>`).join('')}</ul>` : '<p class="muted">Nenhum valor guardado ainda.</p>')}
      <div class="goal-edit">${button('Editar', 'goal', 'edit', 'btn small', id)}${button('Excluir', 'goal-delete', 'trash', 'btn small', id)}</div>
    </section>`;
  }
  function spendingCard(data) {
    const {spending: s, month} = data, name = monthName(month);
    if (!s.limit) return `<section class="panel goal-card"><div class="goal-head"><div><h3>Gasto máximo no mês</h3><p class="muted">Você gastou ${currency(s.spent)} em ${e(name)}. Defina um limite para acompanhar.</p></div></div><div class="goal-actions">${button('Definir limite', 'goal-limit', 'target', 'btn primary')}</div></section>`;
    return `<section class="panel goal-card" aria-label="Gasto máximo no mês"><div class="goal-head"><div><h3>Gasto máximo no mês</h3><p class="muted">${e(name)}</p></div><strong class="goal-percent ${s.level === 100 ? 'negative' : ''}">${s.percent}%</strong></div>
      ${bar(s.percent, `${s.percent}% do limite usado`, s.level === 100)}
      <div class="goal-figures"><span><strong>${currency(s.spent)}</strong> de ${currency(s.limit)}</span><span>${s.remaining >= 0 ? `Resta ${currency(s.remaining)}` : `Passou ${currency(-s.remaining)}`}</span></div>
      <p class="goal-message ${s.level ? 'is-alert' : ''}">${icon(s.level ? 'due' : 'spark', 18)}<span>${s.remaining > 0 ? `${s.level ? 'Atenção: você já usou 80% do limite. ' : ''}Você pode gastar ${currency(s.perDay)} por dia até o fim do mês (${s.daysLeft} ${s.daysLeft === 1 ? 'dia' : 'dias'}).` : 'Você chegou ao limite do mês. Segure os gastos que puderem esperar.'}</span></p>
      <div class="goal-edit">${button('Mudar limite', 'goal-limit', 'edit', 'btn small')}</div></section>`;
  }
  function economyCard({economy: x}) {
    if (!x.target && !x.need) return '';
    const percent = x.target ? Math.max(0, Math.floor(x.left * 100 / x.target)) : 0;
    return `<section class="panel goal-card" aria-label="Economizar no mês"><div class="goal-head"><div><h3>Economizar no mês</h3><p class="muted">Entradas menos gastos, até hoje</p></div>${x.target ? `<strong class="goal-percent">${percent}%</strong>` : ''}</div>
      ${x.target ? bar(percent, `${percent}% da economia do mês`) : ''}
      <div class="goal-figures"><span><strong class="${x.left < 0 ? 'negative' : ''}">${currency(x.left)}</strong>${x.target ? ` de ${currency(x.target)}` : ' sobrando'}</span></div>
      ${x.need ? `<p class="goal-message ${x.target && x.need > x.target ? 'is-alert' : ''}">${icon(x.target && x.need > x.target ? 'due' : 'spark', 18)}<span>Suas metas com prazo pedem ${currency(x.need)} por mês${x.target && x.need > x.target ? `, ${currency(x.need - x.target)} a mais do que você planeja economizar. Aumente os prazos ou a economia` : ''}.</span></p>` : ''}
      <div class="goal-edit">${button('Mudar valor', 'goal-economy', 'edit', 'btn small')}</div></section>`;
  }
  function categoriesCard(data) {
    const rows = data.categories.slice(0, 5), tip = spendingTip(getState(), data);
    return `<section class="panel goal-card" aria-label="Categorias que mais gastam"><div class="goal-head"><div><h3>Categorias que mais gastam</h3><p class="muted">${e(monthName(data.month))}</p></div></div>
      ${rows.length ? `<ul class="goal-list goal-categories">${rows.map(row => `<li><span class="category-icon">${categoryIcon(row)}</span><span><strong>${e(row.name)}</strong><small>${row.share}% dos gastos${row.budget ? ` · ${row.used}% do limite de ${currency(row.budget)}` : ''}${row.level ? ` · <span class="negative">${notice(row.level)}</span>` : ''}</small></span><strong>${currency(row.total)}</strong></li>`).join('')}</ul>` : '<p class="muted">Nenhum gasto neste mês.</p>'}
      ${tip ? `<p class="goal-message">${icon('spark', 18)}<span>${e(tip)}</span></p>` : ''}
      <div class="goal-edit">${button('Limites por categoria', 'categories', 'target', 'btn small')}</div></section>`;
  }
  function renderGoals() {
    const state = getState(), goals = state.goals || [], data = monthGoals(state, localDate());
    return `${pageHeader('Metas', '', button('Nova meta', 'goal', 'plus', 'btn primary'))}
      <h2 class="fixed-title">Guardar dinheiro</h2>
      ${goals.length ? `<div class="goal-grid">${goals.map(goalCard).join('')}</div><p class="hint">Você registra à mão o que guardou. Isso não cria gasto, não muda o saldo e não soma com o que vem do banco.</p>` : `<section class="panel empty">${icon('piggy', 32)}<h3>Para que você quer guardar?</h3><p>Crie uma meta, como “Casa” ou “Peças do computador”, e acompanhe quanto falta.</p>${button('Criar primeira meta', 'goal', 'plus', 'btn primary')}</section>`}
      <h2 class="fixed-title">Este mês</h2><div class="goal-grid">${spendingCard(data)}${economyCard(data)}${categoriesCard(data)}</div>`;
  }
  /** Resumo do Início. */
  function summary(month) {
    const state = getState(), goals = state.goals || [], {spending} = monthGoals(state, localDate()), today = localDate();
    const row = (name, percent, detail, over) => `<a class="goal-line" href="#/goals"><span class="goal-line-top"><strong>${e(name)}</strong><span>${percent}%</span></span>${bar(percent, `${name}: ${percent}%`, over)}<small>${detail}</small></a>`;
    const active = goals.map(goal => ({goal, progress: goalProgress(goal, today)})).sort((a, b) => Number(a.progress.done) - Number(b.progress.done) || b.progress.percent - a.progress.percent);
    const lines = [spending.limit && month === today.slice(0, 7) ? row('Gasto máximo no mês', spending.percent, spending.remaining >= 0 ? `Resta ${currency(spending.remaining)} · ${currency(spending.perDay)} por dia` : `Passou ${currency(-spending.remaining)}`, spending.level === 100) : '',
      ...active.slice(0, 3).map(({goal, progress}) => row(goal.name, progress.percent, progress.done ? 'Meta alcançada!' : `${currency(progress.saved)} de ${currency(goal.target)}`))].filter(Boolean);
    return `<section class="panel home-goals" aria-label="Metas"><div class="card-heading"><h3>Metas</h3><a href="#/goals" class="text-link">Ver metas ${icon('arrow', 16)}</a></div>${lines.join('') || `<p class="muted">Guarde para algo importante e acompanhe aqui.</p>${button('Criar meta', 'goal', 'plus', 'btn small')}`}${active.length > 3 ? `<p class="hint">Mais ${active.length - 3} em Metas.</p>` : ''}</section>`;
  }

  function goalModal(id) {
    const goal = id ? goalOf(id) : null;
    openModal(goal ? 'Editar meta' : 'Nova meta', `<form class="entry-form">${field('Nome', 'name', goal?.name || '', 'text', 'required maxlength="80" placeholder="Ex.: Casa"')}
      ${field('Descrição (opcional)', 'description', goal?.description || '', 'text', 'maxlength="240"')}
      ${field('Valor total', 'target', amountText(goal?.target), 'text', 'required placeholder="R$ 0,00"')}
      ${goal ? '' : field('Quanto já guardei', 'saved', '', 'text', 'placeholder="R$ 0,00"')}
      ${field('Prazo (opcional)', 'deadline', goal?.deadline || '', 'date')}
      ${goal ? '<p class="hint">Para mudar o valor guardado, use “Guardar” ou “Retirar”.</p>' : ''}${formFooter(goal ? 'Salvar' : 'Criar meta')}</form>`, {onSubmit: form => {
      commit(state => saveGoal(state, {id, name: form.get('name'), description: form.get('description'), target: moneyInput(form.get('target') || '0'), deadline: form.get('deadline'), saved: moneyInput(form.get('saved') || '0')}, deps()), goal ? 'Meta atualizada.' : 'Meta criada.');
      closeModal(); if (!goal) ctx.go('goals');
    }});
  }
  function moveModal(id, type) {
    const goal = goalOf(id), deposit = type === 'deposit', before = goalProgress(goal, localDate());
    openModal(deposit ? 'Guardar' : 'Retirar', `<p><strong>${e(goal.name)}</strong> · ${currency(before.saved)} guardados</p><form class="entry-form">${field('Valor', 'amount', '', 'text', 'required placeholder="R$ 0,00"')}
      ${field('Data', 'date', localDate(), 'date', `required max="${localDate()}"`)}${field('Observação (opcional)', 'note', '', 'text', 'maxlength="120"')}
      <p class="hint">É só um registro: não cria gasto e não muda o saldo das contas.</p>${formFooter(deposit ? 'Guardar' : 'Retirar')}</form>`, {onSubmit: form => {
      const input = {type, amount: moneyInput(form.get('amount')), date: form.get('date'), note: form.get('note')};
      const after = goalProgress(moveGoal({goals: [structuredClone(goal)]}, id, input, deps()), localDate());
      const cheer = after.milestone > before.milestone ? ' ' + goalMessage(goal, {...after, behind: 0, overdue: false}) : '';
      commit(state => moveGoal(state, id, input, deps()), (deposit ? 'Valor guardado na meta.' : 'Retirada registrada.') + cheer);
      closeModal();
    }});
  }
  function itemModal(id, itemId) {
    const goal = goalOf(id), item = goal.items.find(row => row.id === itemId);
    openModal(item ? 'Editar submeta' : 'Nova submeta', `<p class="muted">${e(goal.name)}</p><form class="entry-form">${field('Nome', 'name', item?.name || '', 'text', 'required maxlength="80" placeholder="Ex.: Processador"')}${field('Descrição (opcional)', 'description', item?.description || '', 'text', 'maxlength="240"')}${field('Valor', 'amount', amountText(item?.amount), 'text', 'required placeholder="R$ 0,00"')}<p class="hint">Só planejamento: não soma no total da meta.</p>${formFooter()}</form>`, {onSubmit: form => {
      open.add(id + ':items');
      commit(state => saveGoalItem(state, id, {itemId, name: form.get('name'), description: form.get('description'), amount: moneyInput(form.get('amount'))}, deps()), 'Submeta salva.'); closeModal();
    }});
  }
  function confirmModal(title, body, label, update, message) {
    openModal(title, `<p>${body}</p><p>Não dá para desfazer.</p><form>${formFooter(label)}</form>`, {onSubmit: () => { commit(update, message); closeModal(); }});
  }
  function profileModal(key) {
    const limit = key === 'monthlyBudget', value = getState().profile[key];
    openModal(limit ? 'Gasto máximo no mês' : 'Economizar no mês', `<form class="entry-form">${field(limit ? 'Quanto quero gastar no máximo' : 'Quanto quero economizar', key, amountText(value), 'text', 'placeholder="R$ 0,00"')}<p class="hint">${limit ? 'Você recebe avisos em 80% e em 100%. ' : ''}Deixe zero para desligar. É o mesmo valor de Configurações, em Perfil e metas.</p>${formFooter()}</form>`, {onSubmit: form => {
      const amount = moneyInput(form.get(key) || '0'); if (amount < 0) throw new Error('O valor não pode ser negativo.');
      commit(state => { state.profile[key] = amount; }, limit ? 'Limite salvo.' : 'Economia do mês salva.'); closeModal();
    }});
  }
  const actions = {
    goal: ({id}) => goalModal(id), 'goal-deposit': ({id}) => moveModal(id, 'deposit'), 'goal-withdraw': ({id}) => moveModal(id, 'withdraw'),
    'goal-item': ({id, item}) => itemModal(id, item), 'goal-limit': () => profileModal('monthlyBudget'), 'goal-economy': () => profileModal('monthlyGoal'),
    'goal-delete': ({id}) => { const goal = goalOf(id); confirmModal('Excluir meta?', `<strong>${e(goal.name)}</strong> sai com as submetas e o histórico dela. Seu saldo e seus lançamentos não mudam.`, 'Excluir meta', state => deleteGoal(state, id), 'Meta excluída.'); },
    'goal-item-delete': ({id, item}) => { const row = goalOf(id).items.find(x => x.id === item); confirmModal('Excluir submeta?', `<strong>${e(row?.name)}</strong> sai do planejamento.`, 'Excluir submeta', state => deleteGoalItem(state, id, item), 'Submeta excluída.'); },
    'goal-entry-delete': ({id, item}) => { const row = goalOf(id).entries.find(x => x.id === item); confirmModal('Apagar registro?', `${row?.type === 'deposit' ? 'Guardado' : 'Retirado'}: <strong>${currency(row?.amount)}</strong> em ${fullDate(row.date)}. O total guardado será refeito.`, 'Apagar registro', state => deleteGoalEntry(state, id, item), 'Registro apagado.'); },
  };
  return {renderGoals, summary, actions: dataset => Object.fromEntries(Object.entries(actions).map(([name, run]) => [name, () => run(dataset)])),
    bind() { document.querySelectorAll('[data-goal-open]').forEach(node => node.addEventListener('toggle', () => node.open ? open.add(node.dataset.goalOpen) : open.delete(node.dataset.goalOpen))); }};
}
