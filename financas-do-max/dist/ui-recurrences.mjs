import {occurrenceDate, planRecurrences, applyRecurrences} from './recurrences.mjs';

const FREQUENCIES = [['day', 'Diária'], ['week', 'Semanal'], ['month', 'Mensal'], ['year', 'Anual']];
const STATUS = {active: 'Ativa', paused: 'Pausada', completed: 'Concluída'};

function moneyCents(value) {
  let input = String(value ?? '').trim().replace(/R\$\s?/g, '').replace(/\s/g, '');
  if (input.includes(',')) input = input.replace(/\./g, '').replace(',', '.');
  if (!/^\d+(?:\.\d{1,2})?$/.test(input)) throw new Error('Informe um valor positivo com até duas casas decimais.');
  const [whole, fraction = ''] = input.split('.');
  const result = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(result) || result <= 0 || result > 100_000_000_000) throw new Error('Informe um valor maior que zero e dentro do limite permitido.');
  return result;
}

export function createRecurrenceUI(ctx) {
  const {e, currency, localDate, dateLabel, field, selectField, options, selected,
    formFooter, button, badge, pageHeader, empty, $} = ctx;
  let filter = 'all';
  const dataId = id => `data-id="${e(id)}"`;
  const fullDate = date => date ? `${dateLabel(date)} ${date.slice(0, 4)}` : '—';
  const rules = state => state.recurrences || [];
  const linkedRule = (state, subscriptionId) => rules(state).find(rule => rule.subscriptionId === subscriptionId);
  const cycleLabel = rule => rule.interval === 1 ? FREQUENCIES.find(([value]) => value === rule.frequency)?.[1] || '' :
    `A cada ${rule.interval} ${{day: 'dias', week: 'semanas', month: 'meses', year: 'anos'}[rule.frequency]}`;
  const isExhausted = rule => rule.occurrencesGenerated >= 10_000 ||
    rule.occurrencesLimit !== null && rule.occurrencesGenerated >= rule.occurrencesLimit ||
    rule.endDate !== null && rule.nextOccurrenceDate > rule.endDate;

  function syncSubscription(state, rule) {
    if (!rule.subscriptionId) return;
    const subscription = state.subscriptions.find(item => item.id === rule.subscriptionId);
    if (!subscription) throw new Error('A assinatura vinculada não foi encontrada.');
    Object.assign(subscription, {
      name: rule.name, amount: rule.amount, accountId: rule.accountId, categoryId: rule.categoryId,
      cardId: rule.cardId, cycle: rule.frequency, nextDate: rule.nextOccurrenceDate,
      active: rule.status === 'active', recurrenceId: rule.id,
    });
  }

  function renderRecurrences() {
    const state = ctx.getState();
    const all = rules(state), active = all.filter(rule => rule.status === 'active');
    const due = active.filter(rule => rule.nextOccurrenceDate <= localDate());
    const upcoming = active.map(rule => rule.nextOccurrenceDate).filter(date => date > localDate()).sort()[0];
    const order = {active: 0, paused: 1, completed: 2};
    const shown = all.filter(rule => filter === 'all' || rule.status === filter)
      .sort((x, y) => order[x.status] - order[y.status] || x.nextOccurrenceDate.localeCompare(y.nextOccurrenceDate));
    const menu = `<details class="more-menu"><summary class="icon-btn" aria-label="Mais ações" title="Mais ações">${ctx.icon('more')}</summary><div>${button('Gerar lançamentos', 'generate-recurrences', 'check', 'menu-item')}${button('Histórico de alterações', 'activity', 'history', 'menu-item')}</div></details>`;
    const row = rule => {
      const card = state.cards.find(item => item.id === rule.cardId), id = dataId(rule.id);
      const when = rule.status === 'active' ? (rule.nextOccurrenceDate <= localDate() ? 'Lançar desde ' : 'Próxima em ') + dateLabel(rule.nextOccurrenceDate) : STATUS[rule.status];
      const note = [e(ctx.cat(rule.categoryId).name), `${rule.occurrencesGenerated}${rule.occurrencesLimit ? ` de ${rule.occurrencesLimit}` : ''} já processada(s)`,
        rule.endDate ? `termina em ${e(fullDate(rule.endDate))}` : '', rule.subscriptionId ? 'assinatura vinculada' : ''].filter(Boolean).join(' · ') +
        (rule.status === 'completed' ? '. Para continuar, crie uma nova recorrência.' : '');
      return ctx.fixedItem({iconHtml: ctx.categoryIcon(ctx.cat(rule.categoryId)), name: rule.name,
        details: `${when} · ${card ? card.name : ctx.acct(rule.accountId).name}`, amount: rule.amount, unit: cycleLabel(rule).toLowerCase(),
        positive: rule.type === 'income', muted: rule.status !== 'active', note,
        actions: button('Editar', 'recurrence', 'edit', 'btn small', id) +
          (rule.status === 'completed' ? '' : button(rule.status === 'active' ? 'Pausar' : 'Retomar', 'toggle-recurrence', rule.status === 'active' ? 'close' : 'check', 'btn small', id)) +
          button('Ver lançamentos', 'recurrence-transactions', 'list', 'btn small', id)});
    };
    const filters = all.some(rule => rule.status !== 'active') ? `<div class="statement-types" role="group" aria-label="Situação">${[['all', 'Todas'], ['active', 'Ativas'], ['paused', 'Pausadas'], ['completed', 'Concluídas']].map(([value, label]) => `<button type="button" class="filter-chip" data-recurrence-filter="${value}" aria-pressed="${value === filter}">${label}</button>`).join('')}</div>` : '';
    return `${pageHeader('Recorrências', '', (all.length ? button('Gerar lançamentos', 'generate-recurrences', 'check', 'btn') + button('Nova recorrência', 'recurrence', 'plus', 'btn') : '') + menu)}
      ${all.length ? ctx.fixedTotals([['Ativas', active.length], ['Pausadas', all.filter(rule => rule.status === 'paused').length], ['Já processadas', all.reduce((sum, rule) => sum + rule.occurrencesGenerated, 0)]]) : ''}
      ${due.length ? `<div class="fixed-due"><span><strong>${due.length === 1 ? '1 conta para lançar' : `${due.length} contas para lançar`}</strong><small>Nada é lançado sem você confirmar.</small></span>${button('Revisar e lançar', 'generate-recurrences', 'check', 'btn primary')}</div>` :
        active.length ? `<p class="fixed-ok">${ctx.icon('check', 18)} Tudo lançado até hoje.${upcoming ? ` A próxima é em ${e(dateLabel(upcoming))}.` : ''}</p>` : ''}
      ${filters}
      ${shown.length ? `<section class="panel fixed-panel" aria-label="Suas recorrências">${shown.map(row).join('')}</section>` :
        empty(all.length ? 'Nada com esta situação' : 'Cadastre o que se repete', all.length ? 'Escolha outra situação acima.' : 'Aluguel, salário, internet: cadastre uma vez e só confirme a cada mês.', all.length ? '' : 'recurrence', 'Nova recorrência')}
      <p class="hint">Contas geradas entram como pendentes e só mudam o saldo quando você registra o pagamento. No cartão, entram direto na fatura.</p>`;
  }

  function recurrenceModal(id = '', subscriptionId = '') {
    const state = ctx.getState();
    const existing = rules(state).find(rule => rule.id === id);
    if (id && !existing) throw new Error('A recorrência não foi encontrada.');
    if (subscriptionId && !existing) {
      const linked = linkedRule(state, subscriptionId);
      if (linked) return recurrenceModal(linked.id);
    }
    const subscription = state.subscriptions.find(item => item.id === (existing?.subscriptionId || subscriptionId));
    if (subscriptionId && !subscription) throw new Error('A assinatura não foi encontrada.');
    if (!state.accounts.length || !state.categories.length) {
      ctx.openModal('Antes de programar', '<p>Cadastre pelo menos uma conta e uma categoria antes de criar recorrências.</p>');
      return;
    }
    const accountId = existing?.accountId || subscription?.accountId || ctx.getAccount() || state.accounts[0].id;
    const categoryId = existing?.categoryId || subscription?.categoryId ||
      (subscription ? state.categories.find(item => item.id === 'digital')?.id : '') || state.categories[0].id;
    const draft = existing || {
      name: subscription?.name || '', type: 'expense', amount: subscription?.amount || 0,
      accountId, categoryId, cardId: subscription?.cardId || '', frequency: subscription?.cycle || 'month',
      interval: 1, startDate: subscription?.nextDate || localDate(), endDate: null, occurrencesLimit: null,
      occurrencesGenerated: 0, status: subscription?.active === false ? 'paused' : 'active',
    };
    const linked = Boolean(existing?.subscriptionId || subscription);
    const frozen = Boolean(existing?.occurrencesGenerated);
    const ended = existing?.status === 'completed';
    const disabled = frozen ? 'disabled' : '';
    const frequencyChoices = FREQUENCIES.filter(([value]) => !linked || ['month', 'year'].includes(value));
    const availableCards = state.cards.filter(card => card.accountId === accountId);
    ctx.openModal(existing ? 'Editar recorrência' : linked ? 'Programar assinatura' : 'Nova recorrência', `<form id="recurrence-form">
      ${!existing&&!linked&&state.profile.salary>0?`<button class="btn" type="button" id="use-profile-salary">Usar salário do perfil · ${currency(state.profile.salary)}</button><p class="hint">Preenche uma receita mensal. Confira a conta e a data de recebimento antes de salvar.</p>`:''}
      ${field('Descrição','name',draft.name,'text','required maxlength="100"')}
      <div class="form-grid">
        ${selectField('Tipo', 'type', (linked ? [['expense', 'Despesa']] : [['expense', 'Despesa'], ['income', 'Receita']]).map(([value, label]) => `<option value="${value}" ${selected(value, draft.type)}>${label}</option>`).join(''), linked ? 'disabled' : '')}
        ${field('Valor', 'amount', draft.amount ? String(draft.amount / 100).replace('.', ',') : '', 'text', 'required inputmode="decimal"')}
        ${selectField('Frequência', 'frequency', frequencyChoices.map(([value, label]) => `<option value="${value}" ${selected(value, draft.frequency)}>${label}</option>`).join(''), disabled)}
        ${field('Primeira data', 'startDate', draft.startDate, 'date', `required ${disabled}`)}
        ${selectField('Conta', 'accountId', options(state.accounts, accountId), 'required')}
        ${selectField('Categoria', 'categoryId', options(state.categories, categoryId), 'required')}
        ${selectField('Cartão (opcional)', 'cardId', '<option value="">Não usar cartão</option>' + options(availableCards, draft.cardId), draft.type === 'income' ? 'disabled' : '')}
      </div>
      <details class="entry-more" id="recurrence-more" ${existing && (draft.interval !== 1 || draft.endDate || draft.occurrencesLimit || draft.status !== 'active') ? 'open' : ''}><summary>Mais opções</summary><div class="form-grid">
        ${field('Repetir a cada', 'interval', draft.interval, 'number', `required min="1" max="120" step="1" ${frozen || linked ? 'disabled' : ''}`)}
        ${field('Data final (opcional)', 'endDate', draft.endDate || '', 'date')}
        ${field('Quantas vezes (opcional)', 'occurrencesLimit', draft.occurrencesLimit ?? '', 'number', `min="${Math.max(1, draft.occurrencesGenerated)}" max="10000" step="1"`)}
        ${selectField('Situação', 'status', (ended ? [['completed', 'Concluída']] : [['active', 'Ativa'], ['paused', 'Pausada']]).map(([value, label]) => `<option value="${value}" ${selected(value, draft.status)}>${label}</option>`).join(''), ended ? 'disabled' : '')}
      </div></details>
      ${linked ? '<p class="hint">Esta regra controla a assinatura vinculada. Nome, valor, conta, frequência e próxima data serão sincronizados, sem criar cobrança em dobro.</p>' : ''}
      ${frozen ? '<p class="hint">O calendário inicial está protegido porque já há ocorrências processadas. Valor, conta e categoria novos valem apenas para ocorrências futuras; os lançamentos existentes não serão reescritos.</p>' : ''}
      ${ended ? '<p class="notice">Esta regra foi concluída e permanecerá encerrada. Para continuar a programação, crie uma nova recorrência.</p>' : ''}
      <p class="hint">Salvar não lança nada. Na data, a tela avisa e você confirma o lançamento.</p>
      ${formFooter('Salvar')}</form>`, {wide: true, onSubmit: form => {
        const currentState = ctx.getState();
        const current = id ? rules(currentState).find(rule => rule.id === id) : null;
        if (id && !current) throw new Error('A recorrência foi removida. Feche e abra novamente.');
        const currentLink = current?.subscriptionId || subscription?.id;
        if (!current && currentLink && linkedRule(currentState, currentLink)) throw new Error('Esta assinatura já possui uma regra. Feche e abra a regra vinculada.');
        const locked = Boolean(current?.occurrencesGenerated);
        const next = {
          ...current, id: current?.id || ctx.uid(), name: String(form.get('name') || '').trim(),
          type: currentLink ? 'expense' : String(form.get('type') || ''), amount: moneyCents(form.get('amount')),
          accountId: String(form.get('accountId') || ''), categoryId: String(form.get('categoryId') || ''),
          cardId: String(form.get('cardId') || ''), frequency: locked ? current.frequency : String(form.get('frequency') || ''),
          interval: locked ? current.interval : currentLink ? 1 : Number(form.get('interval')),
          startDate: locked ? current.startDate : String(form.get('startDate') || ''),
          endDate: String(form.get('endDate') || '') || null,
          occurrencesLimit: String(form.get('occurrencesLimit') || '') ? Number(form.get('occurrencesLimit')) : null,
          occurrencesGenerated: current?.occurrencesGenerated || 0,
          lastGeneratedAt: current?.lastGeneratedAt || null,
          status: current?.status === 'completed' ? 'completed' : String(form.get('status') || ''),
          ...(currentLink ? {subscriptionId: currentLink} : {}),
        };
        if (next.type === 'income') next.cardId = '';
        next.nextOccurrenceDate = occurrenceDate(next, next.occurrencesGenerated);
        if (next.endDate && next.endDate < next.startDate) throw new Error('A data final não pode ser anterior à primeira ocorrência.');
        if (next.occurrencesGenerated && next.endDate && next.endDate < occurrenceDate(next, next.occurrencesGenerated - 1)) throw new Error('A data final não pode apagar ocorrências já processadas.');
        if (next.occurrencesLimit !== null && (!Number.isSafeInteger(next.occurrencesLimit) || next.occurrencesLimit < Math.max(1, next.occurrencesGenerated) || next.occurrencesLimit > 10_000)) throw new Error('O limite deve ser inteiro entre as ocorrências já processadas e 10.000.');
        if (isExhausted(next)) next.status = 'completed';
        ctx.commit(value => {
          value.recurrences ||= [];
          const index = value.recurrences.findIndex(rule => rule.id === next.id);
          if (current) value.recurrences[index] = next; else value.recurrences.push(next);
          syncSubscription(value, next);
        }, 'Recorrência salva.');
        ctx.closeModal();
      }});
    const formNode = $('#recurrence-form');
    formNode?.querySelector('#use-profile-salary')?.addEventListener('click',()=>{
      const set=(name,value)=>{const input=formNode.querySelector(`[name="${name}"]`);if(input)input.value=value;};
      set('name','Salário');set('type','income');set('amount',currency(ctx.getState().profile.salary));set('frequency','month');set('interval','1');
      formNode.querySelector('[name="type"]')?.dispatchEvent(new Event('change'));
    });
    // Um campo inválido dentro de “Mais opções” precisa estar visível para ser corrigido.
    formNode?.addEventListener?.('invalid', event => { const more = event.target.closest('details'); if (more) more.open = true; }, true);
    const refreshCards = () => {
      const type = formNode?.querySelector('[name="type"]')?.value;
      const selectedAccount = formNode?.querySelector('[name="accountId"]')?.value;
      const cardNode = formNode?.querySelector('[name="cardId"]');
      if (!cardNode) return;
      const available = ctx.getState().cards.filter(card => card.accountId === selectedAccount);
      const choice = available.some(card => card.id === cardNode.value) ? cardNode.value : '';
      cardNode.innerHTML = '<option value="">Não usar cartão</option>' + options(available, choice);
      cardNode.disabled = type !== 'expense';
      if (cardNode.disabled) cardNode.value = '';
    };
    formNode?.querySelector('[name="type"]')?.addEventListener('change', refreshCards);
    formNode?.querySelector('[name="accountId"]')?.addEventListener('change', refreshCards);
  }

  function generationModal() {
    const today = localDate();
    ctx.openModal('Lançar recorrências', `<form>
      <p>Até qual data quer lançar? Você vê a lista antes de confirmar.</p>
      ${field('Lançar até', 'through', today, 'date', `required max="${e(today)}"`)}
      <p class="hint">Só entram recorrências ativas, com data até hoje. O que já foi lançado não se repete. O limite é de 1.000 por vez.</p>
      ${formFooter('Ver prévia')}</form>`, {onSubmit: form => showGenerationPreview(String(form.get('through') || ''))});
  }

  function showGenerationPreview(through) {
    const plan = planRecurrences(ctx.getState(), through, {today: localDate()});
    const fingerprint = JSON.stringify(plan.rows);
    const visible = plan.rows.slice(0, 100);
    const canApply = Boolean(plan.rows.length || plan.updates.length);
    ctx.openModal('Confirmar lançamentos', `<form>
      <p>Até <strong>${e(fullDate(through))}</strong>. Nada foi lançado ainda.</p>
      <section class="statement-totals"><div><span>Novos</span><strong>${plan.newCount}</strong></div><div><span>Já lançados</span><strong>${plan.existingCount}</strong></div></section>
      <div class="generation-preview-list">${visible.map(row => `<div class="generation-preview-row">
        <div><strong>${e(row.name)}</strong><small>${e(fullDate(row.date))} · ${e(ctx.acct(row.accountId).name)} · ${row.type === 'income' ? 'Receita' : row.cardId ? 'Crédito' : 'Despesa'}</small></div>
        <div><strong>${currency(row.amount)}</strong>${badge(row.status === 'existing' ? 'Já registrado' : row.cardId ? 'Nova compra' : 'Nova pendência', row.status === 'new' ? 'soft' : '')}</div>
      </div>`).join('') || '<p class="muted">Nenhuma ocorrência pendente de processamento neste período.</p>'}</div>
      ${plan.rows.length > visible.length ? `<p class="hint">Exibindo ${visible.length} de ${plan.rows.length} ocorrências. A confirmação processará todas as ${plan.rows.length}, incluindo as duplicidades ignoradas.</p>` : `<p class="hint">${plan.rows.length} ocorrência(s) na prévia completa.</p>`}
      <p class="hint">Em conta, entram como pendentes até você registrar o pagamento ou recebimento. No cartão, entram direto na fatura.</p>
      ${canApply ? '<label class="check-label"><input type="checkbox" name="confirm" value="yes" required> Conferi a lista e quero lançar.</label>' : ''}
      <div class="recurrence-actions">${button('Mudar a data', 'generate-recurrences', 'calendar', 'btn small', 'type="button"')}</div>
      ${canApply ? formFooter('Lançar') : `<div class="form-footer">${button('Fechar', 'close-modal', '', 'btn', 'type="button"')}</div>`}</form>`, {wide: true, onSubmit: form => {
        if (!canApply || form.get('confirm') !== 'yes') throw new Error('Confirme que você revisou a prévia antes de continuar.');
        let result;
        ctx.commit(value => {
          const fresh = planRecurrences(value, through, {today: localDate()});
          if (JSON.stringify(fresh.rows) !== fingerprint) throw new Error('Os dados mudaram desde a prévia. Use “Mudar a data” para revisar novamente.');
          result = applyRecurrences(value, through, {today: localDate(), idFactory: ctx.uid});
        }, 'Ocorrências revisadas e processadas.');
        ctx.closeModal();
        ctx.toast(`${result.generated} lançamento(s) gerado(s); ${result.existingCount} duplicidade(s) ignorada(s).`);
      }});
  }

  function toggleRecurrence(id) {
    const current = rules(ctx.getState()).find(rule => rule.id === id);
    if (!current) throw new Error('A recorrência não foi encontrada.');
    if (current.status === 'completed' || isExhausted(current)) throw new Error('Esta regra foi concluída. Crie uma nova recorrência para continuar.');
    const nextStatus = current.status === 'active' ? 'paused' : 'active';
    ctx.commit(value => {
      const rule = rules(value).find(item => item.id === id);
      rule.status = nextStatus;
      syncSubscription(value, rule);
    }, nextStatus === 'paused' ? 'Recorrência pausada. Lançamentos existentes foram preservados.' : 'Recorrência retomada. Revise os lançamentos antes de gerar.');
    return true;
  }

  function toggleSubscription(id) {
    const state = ctx.getState();
    const linked = linkedRule(state, id);
    if (linked) return toggleRecurrence(linked.id);
    const subscription = state.subscriptions.find(item => item.id === id);
    if (!subscription) throw new Error('A assinatura não foi encontrada.');
    ctx.commit(value => {
      const item = value.subscriptions.find(subscription => subscription.id === id);
      item.active = !item.active;
    }, subscription.active ? 'Assinatura pausada.' : 'Assinatura ativada.');
    return true;
  }

  function editLinkedSubscription(id) {
    const rule = linkedRule(ctx.getState(), id);
    if (!rule) return false;
    recurrenceModal(rule.id);
    return true;
  }

  function subscriptionButtons(id) {
    const rule = linkedRule(ctx.getState(), id);
    return rule ? '' : button('Programar lançamentos', 'subscription-recurrence', 'repeat', 'btn small', dataId(id));
  }

  function bindControls() {
    for (const chip of ctx.document?.querySelectorAll('[data-recurrence-filter]') || []) chip.addEventListener('click', () => {
      filter = chip.dataset.recurrenceFilter;
      ctx.render();
      $(`[data-recurrence-filter="${filter}"]`)?.focus();
    });
  }

  return {renderRecurrences, recurrenceModal, generationModal, toggleRecurrence, toggleSubscription,
    editLinkedSubscription, subscriptionButtons, bindControls};
}
