export function createOpenFinanceUI({request, getState, render, escape, money, synchronize, confirmReview}) {
  let status, checking, busy = false, connections = [], message = '';
  const date = value => value ? new Date(value).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'}) : '—';
  const statuses = {
    UPDATED:'Atualizada', LOGIN_ERROR:'Falha na conexão', OUTDATED:'Aguardando atualização',
    UPDATING:'Atualizando', USER_AUTHORIZATION_EXPIRED:'Consentimento expirado', ITEM_UNAVAILABLE:'Conexão indisponível',
    SUCCESS:'Atualizada', CHECK_FAILED:'Falha na consulta',
  };
  async function call(path, method = 'GET') {
    const response = await request('/api/open-finance/'+path,{
      method, ...(method==='POST' ? {headers:{'Content-Type':'application/json'},body:'{}'} : {}),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Não foi possível consultar o Open Finance.');
    return result;
  }
  function load() {
    if (status || checking) return;
    checking = call('status').then(result=>{status=result;render();},()=>{}).finally(()=>{checking=null;});
  }
  function panel() {
    if (!status?.available) {queueMicrotask(load);return '';}
    const {sources = [],review = [],lastScheduledAt} = getState().openFinance || {};
    const current = review.filter(row=>!status.startDate||!(row.dueDate||row.date)||(row.dueDate||row.date)>=status.startDate);
    const ambiguous = current.filter(row=>row.kind==='Revisão');
    const separated = current.filter(row=>row.kind!=='Revisão');
    const sourceRows = connections.length ? connections : sources;
    return `<p>Sincronizar traz o que os bancos já enviaram ao MeuPluggy, atualizado uma vez por dia.</p>
      ${status.startDate?`<p>Dados a partir de ${escape(status.startDate.split('-').reverse().join('/'))}.</p>`:''}
      ${lastScheduledAt?`<p>Última sincronização: ${escape(date(lastScheduledAt))}.</p>`:''}
      ${status.needs_retry?'<p class="hint">A última tentativa falhou. Você pode tentar mais tarde.</p>':''}
      ${sourceRows.map(source=>`<div class="summary-account-row">
        <span><strong>${escape(source.name)}</strong><br>${escape(statuses[source.detail || source.status] || source.status || '—')}
        ${source.connector||source.httpStatus||source.consentExpiresAt||Number.isInteger(source.accounts)||source.cardData?.length||source.unavailable?.length?'<details><summary>Detalhes</summary>':'<details hidden>'}
        ${source.connector&&source.connector!==source.name?`<br>Conector: ${escape(source.connector)}`:''}
        ${source.httpStatus?`<br>Resposta da Pluggy: HTTP ${escape(source.httpStatus)}`:''}
        ${source.consentExpiresAt?`<br>Consentimento até ${escape(String(source.consentExpiresAt).slice(0,10).split('-').reverse().join('/'))}`:''}
        ${Number.isInteger(source.accounts)?`<br>Saldos: ${source.balances}/${source.accounts} contas
        · Transações: ${source.transactions} · Cartões: ${source.cards} · Faturas: ${source.bills}
        · Investimentos: ${source.investments}<br>Reserva identificada: ${source.hasNamedReserve||source.hasReportedReserve?'sim':'nenhuma retornada'}`:''}
        ${(source.cardData||[]).map(card=>`<br>Cartão na Pluggy: ${card.records} lançamentos, ${card.withoutBill} sem vínculo com fatura, ${card.withForecast} com previsão no período.<br>Fechamento informado: ${escape(card.closing||'—')} · Vencimento informado: ${escape(card.due||'—')} · Saldo do cartão informado: ${card.currentBalance==null?'—':money(Math.round(card.currentBalance*100))}${card.statements.map(bill=>`<br>Fatura da Pluggy · ${escape(bill.due)} · ${money(Math.round(bill.total*100))} · ${bill.payments} pagamentos informados`).join('')}`).join('')}
        ${source.unavailable?.length?`<br>Sem acesso a ${escape(source.unavailable.join(', '))}`:''}</details></span>
        <span>Última importação<br>${escape(date(source.importedAt))}</span>
      </div>`).join('')}
      ${status.configured ? '' : '<p class="hint">Aguardando cadastro dos itens do MeuPluggy.</p>'}
      ${status.enabled ? '' : '<p class="hint">A primeira importação aguarda ativação.</p>'}
      <div class="settings-buttons">
        <button type="button" class="btn" data-open-finance="check" ${busy||!status.configured?'disabled':''}>Verificar conexões</button>
        <button type="button" class="btn primary" data-open-finance="sync" ${busy||status.running||!status.enabled?'disabled':''}>Sincronizar dados</button>
      </div>
      <p role="status">${escape(busy||status.running?'Sincronização em andamento…':message)}</p>
      ${[[ambiguous,'registros para conferência'],[separated,'movimentações separadas do consumo']].map(([rows,title])=>!rows.length?'':`<details><summary>${rows.length} ${title}</summary>
        ${rows.slice(0,100).map(row=>`<div class="summary-account-row"><span>
          <strong>${escape(row.description || row.source)}</strong><br>${escape(row.source)} · ${escape(row.reason)}</span>
          <span>${row.amount==null?'':row.currency==='BRL'?money(Math.abs(row.amount)):escape(`${row.currency} ${(Math.abs(row.amount)/100).toFixed(2).replace('.',',')}`)}
          ${row.choice?`<button type="button" class="btn small" data-open-finance="review" data-review-id="${escape(row.id)}" ${busy?'disabled':''}>Confirmar como ${row.choice==='income'?'receita':'despesa'}</button>`:''}</span></div>`).join('')}
        ${rows.length>100?'<p class="hint">Mostrando os primeiros 100 registros. O backup JSON inclui a lista completa.</p>':''}
      </details>`).join('')}`;
  }
  document.addEventListener('click',async event=>{
    const target=event.target.closest('[data-open-finance]');
    const action=target?.dataset.openFinance;
    if (!action||busy) return;
    busy=true;
    message='';
    render();
    try {
      if(action==='check') {
        connections=(await call('check','POST')).connections;
        message=connections.some(connection=>connection.status==='CHECK_FAILED')
          ?'Consulta concluída com falhas em uma ou mais conexões.':'Consulta às conexões concluída.';
      } else if(action==='review') {
        const row=getState().openFinance?.review.find(item=>item.id===target.dataset.reviewId);
        if(!row?.choice) return;
        await confirmReview(row);
        message='Classificação salva. Será aplicada na próxima sincronização.';
      } else {
        await synchronize(()=>call('sync','POST'));
        message='Sincronização concluída.';
      }
    } catch (error) {message=error.message;}
    finally {
      busy=false;
      status=await call('status').catch(()=>status);
      render();
    }
  });
  return {panel};
}
