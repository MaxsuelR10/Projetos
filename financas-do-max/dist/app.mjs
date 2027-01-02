import {institutionIdentity, institutionOptionLabel} from './institutions.mjs';
import {icon,categoryIconName} from './icons.mjs';
import {createInstitutionUI} from './ui-institutions.mjs';
import {summaryFor, sortSelectOptions, uncategorizedOption} from './summary.mjs';
import {STORE_KEY as BASE_STORE_KEY,currency,uid,localDate,monthName,shiftMonth,moneyInput,normalize,monthlyRows,totals,categoryTotals,dailyTotals,cumulative,accountBalance,installmentSummary,evaluateAgents,assistantReply,parseCSV,csvExport,validateState,seedState,financialReport,pendingExpenses} from './domain.mjs';
import {invoiceFor, cardCommitment, creditInstallmentPlans, cycleConfigured, assertPurchaseAllowed, assertPurchaseEditable, hasPaidPurchase, registerInvoicePayment, editInvoicePayment, cancelInvoicePayment, addMonth, importedInstallmentPlans} from './billing.mjs';
import {reconciliationCandidates, reconciliationSuggestions, reconcileTransactions, undoReconciliation, dismissSuggestion, reconciledManual, isReconciled} from './reconciliation.mjs';
import {previewCsvImport, csvSelectionSummary, buildCsvImport, applyCsvType, canCorrectCsvType, planCsvTypeCorrection, csvCardCorrectionCandidates, planCsvCardCorrection} from './csv-import.mjs';
import {appendAudit} from './audit.mjs';
import {createRecurrenceUI} from './ui-recurrences.mjs';
import {createSubscriptionCalendarUI} from './ui-subscription-calendar.mjs';
import {createFinancialOperationsUI} from './ui-financial-operations.mjs';
import {createGoalsUI} from './ui-goals.mjs';
import {changeCategory} from './financial-operations.mjs';
import {applyInputMasks} from './input-masks.mjs';
import {applyPalette, palettes} from './appearance.mjs';
import {createMaxChat} from './ui-max-chat.mjs';
import {createNotificationUI} from './ui-notifications.mjs';

import {createRemoteStorage} from './remote-storage.mjs';
import {requireSession} from './auth-ui.mjs';
import {createOpenFinanceUI} from './ui-open-finance.mjs';
const session=await requireSession();
const sessionFetch=(path, options={})=>{
  const headers=new Headers(options.headers);
  headers.set('X-Financas-User',session.id);
  return fetch(path,{...options,headers});
};
document.addEventListener('click',async event=>{
  if(!event.target.closest('[data-action="logout"]'))return;
  if(remote.pending){toast('Aguarde o término da sincronização antes de sair.');return;}
  try{await notifications.disable({logout:true});const res=await sessionFetch('/api/logout',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});if(!res.ok)throw new Error('Não foi possível sair.');location.reload();}catch(err){toast(err.message);}
});
const STORE_KEY=BASE_STORE_KEY+':user:'+session.id;
function initialState(){const s=seedState();for(const key of ['transactions','cards','installments','subscriptions','investments','messages','agents','recurrences','audit'])if(Array.isArray(s[key]))s[key]=[];s.accounts=[{id:'wallet',name:'Minha carteira',type:'Dinheiro',color:'#72dbb0',openingBalance:0}];s.profile.name=session.name||'Meu espaço';return s;}
let remoteStatus='Conectando ao Neon…',remoteReady=false;
let savingConfirmedChange=false;
const remote=createRemoteStorage({fetcher:sessionFetch,onStatus:message=>{remoteStatus=message;const el=document.querySelector('#sync-status');if(el){el.textContent=message;el.dataset.state=syncState(message);}}});
const $=s=>document.querySelector(s);
function mountThemeControls(){
  const form=$('#appearance-form');if(!form)return;
  const picker=$('#custom-color'),hex=$('#custom-color-hex'),custom=form.querySelector('.custom-color-field');
  form.addEventListener('submit',event=>event.preventDefault());
  form.addEventListener('input',event=>{
    if(event.target===hex){const valid=/^#[0-9a-f]{6}$/i.test(hex.value);hex.setCustomValidity(valid?'':'Use # seguido de 6 caracteres de 0 a 9 ou A a F.');if(!valid)return;picker.value=hex.value;}
    if(event.target===picker){hex.value=picker.value.toUpperCase();hex.setCustomValidity('');}
    const f=new FormData(form);custom.hidden=f.get('palette')!=='custom';
    applyPalette(f.get('palette'),f.get('surface'),picker.value);
  });
  // A prévia aparece na hora; a escolha é salva sem precisar de botão.
  form.addEventListener('change',event=>{
    if(!form.reportValidity())return;
    const f=new FormData(form),{id,name,value}=event.target;
    try{commit(s=>{s.profile.palette=f.get('palette');s.profile.surface=f.get('surface');s.profile.customColor=picker.value;},'Aparência salva.');}catch(err){toast(err.message);return;}
    (id?$('#'+id):$(`#appearance-form [name="${name}"][value="${value}"]`))?.focus({preventScroll:true});
  });
}
const escape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const e=escape;
const categoryIcon=category=>{const name=categoryIconName(category.icon);return name?icon(name,18):e(category.icon);};
const institutionUI = createInstitutionUI({icon, escape});
let corruptedBackup=null;
let state;
try{const raw=localStorage.getItem(STORE_KEY);try{state=raw?validateState(JSON.parse(raw)):initialState();}catch{corruptedBackup=raw;state=initialState();}}catch{state=initialState();}
try{
  const cloud=await remote.load();
  if(cloud){const prior=localStorage.getItem(STORE_KEY);if(prior&&prior!==JSON.stringify(cloud))localStorage.setItem(STORE_KEY+':before-neon',prior);state=validateState(cloud);localStorage.setItem(STORE_KEY,JSON.stringify(state));}
  else if(!corruptedBackup){await remote.save(state);localStorage.setItem(STORE_KEY,JSON.stringify(state));}
  else throw new Error('Recupere o backup local antes de inicializar o Neon.');
  remoteReady=true;
}catch{remoteStatus='Neon indisponível — alterações bloqueadas; exporte seu backup';}
function persistState(next){
  if(!navigator.onLine)throw new Error('Sem conexão. Reconecte antes de salvar.');
  if(!remoteReady)throw new Error('Neon indisponível. Recarregue a página antes de alterar os dados.');
  localStorage.setItem(STORE_KEY,JSON.stringify(next));
  return remote.save(next);
}
window.addEventListener('beforeunload',event=>{if(remote.pending){event.preventDefault();event.returnValue='';}});
window.addEventListener('financas-before-update',event=>{
  if(remote.pending||remote.failed||document.querySelector('#modal-root .modal'))event.preventDefault();
});
let month=localDate().slice(0,7),account='',page=1,filters={search:'',category:'',kind:'',hidden:false,sort:'newest',day:''},menuOpen=false,statementFiltersOpen=false,subscriptionCalendarOpen=false,modalBack=null,alerts=[];
let reportBasis='consumption',overviewCardId='',summaryAccount='',summaryCategory='';
// Cada rota pertence a um item do menu; rotas irmãs viram abas dentro da tela.
const screens={overview:['Início','overview'],transactions:['Extrato','transactions'],cards:['Cartões','cards'],installments:['Parcelamentos','fixed'],subscriptions:['Assinaturas','fixed'],recurrences:['Recorrências','fixed'],categories:['Orçamento','categories'],goals:['Metas','goals'],accounts:['Contas','accounts'],investments:['Investimentos','accounts'],chat:['Max','chat'],notifications:['Avisos','notifications'],settings:['Configurações','settings'],activity:['Histórico','settings']};
const menu=[['overview','overview','Início','home'],['transactions','transactions','Extrato','list'],['cards','cards','Cartões','card'],['fixed','recurrences','Contas fixas','repeat'],['categories','categories','Orçamento','target'],['goals','goals','Metas','piggy'],['accounts','accounts','Contas','bank'],['chat','chat','Max','chat']];
const subIcons={installments:'pie',subscriptions:'calendar',investments:'chart'};
const subtabs={fixed:['recurrences','installments','subscriptions'],accounts:['accounts','investments']};
const routes=new Set(Object.keys(screens));
const section=()=>{const s=location.hash.replace(/^#\/?/,'').split('?')[0];return routes.has(s)?s:'overview';};
const cat=id=>state.categories.find(c=>c.id===id)||{name:'Sem categoria',icon:'◌',budget:0};
const acct=id=>state.accounts.find(a=>a.id===id)||{name:'Conta',color:'#6f8d82'};
const badge=(text,cls='')=>`<span class="badge ${cls}">${e(text==='Dados de exemplo'&&!state.transactions.some(t=>t.source==='demo')?'Dados locais':text)}</span>`;
const button=(label,action,ico='',cls='btn',data='')=>`<button class="${cls}" data-action="${action}" ${data}>${ico?icon(ico):''}${e(label)}</button>`;
const selected=(v,match)=>v===match?'selected':'';
const options=(list,value,key='name')=>[...list].sort((a,b)=>String(a[key]).localeCompare(String(b[key]),'pt-BR',{sensitivity:'base',numeric:true})).map(x=>`<option value="${e(x.id)}" ${selected(x.id,value)}>${e(key==='name'&&typeof x.name==='string'?institutionOptionLabel(x):x[key])}</option>`).join('');
const empty=(title,desc,action='transaction',label='Novo lançamento')=>`<div class="empty">${icon('wallet',32)}<h3>${e(title)}</h3><p>${e(desc)}</p>${action?button(label,action,'plus','btn primary'):''}</div>`;
function toast(message){$('#toast').textContent=message;$('#toast').classList.add('show');clearTimeout(toast.timer);toast.timer=setTimeout(()=>$('#toast').classList.remove('show'),4500);}
function commit(update,message){
  if(savingConfirmedChange)throw new Error('Aguarde a confirmação da alteração.');
  const next=structuredClone(state);
  update(next);
  appendAudit(state,next,{action:message||'Dados financeiros atualizados'});
  validateState(next);
  const saved=persistState(next);
  state=next;render();
  saved.then(()=>{if(message)toast(message);},err=>{remoteReady=false;toast(err.message);});
}
async function commitConfirmed(update,message){
  if(!navigator.onLine)throw new Error('Sem conexão. Reconecte antes de salvar.');
  if(savingConfirmedChange||!remoteReady)throw new Error('Aguarde a sincronização ou recarregue a página antes de salvar.');
  const next=structuredClone(state);
  update(next);
  appendAudit(state,next,{action:message});
  validateState(next);
  savingConfirmedChange=true;
  try{
    await remote.save(next);
  }catch(error){
    remoteReady=false;
    throw error;
  }finally{
    savingConfirmedChange=false;
  }
  state=next;
  try{localStorage.setItem(STORE_KEY,JSON.stringify(next));}catch{/* The confirmed copy is already stored remotely. */}
  closeModal();
  render();
  toast(message);
}
function saveOnce(target,update,message){target.disabled=true;commitConfirmed(update,message).catch(err=>{target.disabled=false;toast(err.message);});}
function go(route){menuOpen=false;if(section()===route)render();else location.hash='/'+route;}
function goCategory(id){filters.category=id||uncategorizedOption(state).id;filters.search='';filters.day='';if(section()==='categories'){filters={search:'',category:filters.category,kind:'expense',hidden:false,sort:'newest',day:'',status:'',basis:'consumption',summary:'budget',cardId:''};page=1;go('transactions');return;}filters.cardId=section()==='overview'?overviewCardId:filters.cardId||'';filters.basis=section()==='overview'?(overviewCardId?'consumption':reportBasis):filters.basis||'consumption';page=1;go('transactions');}
const moneyFields=new Set(['amount','budget','limit','openingBalance','monthlyGoal','monthlyBudget','salary','target','saved']);
const integerFields=new Set(['installmentCount','count','paid','closingDay','dueDay','interval','occurrencesLimit']);
function field(label,name,value='',type='text',extra=''){
  const mask=moneyFields.has(name)?' data-mask="currency" inputmode="decimal" autocomplete="off"':integerFields.has(name)?' data-mask="integer" inputmode="numeric"':type==='date'?' inputmode="numeric"': '';
  if(name==='closingDay'||name==='dueDay')type='text';
  return `<label class="field"><span>${e(label)}</span><input name="${name}" type="${type}" value="${e(value)}"${mask} ${extra}></label>`;
}
function selectField(label,name,opts,extra=''){return `<label class="field"><span>${e(label)}</span><select name="${name}" ${extra}>${opts}</select></label>`;}
function openModal(title,body,{wide=false,footer='',onSubmit=null}={}){
  modalBack=document.activeElement;document.body.classList.add('modal-is-open');
  $('#modal-root').innerHTML=`<div class="backdrop"><section class="modal ${wide?'wide':''}" role="dialog" aria-modal="true" aria-labelledby="modal-title"><header><h2 id="modal-title">${e(title)}</h2><button type="button" class="icon-btn" data-action="close-modal" aria-label="Fechar">${icon('close')}</button></header><div class="modal-body">${body}</div>${footer}</section></div>`;
  applyInputMasks($('#modal-root'));sortSelectOptions($('#modal-root'));institutionUI.bind($('#modal-root'));
  const form=$('#modal-root form');if(form&&onSubmit)form.addEventListener('submit',async ev=>{
    ev.preventDefault();
    const submit=form.querySelector('[type=submit]');
    if(submit?.disabled)return;
    if(submit)submit.disabled=true;
    try{await onSubmit(new FormData(form));}catch(err){let error=form.querySelector('.form-error');if(!error){error=document.createElement('p');error.className='form-error';error.setAttribute('role','alert');form.prepend(error);}error.textContent=err.message;error.scrollIntoView({block:'center'});}
    finally{if(submit)submit.disabled=false;}
  });
  queueMicrotask(()=>$('#modal-root input, #modal-root textarea, #modal-root select, #modal-root button')?.focus());
}
function closeModal(){const back=modalBack;$('#modal-root').innerHTML='';document.body.classList.remove('modal-is-open');if(back?.isConnected)back.focus({preventScroll:true});else $('#main')?.focus({preventScroll:true});}
function formFooter(label='Salvar'){return `<div class="form-footer">${button('Cancelar','close-modal','','btn','type="button"')}<button class="btn primary" type="submit">${icon('check')}${e(label)}</button></div>`;}
function navLink([group,route,label,ico],current,extra=''){return `<a href="#/${route}" class="nav-link ${current===group?'active':''}" ${current===group?'aria-current="page"':''}>${icon(ico)}<span>${label}</span>${extra}</a>`;}
function syncState(message){return /falha/i.test(message)?'error':/salvando/i.test(message)?'busy':'';}
function shell(content){
  const route=section(),[title,group]=screens[route],alertDot=notifications.count()?'<i class="alert-dot"></i>':'';
  const tabs=subtabs[group]?.includes(route)?`<nav class="tabs" aria-label="Seções de ${group==='fixed'?'Contas fixas':'Contas'}">${subtabs[group].map(id=>`<a href="#/${id}" class="tab ${id===route?'selected':''}" ${id===route?'aria-current="page"':''}>${screens[id][0]}</a>`).join('')}</nav>`:'';
  const bottom=menu.slice(0,3).map(([id,to,label,ico])=>`<a href="#/${to}" ${group===id?'aria-current="page"':''}>${icon(ico,22)}<span>${label}</span></a>`);
  const inMore=!['overview','transactions','cards','accounts'].includes(group);
  return `<a class="skip-link" href="#main">Ir para o conteúdo</a>${menuOpen?'<button class="sidebar-scrim" data-action="close-menu" aria-label="Fechar menu lateral"></button>':''}
  <aside id="sidebar" class="sidebar ${menuOpen?'mobile-open':''}">
    <div class="sidebar-head"><a class="brand" href="#/overview"><span class="theme-logo" aria-hidden="true"></span><span>Finanças do Max</span></a><button class="icon-btn sidebar-close" data-action="close-menu" aria-label="Fechar menu">${icon('close')}</button></div>
    <button class="btn primary new-entry" data-action="transaction">${icon('plus')}Novo lançamento</button>
    <nav aria-label="Menu principal">${menu.map(item=>navLink(item,group)+(subtabs[item[0]]||[]).slice(1).map(id=>`<a href="#/${id}" class="nav-link nav-sub ${route===id?'active':''}" ${route===id?'aria-current="page"':''}>${icon(subIcons[id],18)}<span>${screens[id][0]}</span></a>`).join('')).join('')}</nav>
    <nav class="sidebar-quick" aria-label="Atalhos"><button class="nav-link" data-action="category">${icon('plus')}<span>Nova categoria</span></button><button class="nav-link" data-action="import">${icon('upload')}<span>Importar extrato</span></button></nav>
    <nav class="sidebar-foot" aria-label="Avisos e configurações">${navLink(['notifications','notifications','Avisos','bell'],group,alertDot)}${navLink(['settings','settings','Configurações','settings'],group)}</nav>
  </aside>
  <div class="app-main"><header class="topbar"><a class="brand" href="#/overview" aria-label="Ir para o início"><span class="theme-logo" aria-hidden="true"></span></a><strong>${e(title)}</strong><button class="icon-btn notification-btn" aria-label="Ver avisos" data-action="alerts">${icon('bell',22)}${alertDot}</button></header>
  <p id="sync-status" class="sync-status" role="status" data-state="${syncState(remoteStatus)}">${e(remoteStatus)}</p>
  <main id="main" tabindex="-1">${tabs}${corruptedBackup?'<div class="notice warning">Não foi possível ler o armazenamento anterior. Você pode recuperá-lo em Configurações antes de salvar novos dados.</div>':''}${content}</main>
  <nav class="mobile-bottom-nav" aria-label="Navegação rápida">${bottom[0]}${bottom[1]}<button class="quick-add" data-action="transaction" aria-label="Novo lançamento">${icon('plus',26)}</button>${bottom[2]}<a href="#/accounts" ${group==='accounts'?'aria-current="page"':''}>${icon('bank',22)}<span>Contas</span></a><button data-action="menu" aria-controls="sidebar" aria-expanded="${menuOpen}" class="${inMore?'current':''}">${icon('more',22)}<span>Mais</span></button></nav></div>`;
}
function periodControl(){return `<div class="period-control"><button class="icon-btn" data-action="prev-month" aria-label="Mês anterior">${icon('chevron')}</button><label><span class="sr-only">Mês de referência</span><input type="month" id="month-filter" value="${month}" aria-label="Mês de referência"></label><button class="icon-btn" data-action="next-month" aria-label="Próximo mês">${icon('chevron')}</button></div>`;}
function pageHeader(title,subtitle,actions=''){return `<div class="page-heading"><div><h1>${title}</h1>${subtitle?`<p>${subtitle}</p>`:''}</div><div class="heading-actions">${actions}</div></div>`;}
function cardHeading(title,link='',action=''){return `<div class="card-heading"><h3>${e(title)}</h3>${link?`<button class="text-link" data-action="${action}">${e(link)} ${icon('arrow',13)}</button>`:''}</div>`;}
function statCard(label,value,ico,sub='',cls=''){return `<div class="panel stat-card ${cls}"><div class="stat-label">${e(label)}${icon(ico)}</div><strong>${value}</strong><small>${sub}</small></div>`;}
function chart(rows,previous){const values=cumulative(dailyTotals(rows,month)),prev=cumulative(dailyTotals(previous,shiftMonth(month,-1)));const max=Math.max(...values,...prev,100);const path=arr=>arr.map((v,i)=>`${i?'L':'M'}${42+i*448/Math.max(arr.length-1,1)},${174-v/max*145}`).join(' ');const current=path(values),prior=path(prev);return `<div class="spending-chart" role="img" aria-label="Gastos acumulados por dia: mês atual ${e(currency(values.at(-1)))} e anterior ${e(currency(prev.at(-1)))}"><svg viewBox="0 0 510 204">${[0,.5,1].map(f=>`<line x1="42" x2="490" y1="${174-f*145}" y2="${174-f*145}" stroke="var(--border)" stroke-dasharray="3 5"/><text x="2" y="${178-f*145}" fill="#7d8b85" font-size="10">${currency(Math.round(max*f)).replace(',00','')}</text>`).join('')}<defs><linearGradient id="fillChart" x1="0" x2="0" y1="0" y2="1"><stop stop-color="#58dca7" stop-opacity=".13"/><stop offset="1" stop-color="#58dca7" stop-opacity="0"/></linearGradient></defs><path d="${current} L490,174 L42,174Z" fill="url(#fillChart)"/><path d="${prior}" fill="none" stroke="#68766e" stroke-width="1.5" stroke-dasharray="5 5"/><path d="${current}" fill="none" stroke="#6fe0b2" stroke-width="2.5"/><text x="42" y="198" fill="#7d8b85" font-size="10">01</text><text x="255" y="198" fill="#7d8b85" font-size="10">15</text><text x="478" y="198" fill="#7d8b85" font-size="10">${values.length}</text></svg></div><div class="chart-legend"><span><i></i>Este mês</span><span><i></i>Mês passado</span></div>`;}
function transactionList(rows,limit=5){return rows.slice(0,limit).map(t=>`<button class="transaction-item" data-action="transaction" data-id="${e(t.id)}"><span class="category-icon">${categoryIcon(cat(t.categoryId))}</span><span class="transaction-info"><strong>${e(t.description)}${t.source==='open-finance'?' · Open Finance':''}</strong><small>${e(cat(t.categoryId).name)} <span>· ${dateLabel(t.effectiveDate||t.date)}</span></small></span><span class="amount ${t.type==='income'?'positive':''}">${t.type==='income'?'+':t.type==='expense'?'−':''}${currency(t.amount)}</span></button>`).join('')||empty('Tudo começa com um registro','Adicione sua primeira transação.');}
function dateLabel(date){if(!date)return 'Sem data informada';return new Date(`${date}T12:00:00`).toLocaleDateString('pt-BR',{day:'2-digit',month:'short'}).replace('.','');}
function categoryBars(categories,spending){
  const max=Math.max(...categories.map(c=>c.total),1);
  return categories.map(c=>`<button class="home-category" data-action="summary-transactions" data-id="${e(c.id)}" title="Ver lançamentos de ${e(c.name)}"><span class="category-icon">${categoryIcon(c)}</span><span class="home-category-body"><span class="home-category-line"><span>${e(c.name)}</span><strong>${currency(c.total)}</strong></span><span class="home-category-line"><span class="progress" aria-hidden="true"><i style="width:${c.total/max*100}%"></i></span><small>${percentOf(c.total,spending)}</small></span></span>${icon('chevron',18)}</button>`).join('');
}
const percentOf=(value,total)=>{const share=total>0?value/total*100:0;return (share>0&&share<1?'<1':String(Math.round(share)))+'%';};
function categoryPicker(categories,selectedId,label='Categoria'){return selectField(label,'summary-category','<option value="">Todas as categorias</option>'+options(categories,selectedId),'id="summary-category"');}
function renderOverview() {
  const report=summaryFor(state,month,{accountId:summaryAccount,cardId:overviewCardId});
  const filtered=Boolean(summaryAccount||overviewCardId||summaryCategory);
  const scope=overviewCardId?state.cards.find(c=>c.id===overviewCardId)?.name:summaryAccount?acct(summaryAccount).name:'';
  const choices=[...state.categories,uncategorizedOption(state)],chosen=choices.find(c=>c.id===summaryCategory);
  const cats=chosen?report.categories.filter(c=>c.id===chosen.id):report.categories;
  const figure=(label,value,ico,note,cls)=>`<div class="home-figure ${cls}"><span class="home-figure-icon">${icon(ico)}</span><div><span>${label}</span><strong>${currency(value)}</strong><small>${note}</small></div></div>`;
  return `${pageHeader('Início','',periodControl())}${notifications.invite()}
    <section class="panel home-summary" aria-label="Resumo do mês">
      <div class="home-balance"><span>Saldo disponível${month===localDate().slice(0,7)?'':' hoje'}</span><strong class="${report.balance<0?'negative':''}">${currency(report.balance)}</strong></div>
      <div class="home-figures">
        ${figure('Entradas',report.income,'income','Já recebidas no mês','is-income')}
        ${figure('Saídas',report.spending,'expense',overviewCardId?'Parcelas do cartão':'Contas e parcelas dos cartões','is-expense')}
        ${figure('A pagar no mês',report.payable,'due',overviewCardId?'Fatura do cartão':'Pendências e faturas','is-due')}
      </div>
    </section>
    <section class="home-filters" aria-label="Filtros do Início">
      ${selectField('Conta','summary-account','<option value="">Todas as contas</option>'+options(state.accounts,summaryAccount),'id="summary-account"')}
      ${selectField('Cartão','overview-card','<option value="">Todos os cartões</option>'+options(state.cards.filter(c=>!summaryAccount||c.accountId===summaryAccount),overviewCardId),'id="overview-card"')}
      ${categoryPicker(choices,summaryCategory)}
      ${filtered?button('Limpar filtros','clear-summary','close','btn'):''}
    </section>
    ${scope?`<p class="hint">Mostrando só ${e(scope)}.</p>`:''}
    ${renderPendingInvoices('Faturas atrasadas de meses anteriores',report.overdueInvoices,report.overdueInvoiceTotal)}
    <div class="home-columns">
      <section class="panel home-categories">${cardHeading('Gastos por categoria')}
        ${cats.length?categoryBars(cats,report.spending):`<p class="muted">${chosen?`Nenhum gasto em ${e(chosen.name)} neste mês.`:'Nenhum gasto neste mês.'}</p>`}
        ${cats.length?`<p class="hint">${chosen?`${percentOf(cats[0].total,report.spending)} do total de ${currency(report.spending)}.`:`Porcentagem sobre o total de ${currency(report.spending)}.`} Toque em uma categoria para ver os lançamentos.</p>`:''}
      </section>
      <div>${filtered?'':goalsUI.summary(month)}${renderPendingInvoices('Faturas a pagar no mês',report.invoices,report.invoiceTotal)}
      <section class="panel summary-accounts">${cardHeading('Suas contas','Ver contas','accounts')}${report.accounts.map(a=>`<div class="home-row">${institutionUI.badge(a,'wallet',{name:a.name})}<strong>${currency(accountBalance(state,a.id))}</strong></div>`).join('')||'<p class="muted">Nenhuma conta cadastrada.</p>'}</section></div>
    </div>
    ${report.hiddenCount?`<div class="notice">Há ${report.hiddenCount} lançamento(s) oculto(s). Eles contam no saldo e nas faturas, mas não nos gastos. ${button('Ver ocultos','show-hidden','','btn small')}</div>`:''}
    <details class="home-help"><summary>Como os valores são calculados?</summary><p>O total das faturas soma os cartões selecionados pelo mês do vencimento. As saídas incluem as parcelas dessas faturas e as despesas da conta${report.throughDate?` lançadas até ${dateLabel(report.throughDate)}`:''}. Pagar uma fatura reduz o valor a pagar. O saldo mostra o valor atual das contas selecionadas. O filtro de categoria muda só os gastos por categoria.</p></details>`;
}
// Compras da fatura do mês e, separadas dos totais, as lançadas à mão que não vieram na fatura fechada pelo banco.
function cardRows(cardId){
  const {rows,invoice}=financialReport(state,month,{cardId});
  return [...rows,...(invoice.outsideItems||[]).map(item=>({...state.transactions.find(t=>t.id===item.transactionId),amount:item.amount,effectiveDate:invoice.dueDate,installmentIndex:item.index,installmentTotal:item.count,outsideInvoice:true}))];
}
function filteredTransactions() {
  const cardInactive=filters.cardId&&!filters.summary&&['cancelled','reconciled'].includes(filters.status);
  let rows=cardInactive?monthlyRows(state,month,{hidden:filters.hidden,includeCancelled:true}).filter(t=>t.cardId===filters.cardId):filters.hiddenOnly?state.transactions.filter(t=>t.hidden&&(!account||t.accountId===account)):filters.summary==='budget'?financialReport(state,month,{account,basis:'consumption'}).rows:filters.summary?summaryFor(state,month,{accountId:account,cardId:filters.cardId}).rows:filters.cardId?cardRows(filters.cardId):monthlyRows(state,month,{account,hidden:filters.hidden,basis:filters.basis||'consumption',includeCancelled:true});
  const uncategorized=uncategorizedOption(state);
  rows=rows.filter(t=>isReconciled(t)===(filters.status==='reconciled')&&(!filters.origin||(t.source==='open-finance')===(filters.origin==='bank'))&&(!filters.recurrenceId||t.recurringTransactionId===filters.recurrenceId)&&(filters.hidden||!t.hidden)&&(!filters.category||(t.categoryId||uncategorized.id)===filters.category)&&(!filters.kind||t.type===filters.kind)&&(!filters.search||normalize(t.description).includes(normalize(filters.search)))&&(!filters.status||filters.status==='reconciled'||(t.status||'completed')===filters.status));
  if(filters.day)rows=rows.filter(t=>Number((t.effectiveDate||t.date).slice(8))===Number(filters.day));
  rows.sort((a,b)=>(b.effectiveDate||b.date).localeCompare(a.effectiveDate||a.date)||a.description.localeCompare(b.description,'pt-BR'));
  if(filters.sort==='oldest')rows.reverse();
  if(filters.sort==='highest')rows.sort((a,b)=>b.amount-a.amount);
  if(filters.sort==='lowest')rows.sort((a,b)=>a.amount-b.amount);
  return rows;
}
function statementFilterChips(){
  const chips=[],add=(key,label)=>chips.push(`<button class="filter-chip" data-action="drop-filter" data-id="${key}" aria-label="Remover filtro ${e(label)}">${e(label)}${icon('close',16)}</button>`);
  if(filters.day)add('day','Dia '+filters.day);
  if(account)add('account',acct(account).name);
  if(filters.cardId)add('cardId',state.cards.find(c=>c.id===filters.cardId)?.name||'Cartão');
  if(filters.category)add('category',cat(filters.category).name);
  if(filters.status)add('status',{completed:'Pago / recebido',pending:'Pendente',cancelled:'Cancelado',reconciled:'Conciliado'}[filters.status]);
  if(filters.origin)add('origin',filters.origin==='bank'?'Vindos do banco':'Lançados à mão');
  if(filters.recurrenceId)add('recurrenceId','Uma recorrência');
  if(filters.hidden&&!filters.hiddenOnly)add('hidden','Com ocultos');
  if(filters.basis==='cash'&&!filters.cardId&&!filters.summary&&!filters.hiddenOnly)add('basis','Pela data do pagamento');
  return chips;
}
function dropStatementFilter(key){
  if(key==='account')account='';
  else if(key==='cardId'){filters.cardId='';filters.summary=false;filters.basis='consumption';}
  else if(key==='hidden')filters.hidden=false;
  else if(key==='basis')filters.basis='consumption';
  else filters[key]='';
  page=1;render();$('#statement-filters summary')?.focus();
}
function statementRow(t,showDate){
  const date=t.effectiveDate||t.date,source=state.cards.find(c=>c.id===t.cardId)||acct(t.accountId),name=e(t.description),id=`data-id="${e(t.id)}"`;
  const place=t.type==='transfer'&&t.toAccountId?`${acct(t.accountId).name} para ${acct(t.toAccountId).name}`:source.name;
  const linked=t.source==='open-finance'&&reconciledManual(state,t.id);
  const details=[showDate?dateLabel(date):'',place,t.source==='open-finance'?'veio do banco':'',t.outsideInvoice?'fora da fatura do banco':'',t.installmentTotal>1?`parcela ${t.installmentIndex+1}/${t.installmentTotal}`:t.installmentCount>1?`${t.installmentCount} parcelas`:'',t.recurringTransactionId?'recorrente':'',t.isSubscription?'assinatura':'',t.invoicePaymentId||t.openFinance?.movement==='invoice-payment'?'pagamento de fatura':''].filter(Boolean);
  const mark=isReconciled(t)?'<span class="mark">Conciliado</span>':t.status==='pending'?'<span class="mark pending">Pendente</span>':t.status==='cancelled'?'<span class="mark">Cancelado</span>':linked?'<span class="mark linked">Conciliado</span>':'';
  const income=t.type==='income',settleLabel=income?'Registrar recebimento':'Registrar pagamento';
  const settle=t.status==='pending'&&!t.cardId&&t.source!=='open-finance'?button(settleLabel,'transaction-settle','check','btn small primary',`${id} aria-label="${settleLabel} de ${name}"`):'';
  const category=cat(t.categoryId),chip=t.type==='transfer'||t.invoicePaymentId||t.openFinance?.movement?'':`<button class="category-chip" data-action="category-filter" data-id="${e(category.id||'')}" aria-label="Filtrar por ${e(category.name)}">${e(category.name)}</button>`;
  const protectedRow=t.invoicePaymentId||isReconciled(t);
  const tools=`<div class="statement-tools">${settle}${chip}<span><button class="icon-btn" data-action="transaction" ${id} aria-label="${protectedRow?'Ver':'Editar'} ${name}" title="${protectedRow?'Ver':'Editar'}">${icon('edit',18)}</button><button class="icon-btn" data-action="hide-transaction" ${id} aria-label="${t.hidden?'Exibir novamente':'Ocultar'} ${name}" title="${t.hidden?'Exibir novamente':'Ocultar dos relatórios'}">${icon(t.hidden?'eye':'eye-off',18)}</button></span></div>`;
  return `<li class="statement-item ${t.hidden?'is-hidden':''} ${t.status==='cancelled'?'is-cancelled':''}"><button class="statement-row" data-action="transaction" ${id}><span class="category-icon">${t.type==='transfer'?icon('transfer'):categoryIcon(category)}</span><span class="statement-text"><strong>${name}</strong><small>${mark}${t.hidden?'<span class="mark">Oculto</span>':''}${e(details.join(' · '))}</small></span><span class="statement-amount ${income?'positive':''}">${income?'+ ':t.type==='expense'?'− ':''}${currency(t.amount)}</span></button>${tools}</li>`;
}
// Pares que parecem ser o mesmo gasto: um feito à mão e outro trazido pelo banco.
function reconciliationPanel(){
  const pairs=reconciliationSuggestions(state).filter(({manual,bank})=>(!account||manual.accountId===account)&&(manual.date.startsWith(month)||bank.date.startsWith(month)));
  if(!pairs.length)return '';
  const side=(title,t)=>`<div><small>${title}</small><strong>${e(t.description)}</strong><small>${dateLabel(t.date)}${t.status==='pending'?' · pendente':''}</small></div>`;
  return `<section class="panel reconcile-panel" aria-label="Conciliação com o banco"><h3>${icon('repeat',18)} ${pairs.length===1?'1 lançamento parece repetido':`${pairs.length} lançamentos parecem repetidos`}</h3><p class="muted">Você lançou e o banco também trouxe. Se for o mesmo, o valor passa a contar uma vez só.</p>${pairs.slice(0,5).map(({manual,bank})=>{const data=`data-id="${e(manual.id)}" data-bank="${e(bank.id)}"`;return `<div class="reconcile-pair"><div class="reconcile-sides">${side('Você lançou',manual)}${side('Veio do banco',bank)}<strong class="statement-amount">${currency(bank.amount)}</strong></div><div class="reconcile-actions">${button('É o mesmo','reconcile-confirm','check','btn small primary',data)}${button('São diferentes','reconcile-dismiss','close','btn small',data)}</div></div>`;}).join('')}${pairs.length>5?`<p class="hint">Mais ${pairs.length-5} depois destes.</p>`:''}</section>`;
}
function reconcileModal(id){
  const manual=state.transactions.find(t=>t.id===id),rows=reconciliationCandidates(state,id).slice(0,30);
  openModal('Conciliar com o banco',`<p><strong>${e(manual.description)}</strong> · ${currency(manual.amount)} · ${dateLabel(manual.date)}</p>${rows.length?`<p class="muted">Escolha o lançamento do banco que é o mesmo. Vale o valor informado pelo banco, e o seu fica guardado sem contar em dobro.</p><form><div class="correction-list">${rows.map(t=>`<label class="correction-item"><input type="radio" name="bankId" value="${e(t.id)}" required><span><strong>${e(t.description)}</strong><small>${dateLabel(t.date)} · ${e((state.cards.find(c=>c.id===t.cardId)||acct(t.accountId)).name)} · ${currency(t.amount)}</small></span></label>`).join('')}</div>${formFooter('Conciliar')}</form>`:'<p class="muted">Nenhum lançamento parecido veio do banco ainda. A busca considera o mesmo tipo, valor próximo e datas de até um mês de diferença.</p>'}`,{onSubmit:form=>commitConfirmed(s=>reconcileTransactions(s,id,form.get('bankId')),'Conciliado. O valor conta uma vez só.')});
}
function statementList(rows){
  if(!['newest','oldest'].includes(filters.sort))return `<ul class="statement-list">${rows.map(t=>statementRow(t,true)).join('')}</ul>`;
  const days=new Map(),today=localDate();
  for(const t of rows){const day=t.effectiveDate||t.date;if(!days.has(day))days.set(day,[]);days.get(day).push(t);}
  const label=day=>(day===today?'Hoje, ':'')+new Date(day+'T12:00:00').toLocaleDateString('pt-BR',{...(day===today?{}:{weekday:'long'}),day:'numeric',month:'long',...(day.slice(0,4)===today.slice(0,4)?{}:{year:'numeric'})});
  return [...days].map(([day,items])=>`<h3 class="statement-day">${label(day)}</h3><ul class="statement-list">${items.map(t=>statementRow(t,false)).join('')}</ul>`).join('');
}
function renderTransactions(){
  const rows=filteredTransactions(),t=totals(rows.filter(x=>!x.outsideInvoice),{basis:filters.cardId?'consumption':filters.basis||'consumption'}),size=30,pages=Math.max(1,Math.ceil(rows.length/size));
  page=Math.min(page,pages);
  const chips=statementFilterChips(),fixedBasis=filters.cardId||filters.summary||filters.hiddenOnly;
  const figure=(label,value,cls='')=>`<div><span>${label}</span><strong class="${cls}">${currency(value)}</strong></div>`;
  return `${pageHeader('Extrato','',`${periodControl()}${button('Importar','import','upload','btn wide-only')}${button('Exportar','export-csv','download','btn wide-only')}<details class="more-menu"><summary class="icon-btn" aria-label="Mais ações" title="Mais ações">${icon('more')}</summary><div>${button('Importar extrato','import','upload','menu-item')}${button('Exportar esta lista','export-csv','download','menu-item')}${button('Corrigir importados','correct-imported','edit','menu-item')}${button('Ver ocultos','show-hidden','eye','menu-item')}</div></details>`)}
    ${filters.hiddenOnly?`<div class="notice">Mostrando apenas os lançamentos ocultos de todos os meses. ${button('Voltar ao extrato','clear-special-view','','btn small')}</div>`:filters.summary?`<div class="notice">${filters.summary==='budget'?'Gastos do Orçamento':'Saídas do Início'}: despesas da conta e parcelas dos cartões. ${button('Ver extrato completo','clear-special-view','','btn small')}</div>`:''}
    <label class="statement-search">${icon('search')}<input id="search" type="search" aria-label="Buscar no extrato" placeholder="Buscar pela descrição" value="${e(filters.search)}"></label>
    <div class="statement-types" role="group" aria-label="Tipo de lançamento">${[['','Todos'],['expense','Gastos'],['income','Entradas'],['transfer','Transferências']].map(([v,l])=>`<button class="filter-chip" data-action="kind-filter" data-id="${v}" aria-pressed="${(filters.kind||'')===v}">${l}</button>`).join('')}</div>
    <section class="statement-fields" aria-label="Filtros">
        ${selectField('Categoria','category-filter','<option value="">Todas</option>'+options([...state.categories,uncategorizedOption(state)],filters.category),'id="category-filter"')}
        ${selectField('Conta','account-filter','<option value="">Todas</option>'+options(state.accounts,account),'id="account-filter"')}
        ${selectField('Cartão','transaction-card-filter','<option value="">Todos</option>'+options(state.cards,filters.cardId||''),'id="transaction-card-filter"')}
        ${selectField('Situação','status-filter','<option value="">Todas</option>'+[['completed','Pago / recebido'],['pending','Pendente'],['cancelled','Cancelado'],['reconciled','Conciliado com o banco']].map(([v,l])=>`<option value="${v}" ${selected(v,filters.status)}>${l}</option>`).join(''),'id="status-filter"')}
        ${selectField('Origem','origin-filter','<option value="">Todas</option>'+[['manual','Lançados à mão'],['bank','Vindos do banco']].map(([v,l])=>`<option value="${v}" ${selected(v,filters.origin||'')}>${l}</option>`).join(''),'id="origin-filter"')}
    </section>
    <details id="statement-filters" class="statement-filters" ${statementFiltersOpen?'open':''}><summary>${icon('filter')}<span>Ordem e mais filtros</span>${icon('down',18)}</summary>
      <div class="statement-fields">
        ${selectField('Ordem','sort-filter',[['newest','Mais recentes'],['oldest','Mais antigas'],['highest','Maior valor'],['lowest','Menor valor']].map(([v,l])=>`<option value="${v}" ${selected(v,filters.sort)}>${l}</option>`).join(''),'id="sort-filter"')}
        ${selectField('Organizar por','transaction-basis',`<option value="consumption" ${selected(filters.basis||'consumption','consumption')}>Data da compra</option><option value="cash" ${selected(filters.basis,'cash')}>Data do pagamento</option>`,`id="transaction-basis" ${fixedBasis?'disabled':''}`)}
        <label class="check-label"><input type="checkbox" id="hidden-filter" ${filters.hidden?'checked':''}> Incluir lançamentos ocultos</label>
      </div></details>
    ${chips.length?`<div class="statement-chips">${chips.join('')}${chips.length>1?button('Limpar filtros','clear-filters','','btn small'):''}</div>`:''}
    <section class="statement-totals" aria-label="Totais da lista">${figure('Entradas',t.income,'positive')}${figure('Gastos',t.expense)}${figure('Resultado',t.balance,t.balance<0?'negative':'')}</section>
    ${filters.hiddenOnly||filters.status==='reconciled'?'':reconciliationPanel()}
    <section class="panel statement-panel" aria-label="Lançamentos">${rows.length?statementList(rows.slice((page-1)*size,page*size)):chips.length||filters.search||filters.kind?empty('Nada encontrado','Nenhum lançamento combina com a busca e os filtros.','clear-filters','Limpar filtros').replace(icon('plus'),''):empty('Nenhum lançamento neste mês','Registre um gasto ou uma entrada para começar.')}
      ${pages>1?`<div class="table-footer"><span>${(page-1)*size+1}–${Math.min(page*size,rows.length)} de ${rows.length}</span><div>${button('Anterior','prev-page','','btn small',page<=1?'disabled':'')}<span class="page-number">${page} / ${pages}</span>${button('Próxima','next-page','','btn small',page>=pages?'disabled':'')}</div></div>`:''}</section>
    <p class="hint">${rows.length} lançamento(s) na lista. ${filters.summary||filters.cardId?'Compras parceladas aparecem pelo valor da parcela.':filters.basis==='cash'?'Somente o que já foi pago ou recebido, pela data do pagamento.':filters.hiddenOnly?'Ocultos ficam fora dos relatórios, mas contam no saldo.':'Compras no cartão entram pelo valor total no dia da compra. No Início, entram as parcelas de cada fatura.'} Transferências não contam como entrada nem gasto.</p>`;
}
function transactionTools(t){
  const id=`data-id="${e(t.id)}"`,linked=t.source==='open-finance'&&reconciledManual(state,t.id);
  const canLink=t.source!=='open-finance'&&t.status!=='cancelled'&&!t.invoicePaymentId&&(!t.cardId||state.cards.find(c=>c.id===t.cardId)?.openFinance)&&state.transactions.some(x=>x.source==='open-finance');
  const canCategorize=t.type!=='transfer'&&hasPaidPurchase(state,t.id);
  return `${t.source==='open-finance'?'<p class="hint">O banco atualiza sozinho a situação e o valor deste lançamento.</p>':''}${linked?`<div class="notice">Conciliado com “${e(linked.description)}”, que você lançou em ${dateLabel(linked.date)}. ${button('Desfazer conciliação','reconcile-undo','','btn small',`data-id="${e(linked.id)}"`)}</div>`:''}`+operationsUI.toolbar(t.id)+`<div class="transaction-operations">${canCategorize?button('Mudar categoria','transaction-category','tag','btn small',id):''}${canLink?button('Conciliar com o banco','reconcile','repeat','btn small',id):''}${button(t.hidden?'Exibir novamente':'Ocultar dos relatórios','hide-transaction',t.hidden?'eye':'eye-off','btn small',id)}</div>`;
}
function visibilityModal(id){
  const item=state.transactions.find(t=>t.id===id);if(!item)return;
  if(item.hidden){commit(s=>{s.transactions.find(t=>t.id===id).hidden=false;},'Lançamento exibido novamente na lista e nos relatórios.');if($('#modal-root .modal'))closeModal();return;}
  openModal('Ocultar este lançamento?',`<p><strong>${e(item.description)}</strong></p><p>Ele sairá da lista e dos relatórios de gastos. O saldo da conta e o valor da fatura continuam iguais. Você poderá recuperá-lo em “Ver ocultos”, no menu do Extrato.</p><form>${formFooter('Ocultar lançamento')}</form>`,{onSubmit:()=>{commit(s=>{s.transactions.find(t=>t.id===id).hidden=true;},'Lançamento oculto. Para recuperar, use “Ver ocultos” no menu do Extrato.');closeModal();}});
}
function editImportedTransaction(transaction) {
  const source = transaction.openFinance;
  openModal('Ajustar lançamento Open Finance',`<form>
    <p>Descrição de origem: ${e(source.original)}</p>
    <p>Categoria de origem: ${e(source.category || 'Não informada')}</p>
    ${source.foreign?`<p>Compra em outra moeda: ${e(source.foreign.currency)} ${e((source.foreign.amount/100).toFixed(2).replace('.',','))}. O valor em reais foi informado pelo banco.</p>`:''}
    ${field('Descrição local','description',transaction.description,'text','required maxlength="240"')}
    ${selectField('Categoria','categoryId','<option value="">Sem categoria</option>'+options(state.categories,transaction.categoryId))}
    <label class="check-label"><input type="checkbox" name="remember">Usar esta categoria em próximas transações semelhantes</label>
    ${formFooter('Salvar ajuste')}</form>${transactionTools(transaction)}`,{onSubmit:async form=>{
    const description=form.get('description').trim();
    const categoryId=form.get('categoryId');
    if(!description)throw new Error('Informe a descrição.');
    await commitConfirmed(next=>{
      const row=next.transactions.find(item=>item.id===transaction.id);
      row.description=description;
      row.categoryId=categoryId;
      row.openFinance.categoryOverride=true;
      row.openFinance.descriptionOverride=true;
      if(form.has('remember')&&source.key&&categoryId){
        next.openFinance.rules=next.openFinance.rules.filter(rule=>rule.key!==source.key);
        next.openFinance.rules.push({key:source.key,categoryId});
      }
    },'Ajuste salvo.');
  }});
}
// Os botões rápidos só preenchem o seletor completo, que continua sendo o valor gravado.
function quickPicks(form,name,items,{more='Ver todas'}={}){
  const select=form.elements[name],box=form.querySelector(`[data-picks="${name}"]`),field=select.closest('.field');
  const visible=items.length<=6?items:items.slice(0,5);
  box.innerHTML=visible.map(item=>`<button type="button" class="pick" data-value="${e(item.value)}">${item.icon}<span>${e(item.label)}</span></button>`).join('')+(items.length>visible.length?`<button type="button" class="pick" data-more>${icon('more')}<span>${more}</span></button>`:'');
  let expanded=false;
  const sync=()=>{
    const known=visible.some(item=>item.value===select.value);
    for(const pick of box.querySelectorAll('[data-value]'))pick.setAttribute('aria-pressed',String(pick.dataset.value===select.value));
    field.hidden=!items.length||known&&!expanded;
  };
  box.onclick=ev=>{
    const pick=ev.target.closest('.pick');if(!pick)return;
    if('more' in pick.dataset){expanded=true;sync();select.focus();return;}
    expanded=false;select.value=pick.dataset.value;select.dispatchEvent(new Event('change',{bubbles:true}));
  };
  select.onchange=sync;sync();
}
// Compra de fatura paga: valor e data ficam protegidos, mas a categoria pode mudar.
function changeCategoryModal(id){
  const t=state.transactions.find(x=>x.id===id);if(!t)return;
  openModal('Mudar categoria',`<p><strong>${e(t.description)}</strong> · ${currency(t.amount)}</p><form>${selectField('Categoria','categoryId','<option value="">Sem categoria</option>'+options(state.categories,t.categoryId))}${formFooter('Salvar')}</form>`,{onSubmit:form=>{commit(s=>{changeCategory(s,id,form.get('categoryId'));},'Categoria alterada.');closeModal();}});
}
function transactionModal(id='',presetCard='') {
  if(!state.accounts.length)return toast('Cadastre uma conta primeiro.');
  const t=state.transactions.find(x=>x.id===id);
  if(t?.source==='open-finance'){editImportedTransaction(t);return;}
  if(t&&isReconciled(t)){
    const bank=state.transactions.find(x=>x.id===t.reconciliation.transactionId);
    openModal('Lançamento conciliado',`<p><strong>${e(t.description)}</strong> · ${currency(t.amount)}</p><p>É o mesmo que “${e(bank?.description||'lançamento do banco')}”, de ${currency(bank?.amount)}, trazido pelo banco. ${t.reconciliation.auto?'O app juntou os dois sozinho. ':''}Fica guardado aqui, mas não conta em dobro.</p><div class="transaction-operations">${button('Desfazer conciliação','reconcile-undo','repeat','btn small',`data-id="${e(t.id)}"`)}${button('Excluir de vez','transaction-delete','trash','btn small danger',`data-id="${e(t.id)}"`)}</div>`);
    return;
  }
  if(t?.invoicePaymentId||t&&hasPaidPurchase(state,t.id)) {
    openModal('Registro protegido',`<p class="muted">${e(t.description)}</p><p>Este registro está vinculado a uma fatura paga e não pode ser editado isoladamente. Isso preserva o saldo e o histórico do pagamento.</p>${transactionTools(t)}`);
    return;
  }
  const chosenCard=state.cards.find(c=>c.id===presetCard);
  if(chosenCard?.openFinance&&!cycleConfigured(chosenCard))return toast('Informe antes o fechamento e o vencimento deste cartão, em Editar.');
  const today=localDate();
  const usableCard=card=>!card.openFinance||cycleConfigured(card)||card.id===t?.cardId;
  const recent=[...state.transactions].filter(x=>!x.invoicePaymentId).sort((x,y)=>y.date.localeCompare(x.date)).slice(0,150);
  const lastManual=recent.find(x=>x.source==='manual'&&x.type==='expense'&&(!x.cardId||state.cards.some(c=>c.id===x.cardId&&usableCard(c))));
  const d=t||{amount:'',description:'',date:today,type:'expense',status:'completed',categoryId:state.categories.some(c=>c.id==='other')?'other':state.categories[0]?.id,accountId:chosenCard?.accountId||account||lastManual?.accountId||state.accounts[0].id,cardId:chosenCard?.id||(!account&&lastManual?.cardId)||'',toAccountId:'',installmentCount:1};
  const status=d.status||'completed',special=Boolean(t)&&!d.cardId&&(status!=='completed'||(d.settledAt||d.date)!==d.date);
  const byUse=(items,value,rows)=>{const uses=new Map();for(const row of rows){const key=value(row);uses.set(key,(uses.get(key)||0)+1);}return [...items].sort((x,y)=>(uses.get(y.value)||0)-(uses.get(x.value)||0));};
  openModal(t?'Editar lançamento':'Novo lançamento',`<form id="transaction-form" class="entry-form">
    <fieldset class="entry-types"><legend class="sr-only">Tipo de lançamento</legend>${[['expense','Gasto','expense'],['income','Entrada','income'],['transfer','Transferir','transfer']].map(([v,l,ico])=>`<label><input type="radio" name="type" value="${v}" ${d.type===v?'checked':''}><span>${icon(ico,18)}${l}</span></label>`).join('')}</fieldset>
    <label class="entry-amount"><span>Valor</span><input name="amount" type="text" data-mask="currency" inputmode="decimal" autocomplete="off" required placeholder="R$ 0,00" value="${d.amount?(d.amount/100).toFixed(2).replace('.',','):''}"></label>
    <div class="entry-group" id="entry-category"><span class="entry-label">Categoria</span><div class="picks" data-picks="categoryId"></div>${selectField('Todas as categorias','categoryId',options(state.categories,d.categoryId))}</div>
    <div class="entry-group"><span class="entry-label" id="entry-pay-label"></span><div class="picks" data-picks="payWith"></div>${selectField('Todas as opções','payWith','')}</div>
    <div class="entry-group" id="transfer-destination"><span class="entry-label">Para</span><div class="picks" data-picks="toAccountId"></div>${selectField('Todas as contas','toAccountId','')}</div>
    <div id="purchase-installments">${field('Parcelas','installmentCount',d.installmentCount||1,'number','min="1" max="600" required')}<p class="hint">Informe o valor total. As parcelas entram nas próximas faturas e o saldo só muda quando a fatura for paga.</p><p class="hint" id="bank-card-hint" hidden>Este cartão recebe as compras do banco. Quando esta chegar, o app junta as duas e conta uma vez só.</p></div>
    <div class="form-grid">${field('Descrição (opcional)','description',d.description,'text','maxlength="240" placeholder="Ex.: Mercado da semana"')}
    ${field('Data','date',d.date,'date',`required ${t?.recurringTransactionId?'readonly':''}`)}</div>
    ${t?.recurringTransactionId?'<p class="hint">A data original desta ocorrência é protegida. Para registrar o pagamento em outro dia, use “Mais opções”.</p>':''}
    <p class="entry-note" id="entry-note" role="status" hidden></p>
    <details id="cash-status" class="entry-more" ${special?'open':''}><summary>Mais opções ${icon('down',18)}</summary><div class="form-grid">
      ${selectField('Situação','status',[['completed','Pago / recebido'],['pending','Pendente'],...(t?[['cancelled','Cancelado']]:[])].map(([v,l])=>`<option value="${v}" ${selected(v,status)}>${l}</option>`).join(''))}
      ${field('Data de pagamento / recebimento','settledAt',d.settledAt||d.date,'date')}</div>
      <p class="hint">Lançamentos pendentes ou cancelados não alteram o saldo.</p></details>
    ${formFooter('Salvar')}</form>`,{onSubmit:form=>{
      const amount=moneyInput(form.get('amount'));
      if(amount<=0)throw new Error('O valor deve ser maior que zero.');
      const type=form.get('type'),[kind,...rest]=form.get('payWith').split(':'),chosen=rest.join(':');
      const cardId=type==='expense'&&kind==='card'?chosen:'',accountId=cardId?state.cards.find(c=>c.id===cardId).accountId:chosen;
      const toAccountId=type==='transfer'?form.get('toAccountId'):'';
      if(type==='transfer'&&(!toAccountId||toAccountId===accountId))throw new Error('Escolha uma conta de destino diferente da origem.');
      const nextStatus=cardId?'completed':form.get('status'),category=cat(form.get('categoryId'));
      const description=form.get('description').trim()||(type==='transfer'?'Transferência':category.id&&category.id!=='other'?category.name:type==='income'?'Entrada':'Gasto');
      const item={...t,id:t?.id||uid(),amount,type,status:nextStatus,description,date:form.get('date'),categoryId:form.get('categoryId'),accountId,toAccountId,cardId,hidden:t?.hidden||false,source:t?.source||'manual'};
      if(cardId){item.installmentCount=Number(form.get('installmentCount'));delete item.settledAt;}
      else {delete item.installmentCount;item.settledAt=nextStatus==='completed'?form.get('settledAt'):null;if(nextStatus==='completed'&&!item.settledAt)throw new Error('Informe a data de pagamento ou recebimento em “Mais opções”.');}
      if(t)assertPurchaseEditable(state,t.id);
      assertPurchaseAllowed(state,item);
      commit(s=>{if(t)s.transactions[s.transactions.findIndex(x=>x.id===t.id)]=item;else s.transactions.push(item);},'Lançamento salvo.');
      closeModal();
    }});
  const form=$('#transaction-form'),el=form.elements;
  let payWith=d.cardId?'card:'+d.cardId:'account:'+d.accountId,toAccount=d.toAccountId||'';
  // A data de pagamento acompanha a data do lançamento até ser alterada à mão.
  let settledLinked=!t||(d.settledAt||d.date)===d.date,statusAuto=!t;
  const optionList=(items,value)=>[...items].sort((x,y)=>x.label.localeCompare(y.label,'pt-BR',{sensitivity:'base',numeric:true})).map(x=>`<option value="${e(x.value)}" ${selected(x.value,value)}>${e(x.label)}</option>`).join('');
  const refresh=()=>{
    const credit=el.type.value==='expense'&&el.payWith.value.startsWith('card:');
    $('#purchase-installments').hidden=!credit;el.installmentCount.disabled=!credit;
    $('#cash-status').hidden=credit;
    $('#bank-card-hint').hidden=!credit||!state.cards.find(c=>'card:'+c.id===el.payWith.value)?.openFinance;
    if(settledLinked)el.settledAt.value=el.date.value;
    const future=!credit&&el.date.value>today;
    if(statusAuto)el.status.value=future?'pending':'completed';
    el.settledAt.disabled=credit||el.status.value!=='completed';
    $('#entry-note').hidden=!(future&&statusAuto);
    $('#entry-note').textContent=future&&statusAuto?'Data futura: será salvo como pendente e só muda o saldo quando você registrar o pagamento.':'';
  };
  const destinations=()=>{
    const origin=el.payWith.value.slice('account:'.length),items=state.accounts.filter(a=>a.id!==origin).map(a=>({value:a.id,label:a.name,icon:icon('bank')}));
    if(!items.some(x=>x.value===toAccount))toAccount=items.length===1?items[0].value:'';
    el.toAccountId.innerHTML='<option value="">Escolha uma conta</option>'+optionList(items,toAccount);
    quickPicks(form,'toAccountId',items,{more:'Outras'});
    if(!toAccount&&items.length<=6)el.toAccountId.closest('.field').hidden=true;
  };
  const setType=()=>{
    const type=el.type.value,rows=recent.filter(x=>x.type===type);
    $('#entry-category').hidden=type==='transfer';$('#transfer-destination').hidden=type!=='transfer';el.toAccountId.disabled=type!=='transfer';
    $('#entry-pay-label').textContent={expense:'Paguei com',income:'Recebi em',transfer:'De'}[type];
    quickPicks(form,'categoryId',byUse(state.categories.map(c=>({value:c.id,label:c.name,icon:categoryIcon(c)})),x=>x.categoryId,rows).sort((x,y)=>Number(y.value===d.categoryId&&Boolean(t))-Number(x.value===d.categoryId&&Boolean(t))));
    const sources=[...state.accounts.map(a=>({value:'account:'+a.id,label:a.name,icon:icon('bank')})),...(type==='expense'?state.cards.filter(usableCard).map(c=>({value:'card:'+c.id,label:c.name,icon:icon('card')})):[])];
    if(!sources.some(x=>x.value===payWith))payWith='account:'+(state.cards.find(c=>'card:'+c.id===payWith)?.accountId||state.accounts[0].id);
    el.payWith.innerHTML=optionList(sources,payWith);
    quickPicks(form,'payWith',byUse(sources,x=>x.cardId?'card:'+x.cardId:'account:'+x.accountId,rows),{more:'Outras'});
    if(type==='transfer')destinations();
    refresh();
  };
  form.addEventListener('change',ev=>{
    const name=ev.target.name;
    if(name==='type'){setType();return;}
    if(name==='payWith'){payWith=el.payWith.value;if(el.type.value==='transfer')destinations();}
    if(name==='toAccountId')toAccount=el.toAccountId.value;
    if(name==='settledAt')settledLinked=false;
    if(name==='status')statusAuto=false;
    refresh();
  });
  setType();
  if(t)form.insertAdjacentHTML('afterend',transactionTools(t));
  queueMicrotask(()=>el.amount?.focus());
}
// Linha que abre para mostrar detalhes e ações; usada nas três telas de Contas fixas.
function fixedItem({iconHtml,name,details,amount,unit='',positive=false,muted=false,progress=null,over=false,alert='',note='',actions}){
  return `<div class="fixed-item ${muted?'is-muted':''}"><div class="fixed-main"><span class="category-icon">${iconHtml}</span><span class="statement-text"><strong>${e(name)}</strong><small>${e(details)}${alert?`<span class="negative">${details?' · ':''}${e(alert)}</span>`:''}</small>${progress===null?'':`<span class="progress ${over?'over':''}" aria-hidden="true"><i style="width:${progress}%"></i></span>`}</span><span class="fixed-amount ${positive?'positive':''}">${currency(amount)}${unit?`<small>${e(unit)}</small>`:''}</span></div><div class="fixed-more">${note?`<p>${note}</p>`:''}<div class="fixed-actions">${actions}</div></div></div>`;
}
function fixedTotals(items){return `<section class="statement-totals" aria-label="Resumo">${items.map(([label,value,cls=''])=>`<div><span>${label}</span><strong class="${cls}">${value}</strong></div>`).join('')}</section>`;}
function renderInstallments() {
  const items=[...state.installments,...creditInstallmentPlans(state),...importedInstallmentPlans(state,localDate())],summary=installmentSummary(items);
  const row=item=>{
    const total=item.totalAmount??item.amount*item.count,paid=item.paidAmount??item.amount*item.paid,done=item.paid>=item.count;
    const id=`data-id="${e(item.id)}"`,source=item.cardId?state.cards.find(c=>c.id===item.cardId)?.name:acct(item.accountId).name;
    return fixedItem({iconHtml:categoryIcon(cat(item.categoryId)),name:item.name,details:`${item.paid} de ${item.count} pagas · ${source}`,amount:item.amount,unit:'por parcela',muted:done,progress:total?paid/total*100:0,
      note:`${done?'Concluído.':`Falta ${currency(total-paid)}`} de ${currency(total)}. ${item.imported?'Atualiza sozinho pelo banco. Parcelas que ele ainda não enviou são estimadas.':item.cardId?'Atualiza sozinho quando você registra o pagamento da fatura.':'Controle manual: não cria lançamento nem mexe no saldo.'}`.replace('Concluído. de ','Concluído. Total de '),
      actions:(done?'':item.cardId?button('Ver próxima fatura','plan-invoice','card','btn small',`data-id="${e(item.cardId)}" data-month="${e(item.nextMonth)}"`):button('Marcar próxima como paga','pay-installment','check','btn small',id))+button('Editar',item.cardId?'transaction':'installment','edit','btn small',id)});
  };
  const open=items.filter(i=>i.paid<i.count),done=items.filter(i=>i.paid>=i.count);
  return `${pageHeader('Parcelamentos','',items.length?button('Adicionar parcelamento','installment','plus','btn'):'')}
    ${items.length?fixedTotals([['Por mês',currency(summary.monthly)],['Falta pagar',currency(summary.remaining)],['Já pago',currency(summary.paid),'positive']]):''}
    ${summary.total?`<div class="fixed-progress"><span>${currency(summary.paid)} de ${currency(summary.total)} em andamento</span><strong>${Math.round(summary.paid/summary.total*100)}% pago</strong><div class="progress large" aria-hidden="true"><i style="width:${summary.paid/summary.total*100}%"></i></div></div>`:''}
    ${open.length?`<section class="panel fixed-panel" aria-label="Em andamento">${open.map(row).join('')}</section>`:items.length?'<p class="muted">Nenhum parcelamento em andamento.</p>':empty('Nenhum parcelamento','Compras parceladas no cartão aparecem aqui sozinhas. Você também pode cadastrar outras.','installment','Adicionar parcelamento')}
    ${done.length?`<details class="fixed-done"><summary>Concluídos (${done.length})${icon('down',18)}</summary><section class="panel fixed-panel">${done.map(row).join('')}</section></details>`:''}
    <p class="hint">Comprou parcelado no cartão? Nos cartões do Open Finance ela aparece quando o banco enviar. Nos outros, use “Novo lançamento” e informe as parcelas.</p>`;
}
function installmentModal(id=''){const item=state.installments.find(x=>x.id===id);openModal(item?'Editar parcelamento':'Nova compra parcelada',`<form>${field('Descrição da compra','name',item?.name||'','text','required maxlength="100"')}<div class="form-grid">${field('Valor de cada parcela (R$)','amount',item?String(item.amount/100).replace('.',','):'','text','required inputmode="decimal"')}${field('Total de parcelas','count',item?.count||12,'number','min="1" max="600" required')}${field('Parcelas já pagas','paid',item?.paid||0,'number','min="0" max="600" required')}${selectField('Conta','accountId',options(state.accounts,item?.accountId||state.accounts[0]?.id))}${selectField('Categoria','categoryId',options(state.categories,item?.categoryId||'shopping'))}</div>${formFooter()}</form>`,{onSubmit:f=>{const amount=moneyInput(f.get('amount')),count=Number(f.get('count')),paid=Number(f.get('paid'));if(amount<=0||!Number.isInteger(count)||count<1||count>600||!Number.isInteger(paid)||paid<0||paid>count)throw new Error('Revise o valor e a quantidade de parcelas.');const next={...item,id:item?.id||uid(),name:f.get('name').trim(),amount,count,paid,accountId:f.get('accountId'),categoryId:f.get('categoryId'),hidden:false};commit(s=>{if(item)s.installments[s.installments.findIndex(x=>x.id===id)]=next;else s.installments.push(next);},'Parcelamento atualizado.');closeModal();}});}
function renderSubscriptions(){
  const active=state.subscriptions.filter(x=>x.active),total=active.reduce((n,x)=>n+(x.cycle==='year'?Math.round(x.amount/12):x.amount),0);
  const row=x=>{
    const id=`data-id="${e(x.id)}"`,linked=(state.recurrences||[]).some(rule=>rule.subscriptionId===x.id);
    return fixedItem({iconHtml:`<span aria-hidden="true">${e(x.name.slice(0,1).toUpperCase())}</span>`,name:x.name,details:`${x.active?'Próxima em '+dateLabel(x.nextDate):'Pausada'} · ${acct(x.accountId).name}`,amount:x.amount,unit:x.cycle==='year'?'por ano':'por mês',muted:!x.active,
      note:linked?'Ligada a uma recorrência: os lançamentos são gerados na aba Recorrências.':'',
      actions:button('Editar','subscription','edit','btn small',id)+button(x.active?'Pausar':'Ativar','toggle-subscription',x.active?'close':'check','btn small',id)+recurrenceUI.subscriptionButtons(x.id)});
  };
  const list=[...state.subscriptions].sort((x,y)=>Number(y.active)-Number(x.active)||String(x.nextDate).localeCompare(String(y.nextDate)));
  return `${pageHeader('Assinaturas','',list.length?button('Adicionar assinatura','subscription','plus','btn'):'')}
    ${list.length?fixedTotals([['Por mês',currency(total)],['Por ano',currency(total*12)],['Média por serviço',currency(active.length?Math.round(total/active.length):0)]]):''}
    ${list.length?`<p class="hint">${active.length} ativa(s) de ${list.length}. Os lançamentos automáticos ficam em <a href="#/recurrences">Recorrências</a>.</p>`:''}
    ${list.length?`<section class="panel fixed-panel" aria-label="Suas assinaturas">${list.map(row).join('')}</section>`:empty('Nenhuma assinatura cadastrada','Cadastre streaming, academia e outros serviços para ver quanto custam.','subscription','Adicionar assinatura')}
    <details id="subscription-calendar" class="fixed-done" ${subscriptionCalendarOpen?'open':''}><summary>${icon('calendar')}Calendário de cobranças${icon('down',18)}</summary>${subscriptionCalendarUI.renderCalendar()}</details>`;
}
function subscriptionModal(id=''){if(recurrenceUI.editLinkedSubscription(id))return;const x=state.subscriptions.find(x=>x.id===id);openModal(x?'Editar assinatura':'Nova assinatura',`<form>${field('Nome do serviço','name',x?.name||'','text','required maxlength="100"')}<div class="form-grid">${field('Valor (R$)','amount',x?String(x.amount/100).replace('.',','):'','text','required inputmode="decimal"')}${selectField('Frequência','cycle',`<option value="month" ${selected(x?.cycle,'month')}>Mensal</option><option value="year" ${selected(x?.cycle,'year')}>Anual</option>`)}${field('Próxima cobrança','nextDate',x?.nextDate||localDate(),'date','required')}${selectField('Conta','accountId',options(state.accounts,x?.accountId||state.accounts[0]?.id))}</div>${formFooter()}</form>`,{onSubmit:f=>{const amount=moneyInput(f.get('amount'));if(amount<=0)throw new Error('Informe um valor maior que zero.');const next={id:x?.id||uid(),name:f.get('name').trim(),amount,cycle:f.get('cycle'),nextDate:f.get('nextDate'),accountId:f.get('accountId'),categoryId:x?.categoryId||'digital',active:x?.active??true};commit(s=>{if(x)s.subscriptions[s.subscriptions.findIndex(y=>y.id===id)]=next;else s.subscriptions.push(next);},'Assinatura salva.');closeModal();}});}
function renderCategories(){
  const report=financialReport(state,month,{account,basis:'consumption'}),total=report.summary.expense;
  const loose={...uncategorizedOption(state),budget:0,total:total-report.categories.reduce((s,c)=>s+c.total,0),loose:true};
  const all=[...report.categories,...(loose.total?[loose]:[])].sort((a,b)=>b.total-a.total),chosen=all.find(c=>c.id===summaryCategory),cats=chosen?[chosen]:all,budget=report.categories.reduce((s,c)=>s+c.budget,0);
  const over=cats.filter(c=>c.budget&&c.total>c.budget),used=cats.filter(c=>c.total||c.budget||chosen),idle=cats.filter(c=>!used.includes(c));
  const row=c=>{
    const id=`data-id="${e(c.id)}"`,isOver=Boolean(c.budget&&c.total>c.budget);
    return fixedItem({iconHtml:categoryIcon(c),name:c.name,details:c.loose?'Escolha uma categoria em cada lançamento':!c.budget?'Sem limite':isOver?`Limite de ${currency(c.budget)}`:`Restam ${currency(c.budget-c.total)} de ${currency(c.budget)}`,alert:isOver?`${currency(c.total-c.budget)} acima`:'',
      amount:c.total,unit:`${percentOf(c.total,total)} dos gastos`,muted:!c.total,progress:c.budget?Math.max(0,Math.min(100,c.total/c.budget*100)):null,over:isOver,
      actions:button('Ver gastos','category-filter','list','btn small',id)+(c.loose?'':button(c.budget?'Editar':'Definir limite','category','edit','btn small',`${id} aria-label="Editar categoria e limite de ${e(c.name)}"`)+button('Excluir','delete-category','trash','btn small',`${id} aria-label="Excluir categoria ${e(c.name)}"`))});
  };
  return `${pageHeader('Orçamento','',periodControl()+button('Nova categoria','category','plus','btn'))}
    <section class="home-filters" aria-label="Filtros do Orçamento">${selectField('Conta','account-filter','<option value="">Todas as contas</option>'+options(state.accounts,account),'id="account-filter"')}${categoryPicker(all,chosen?.id||'')}</section>
    ${fixedTotals([['Gastos',currency(total)],['Limites',currency(budget)],[budget-total<0?'Passou':'Resta',currency(Math.abs(budget-total)),budget-total<0?'negative':'positive']])}
    ${over.length?`<p class="fixed-ok is-alert">${icon('due',18)} ${over.length===1?e(over[0].name)+' passou do limite.':`${over.length} categorias passaram do limite.`}</p>`:''}
    ${used.length?`<section class="panel fixed-panel" aria-label="Gastos por categoria">${used.map(row).join('')}</section>`:'<p class="muted">Nenhum gasto neste mês.</p>'}
    ${idle.length?`<h3 class="fixed-title">Sem gastos e sem limite (${idle.length})</h3><section class="panel fixed-panel">${idle.map(row).join('')}</section>`:''}
    <p class="hint">Conta tudo o que está lançado no mês, inclusive pendentes e datas futuras. No Início, as saídas do mês atual vão só até hoje.</p>`;
}
function deleteCategoryModal(id){
  const category=state.categories.find(item=>item.id===id);
  if(!category)return;
  const references=[
    ...state.transactions.filter(item=>item.categoryId===id),
    ...state.installments.filter(item=>item.categoryId===id),
    ...state.subscriptions.filter(item=>item.categoryId===id),
    ...state.recurrences.filter(item=>item.categoryId===id),
    ...state.agents.filter(item=>item.categoryId===id)
  ].length;
  const replacements=state.categories.filter(item=>item.id!==id);
  if(!replacements.length)throw new Error('Mantenha pelo menos uma categoria para substituir a categoria excluída.');
  openModal('Excluir categoria',`<p>Excluir <strong>${e(category.name)}</strong>?${references?` ${references} registro(s) usam esta categoria e serão transferidos para outra.`:' Não há registros vinculados.'}</p><form>${selectField('Transferir registros para','replacementId',options(replacements,replacements[0].id))}<p class="hint">Os valores e demais dados financeiros permanecem intactos.</p>${formFooter('Excluir categoria')}</form>`,{onSubmit:form=>{
    const replacementId=form.get('replacementId');
    if(!state.categories.some(item=>item.id===replacementId&&item.id!==id))throw new Error('Escolha uma categoria válida.');
    commit(next=>{
      for(const collection of ['transactions','installments','subscriptions','recurrences','agents']){
        for(const item of next[collection])if(item.categoryId===id)item.categoryId=replacementId;
      }
      next.categories=next.categories.filter(item=>item.id!==id);
      if(filters.category===id)filters.category='';
      if(summaryCategory===id)summaryCategory='';
    },'Categoria excluída e registros transferidos.');
    closeModal();
    render();
  }});
}
const categoryIcons=[['🍽️','Alimentação'],['🛒','Mercado'],['🏠','Moradia'],['🚗','Transporte'],['🛍️','Compras'],['❤️','Saúde'],['💊','Remédios'],['💪','Academia'],['📚','Livros'],['🎓','Estudos'],['💻','Digital'],['🌐','Internet'],['⚡','Energia'],['🎮','Jogos'],['🎬','Filmes'],['🎵','Música'],['☕','Café'],['✈️','Viagem'],['🐾','Animais'],['👕','Roupas'],['🎁','Presentes'],['👶','Bebê'],['🧾','Contas'],['💵','Dinheiro'],['🐷','Poupança'],['◌','Outros']];
function categoryModal(id=''){
  const c=state.categories.find(x=>x.id===id),current=c?.icon||'◌',look=value=>categoryIconName(value)||value;
  const known=categoryIcons.find(([value])=>value===current)||categoryIcons.find(([value])=>look(value)===look(current));
  // O emoji já salvo continua sendo o valor gravado se a escolha não mudar.
  const choices=known?categoryIcons.map(x=>x===known?[current,x[1]]:x):[[current,'Ícone atual'],...categoryIcons];
  openModal(c?'Editar categoria':'Nova categoria',`<form class="entry-form">${field('Nome','name',c?.name||'','text','required maxlength="80"')}
    ${field('Limite por mês','budget',c?String(c.budget/100).replace('.',','):'0','text','required inputmode="decimal"')}<p class="hint">Deixe zero para não ter limite.</p>
    <fieldset class="icon-picks"><legend>Ícone</legend>${choices.map(([value,label])=>`<label title="${label}"><input type="radio" name="icon" value="${e(value)}" aria-label="${label}" ${value===current?'checked':''}><span>${categoryIcon({icon:value})}</span></label>`).join('')}</fieldset>
    ${field('Ou use um emoji seu (opcional)','customIcon','','text','maxlength="12"')}
    ${formFooter()}</form>`,{onSubmit:f=>{
      const budget=moneyInput(f.get('budget'));if(budget<0)throw new Error('O limite não pode ser negativo.');
      const name=f.get('name').trim();if(!name)throw new Error('Informe o nome.');
      const item={...c,id:c?.id||uid(),name,icon:f.get('customIcon').trim()||f.get('icon').trim(),budget,keywords:c?.keywords||[]};
      commit(s=>{if(c)s.categories[s.categories.findIndex(x=>x.id===id)]=item;else s.categories.push(item);},'Categoria salva.');closeModal();
    }});
}
const invoiceStatusLabels={open:'Aberta',closed:'Fechada',overdue:'Atrasada',paid:'Paga',partial:'Parcialmente paga',
  'awaiting-statement':'Aguardando fatura da instituição',unavailable:'Sem fatura disponível'};
const invoiceValueLabel = invoice => !invoice.imported?'Total da fatura':invoice.statementTotal!==null?'Total informado pela instituição':'Total calculado pelos lançamentos';
const isPartial=invoice=>invoice.paidAmount>0&&invoice.remainingAmount>0;
const invoiceLabel=invoice=>isPartial(invoice)?invoiceStatusLabels.partial:invoiceStatusLabels[invoice.status];
const moment=value=>new Date(value).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'}).replace(',',' às');
function bankUpdateNote(card){
  if(!card.openFinance)return '';
  const source=state.openFinance?.sources?.find(item=>item.id===card.openFinance.item);
  const trouble=['LOGIN_ERROR','OUTDATED','USER_AUTHORIZATION_EXPIRED','ITEM_UNAVAILABLE'].includes(source?.status);
  return `<div class="bank-note ${trouble?'is-alert':''}">${icon(trouble?'due':'repeat',18)}<div><strong>${trouble?'A conexão com o banco precisa de atenção':'Atualiza sozinha pelo banco'}</strong><small>${trouble?'O pagamento só aparece aqui quando a conexão voltar.':'Pague no app do banco. Não precisa registrar aqui.'}${source?.importedAt?` Última atualização: ${e(moment(source.importedAt))}.`:''}</small></div>${button('Ver conexão','open-banks','','btn small')}</div>`;
}
function paymentProgress(invoice){
  if(!isPartial(invoice))return invoice.imported&&invoice.status==='paid'&&invoice.bankPayments?.some(item=>item.inferred)?'<small>Pagamento encontrado no extrato do banco</small>':'';
  return `<div class="invoice-partial"><div class="progress large" role="img" aria-label="${Math.round(invoice.paidAmount/invoice.total*100)}% da fatura paga"><i style="width:${invoice.paidAmount/invoice.total*100}%"></i></div><div><span>Pago <strong>${currency(invoice.paidAmount)}</strong></span><span>Falta <strong>${currency(invoice.remainingAmount)}</strong></span></div></div>`;
}
function unlinkedNote(invoice){
  if(!invoice.remainingAmount||!invoice.unlinkedPayments?.length)return '';
  const [payment]=invoice.unlinkedPayments;
  return `<p class="invoice-warning">${icon('due',18)}<span>O banco mostra um pagamento de ${currency(payment.amount)} em ${dateLabel(payment.date)}, mas não dá para ter certeza de qual fatura é. Por isso esta ainda não consta como paga.</span></p>`;
}
function renderPendingInvoices(title,invoices,total) {
  if(!invoices.length)return '';
  return `<section class="panel home-invoices" aria-label="${e(title)}">
    <div class="card-heading"><h3>${e(title)}</h3><strong>${currency(total)}</strong></div>
    ${invoices.map(invoice=>`<button class="home-row" data-action="invoice-details" data-id="${e(invoice.cardId)}" data-month="${e(invoice.month)}"><span class="invoice-identity">${institutionUI.badge(state.cards.find(card=>card.id===invoice.cardId),'card')}<span>${e(invoice.name)}<small class="${isPartial(invoice)?'partial':invoice.status==='overdue'?'negative':''}">${invoiceLabel(invoice)} · ${invoice.dueDate<localDate()?'venceu':'vence'} ${dateLabel(invoice.dueDate)}${isPartial(invoice)?` · pago ${currency(invoice.paidAmount)}`:''}</small></span></span><strong>${currency(invoice.remainingAmount)}</strong>${icon('chevron',18)}</button>`).join('')}
  </section>`;
}
function invoiceStatusLine(invoice){
  if(!invoice.imported&&!invoice.items.length&&!invoice.total)return '<span class="invoice-status is-empty">Sem compras nesta fatura</span>';
  const paidOn=invoice.paymentDate||invoice.payment?.date;
  const date=invoice.status==='paid'?(paidOn?' em '+dateLabel(paidOn):''):invoice.dueDate?` · ${invoice.dueDate<localDate()?'venceu':'vence'} ${dateLabel(invoice.dueDate)}`:'';
  return `<span class="invoice-status is-${isPartial(invoice)?'partial':e(invoice.status)}">${icon(invoice.status==='paid'?'check':'due',18)}${e(invoiceLabel(invoice)+date)}</span>`;
}
function renderCards() {
  const due=summaryFor(state,month).invoiceTotal;
  return `${pageHeader('Cartões','',periodControl()+(state.cards.length?button('Adicionar cartão','card','plus','btn'):''))}
    ${state.cards.length>1?`<div class="cards-total"><span>Falta pagar em ${e(monthName(month))}</span><strong>${currency(due)}</strong></div>`:''}
    <div class="cards-grid">${state.cards.map(card=>{
      const invoice=invoiceFor(state,card,month,localDate()),limit=cardCommitment(state,card),id=`data-id="${e(card.id)}"`;
      const payable=invoice.remainingAmount>0&&invoice.configured,needsCycle=invoice.remainingAmount>0&&!card.openFinance&&!invoice.configured,percent=card.limit&&limit.used!=null?Math.min(100,limit.used/card.limit*100):0;
      return `<section class="panel credit-card-panel" aria-label="${e(card.name)}">
        <div class="visual-card" style="${institutionUI.colors(institutionIdentity(card.institutionId))}">${institutionUI.badge(card,'card',{name:card.name})}</div>
        <div class="card-body">
          <div class="invoice"><span>Fatura de ${e(monthName(month))}</span><strong>${invoice.status==='unavailable'?'—':currency(invoice.total)}</strong>${invoiceStatusLine(invoice)}
            ${paymentProgress(invoice)}
            <small>${[invoice.configured?`Compras de ${dateLabel(invoice.startDate)} até antes de ${dateLabel(invoice.closingDate)}`:invoice.imported&&invoice.status!=='unavailable'?invoiceValueLabel(invoice):'',invoice.items.length?`${invoice.items.length} ${invoice.items.length===1?'compra ou parcela':'compras ou parcelas'}`:''].filter(Boolean).join(' · ')}</small></div>
          ${unlinkedNote(invoice)}${bankUpdateNote(card)}
          <div class="card-main-actions">${payable?button('Registrar pagamento','invoice-pay','check','btn primary',id):needsCycle?button('Informar fechamento para pagar','card','calendar','btn primary',id):''}${button('Ver fatura','invoice-details','receipt','btn',id)}</div>
          <div class="card-limit"><div><span>${limit.available==null?'Limite disponível não informado':`<strong>${currency(limit.available)}</strong> disponível`}</span>${card.limit==null?'':`<span>de ${currency(card.limit)}</span>`}</div>
            ${card.limit&&limit.used!=null?`<div class="progress large ${limit.overLimit?'over':''}" role="img" aria-label="${percent.toFixed(0)}% do limite em uso"><i style="width:${percent}%"></i></div>`:''}
            ${limit.used==null?'':`<small>${currency(limit.used)} em uso, somando as parcelas futuras${limit.overLimit?`. Passou do limite em ${currency(limit.overLimit)}`:''}</small>`}</div>
          <div class="card-minor-actions">${button('Nova compra','card-purchase','plus','btn small',id)}${button('Ver lançamentos','card-transactions','list','btn small',id)}${button('Editar','card','edit','btn small',id)}</div>
        </div>
      </section>`;
    }).join('')||empty('Nenhum cartão cadastrado','Cadastre um cartão para acompanhar compras e limites.','card','Adicionar cartão')}</div>
    ${state.cards.some(card=>!card.openFinance)?'<p class="hint">Nos cartões cadastrados à mão, registrar um pagamento só atualiza o seu controle. O pagamento no banco é feito por você.</p>':''}`;
}
function invoiceDetails(id,reference=month) {
  const card=state.cards.find(c=>c.id===id),invoice=invoiceFor(state,card,reference,localDate());
  const candidates=invoice.imported||invoice.status==='paid'?[]:csvCardCorrectionCandidates(state,card,reference);
  const step=(delta,label)=>`<button type="button" class="icon-btn" data-action="invoice-details" data-id="${e(id)}" data-month="${e(addMonth(reference,delta))}" aria-label="${label}">${icon('chevron')}</button>`;
  openModal('Fatura · '+card.name,`<div class="invoice-month">${step(-1,'Fatura anterior')}<span>${institutionUI.badge(card,'card')}<strong>${e(monthName(reference))}</strong></span>${step(1,'Próxima fatura')}</div>
    <div class="invoice"><strong>${invoice.status==='unavailable'?'—':currency(invoice.total)}</strong>${invoiceStatusLine(invoice)}
    ${invoice.status==='unavailable'?'':`<small>${invoiceValueLabel(invoice)}${invoice.closingDate?' · fechamento '+dateLabel(invoice.closingDate):''}</small>
    ${invoice.imported&&invoice.statementTotal===null?'<small>O banco ainda não fechou esta fatura. O pagamento aparece depois do fechamento.</small>':paymentProgress(invoice)}`}</div>
    ${unlinkedNote(invoice)}${bankUpdateNote(card)}
    ${invoice.remainingAmount>0&&!card.openFinance?invoice.configured?button('Registrar pagamento','invoice-pay','check','btn primary full',`data-id="${e(id)}" data-month="${e(reference)}"`):button('Informar fechamento para pagar','card','calendar','btn primary full',`data-id="${e(id)}"`):''}
    ${invoice.bankPayments?.length?`<h3>Pagamentos feitos no banco</h3>${invoice.bankPayments.map(payment=>`<div class="payment-row"><span><strong>${currency(payment.amount)}</strong><small>${payment.date?dateLabel(payment.date):'Data não informada'} · ${payment.inferred?'encontrado no extrato do banco':'informado na fatura'}</small></span></div>`).join('')}`:''}
    ${invoice.payments.length?`<h3>Pagamentos</h3>${invoice.payments.map(payment=>`<div class="payment-row ${payment.cancelledAt?'is-cancelled':''}"><span><strong>${currency(payment.amount)}</strong><small>${dateLabel(payment.date)} · ${e(acct(payment.accountId).name)}${payment.cancelledAt?` · cancelado em ${dateLabel(payment.cancelledAt)}`:''}</small></span>${payment.cancelledAt?'':`<span class="payment-actions">${button('Editar','invoice-payment-edit','','btn small',`data-id="${e(payment.id)}"`)}${button('Cancelar pagamento','invoice-payment-cancel','','btn small',`data-id="${e(payment.id)}"`)}</span>`}</div>`).join('')}`:''}
    <h3>Compras${invoice.items.length?` (${invoice.items.length})`:''}</h3>
    <ul class="statement-list">${invoice.items.map(item=>{
      const details=[cat(item.categoryId).name,item.manual?'lançada à mão':'',item.count>1?`parcela ${item.index+1}/${item.count}`:'',item.purchaseDate?'compra em '+dateLabel(item.purchaseDate):'',item.postedDate?'lançada em '+dateLabel(item.postedDate):'',item.cycleBasis==='card-cycle'?'ciclo calculado':item.cycleBasis==='provider-forecast'?'ciclo previsto pela instituição':''].filter(Boolean).join(' · ');
      return `<li class="statement-item"><button class="statement-row" data-action="transaction" data-id="${e(item.transactionId)}"><span class="category-icon">${categoryIcon(cat(item.categoryId))}</span><span class="statement-text"><strong>${e(item.description)}</strong><small>${e(details)}</small></span><span class="statement-amount">${currency(item.amount)}</span></button></li>`;
    }).join('')||'<li class="muted">Nenhuma compra nesta fatura.</li>'}</ul>
    ${invoice.outsideItems?.length?`<h3>Lançadas à mão, fora da fatura do banco (${invoice.outsideItems.length})</h3><p class="hint">O banco fechou a fatura sem estas compras, então elas não somam. Se alguma já veio com outro nome ou valor, abra e concilie. Se ficou para a próxima, mude a data.</p><ul class="statement-list">${invoice.outsideItems.map(item=>`<li class="statement-item"><button class="statement-row" data-action="transaction" data-id="${e(item.transactionId)}"><span class="category-icon">${categoryIcon(cat(item.categoryId))}</span><span class="statement-text"><strong>${e(item.description)}</strong><small>compra em ${dateLabel(item.purchaseDate)}</small></span><span class="statement-amount">${currency(item.amount)}</span></button></li>`).join('')}</ul>`:''}
    ${candidates.length?'<button class="btn full" type="button" id="link-imported-purchases">Vincular despesas importadas</button>':''}`);
  $('#link-imported-purchases')?.addEventListener('click',()=>linkImportedPurchases(card,reference,candidates));
}
function linkImportedPurchases(card,reference,candidates){
  let reviewed=null;
  openModal('Vincular despesas importadas',`<form id="link-imported-form">
    <p><strong>${e(card.name)} · ${e(monthName(reference))}</strong></p>
    <p>Selecione apenas lançamentos que constam na fatura do cartão. Os registros serão movidos do extrato da conta para a fatura.</p>
    <div class="correction-list">${candidates.map(row=>`<label class="correction-item"><input type="checkbox" name="transactionId" value="${e(row.id)}"><span><strong>${e(row.description)}</strong><small>${dateLabel(row.date)} · ${e(cat(row.categoryId).name)} · ${currency(row.amount)}</small></span></label>`).join('')}</div>
    <div id="link-imported-preview" role="status"></div>
    ${formFooter('Revisar vínculo')}
  </form>`,{wide:true,onSubmit:async data=>{
    if(!reviewed){
      const plan=planCsvCardCorrection(state,{ids:data.getAll('transactionId'),cardId:card.id,month:reference});
      reviewed={snapshot:state,plan};
      $('#link-imported-preview').innerHTML=`<div class="notice">${plan.count} lançamento(s) serão movidos para a fatura.</div>
        <p>Saldo da conta ${e(acct(card.accountId).name)}: ${currency(plan.accountBefore)} → <strong>${currency(plan.accountAfter)}</strong></p>
        <p>Saldo a pagar na fatura: ${currency(plan.invoiceBefore.remainingAmount)} → <strong>${currency(plan.invoiceAfter.remainingAmount)}</strong></p>`;
      $('#link-imported-form [type="submit"]').textContent='Confirmar vínculo';
      return;
    }
    if(state!==reviewed.snapshot)throw new Error('Os dados mudaram. Feche e abra a fatura para revisar novamente.');
    const {plan}=reviewed;
    await commitConfirmed(next=>{next.transactions=plan.transactions;},`${plan.count} lançamento(s) vinculados à fatura.`);
  }});
  const form=$('#link-imported-form');
  form.addEventListener('change',()=>{
    reviewed=null;
    $('#link-imported-preview').replaceChildren();
    form.querySelector('.form-error')?.remove();
    form.querySelector('[type="submit"]').textContent='Revisar vínculo';
  });
}
function invoicePaymentModal(id,reference=month,payment) {
  const card=state.cards.find(c=>c.id===id),invoice=invoiceFor(state,card,reference);
  if(!payment&&(!invoice.remainingAmount||!invoice.configured))return toast('A fatura precisa ter saldo e fechamento configurado.');
  const paymentId=payment?.id||uid();
  const amount=payment?.amount??invoice.remainingAmount;
  openModal(payment?'Editar pagamento de fatura':'Registrar pagamento de fatura',`<div class="invoice-detail-summary"><div><span class="eyebrow">${e(card.name)} · ${e(monthName(reference))}</span><strong>Saldo ${currency(invoice.remainingAmount)}</strong></div></div>
    <form>${selectField('Conta de pagamento','accountId',options(state.accounts,payment?.accountId||card.accountId))}
    ${field('Data do pagamento','date',payment?.date||localDate(),'date','required')}
    ${field('Valor pago','amount',String(amount/100).replace('.',','),'text','required')}
    ${payment?'':'<label class="check-label"><input type="checkbox" required> Confirmo o registro deste pagamento no meu controle financeiro.</label>'}
    ${formFooter(payment?'Salvar pagamento':'Registrar pagamento')}</form>`,{onSubmit:form=>{
      const data={accountId:form.get('accountId'),date:form.get('date'),amount:moneyInput(form.get('amount'))};
      return payment
        ?commitConfirmed(s=>editInvoicePayment(s,paymentId,data),'Pagamento atualizado.')
        :commitConfirmed(s=>registerInvoicePayment(s,{...data,cardId:id,month:reference,id:paymentId}),'Pagamento registrado.');
    }});
}
function invoicePaymentCancelModal(id) {
  const payment=state.invoicePayments.find(item=>item.id===id);
  openModal('Cancelar pagamento de fatura',`<form><p>O cancelamento de ${currency(payment.amount)} devolve o valor ao saldo de ${e(acct(payment.accountId).name)} e recalcula o saldo da fatura.</p>${formFooter('Cancelar pagamento')}</form>`,{
    onSubmit:()=>commitConfirmed(s=>cancelInvoicePayment(s,id,localDate()),'Pagamento cancelado.'),
  });
}
function renameImported(list, record){
  const canSetCycle=list==='cards';
  const dayAttrs='maxlength="2" pattern="(?:[1-9]|[12][0-9]|3[01])" inputmode="numeric"';
  openModal('Editar registro Open Finance',`<form>${field('Nome local','name',record.name,'text','required maxlength="80"')}
    ${canSetCycle?`<div class="form-grid">${field('Dia do fechamento','closingDay',record.closingDay??'','text',dayAttrs)}
    ${field('Dia do vencimento','dueDay',record.dueDay??'','text',dayAttrs)}</div><p class="hint">Na próxima sincronização, compras sem ciclo informado usam estes dias. Limpe os dois campos para voltar aos dias informados pela instituição.</p>`:''}${formFooter()}</form>`,{
    onSubmit:form=>commitConfirmed(next=>{
      const name=form.get('name').trim();
      if(!name)throw new Error('Informe o nome.');
      const target=next[list].find(row=>row.id===record.id);
      if(canSetCycle){
        const closingDay=Number(form.get('closingDay')),dueDay=Number(form.get('dueDay'));
        if(Boolean(closingDay)!==Boolean(dueDay))throw new Error('Informe os dois dias do ciclo ou deixe ambos em branco.');
        target.openFinance.cycle=closingDay&&dueDay?{closingDay,dueDay}:null;
        target.closingDay=closingDay||null;
        target.dueDay=dueDay||null;
      }
      target.name=name;
    },'Registro atualizado.'),
  });
}
function cardModal(id='') {
  const card=state.cards.find(c=>c.id===id);
  if(card?.openFinance){renameImported('cards',card);return;}
  openModal(card?'Editar cartão':'Novo cartão',`<form>
    ${field('Nome do cartão','name',card?.name||'','text','required maxlength="80"')}
    ${institutionUI.picker(card,'card')}
    <div class="form-grid">
    ${field('Limite total (R$)','limit',card?String(card.limit/100).replace('.',','):'','text','required inputmode="decimal"')}
    ${field('Dia do fechamento','closingDay',card?.closingDay||'','text','required maxlength="2" pattern="(?:[1-9]|[12][0-9]|3[01])" title="Informe um dia de 1 a 31"')}
    ${field('Dia do vencimento','dueDay',card?.dueDay||10,'text','required maxlength="2" pattern="(?:[1-9]|[12][0-9]|3[01])" title="Informe um dia de 1 a 31"')}
    ${selectField('Conta vinculada','accountId',options(state.accounts,card?.accountId||state.accounts[0]?.id))}</div>
    <p class="hint">Compra no dia do fechamento entra na próxima fatura. O mês da fatura é o do vencimento. Em meses curtos, o dia é ajustado para o último dia existente.</p>${formFooter()}</form>`,{onSubmit:form=>{
      const limit=moneyInput(form.get('limit'));
      if(limit<0)throw new Error('O limite não pode ser negativo.');
      const next={...card,id:card?.id||uid(),name:form.get('name').trim(),limit,closingDay:Number(form.get('closingDay')),dueDay:Number(form.get('dueDay')),accountId:form.get('accountId'),institutionId:form.get('institutionId')||null,color:card?.color||'#7962bf'};
      delete next.last4;
      if(![next.closingDay,next.dueDay].every(day=>Number.isInteger(day)&&day>=1&&day<=31))throw new Error('Informe fechamento e vencimento entre 1 e 31.');
      if(card&&(state.invoicePayments||[]).some(p=>p.cardId===card.id&&!p.cancelledAt)&&(next.closingDay!==card.closingDay||next.dueDay!==card.dueDay||next.accountId!==card.accountId))throw new Error('Este cartão tem pagamentos de fatura ativos. Alterar seu ciclo ou conta exige uma migração de histórico e está protegido nesta etapa.');
      if(card&&next.accountId!==card.accountId&&state.transactions.some(t=>t.cardId===card.id))throw new Error('O cartão já possui compras. Preserve a conta vinculada.');
      commit(s=>{if(card)s.cards[s.cards.findIndex(c=>c.id===id)]=next;else s.cards.push(next);},'Cartão salvo.');
      closeModal();
    }});
}
function renderAccounts(){
  const connected=state.accounts.some(a=>a.openFinance);
  const connections=state.openFinance?.sources?.length||0;
  return `${pageHeader('Contas','',state.accounts.length?button('Adicionar conta','account','plus','btn'):'')}
    <section class="panel home-balance accounts-total"><span>Saldo total</span><strong>${currency(state.accounts.reduce((s,a)=>s+accountBalance(state,a.id),0))}</strong><small>${state.accounts.length} conta(s) · ${connections} conexão(ões) com banco</small></section>
    ${state.accounts.length?`<section class="panel fixed-panel" aria-label="Suas contas">${state.accounts.map(a=>{const id=`data-id="${e(a.id)}"`,balance=accountBalance(state,a.id);return `<div class="account-card"><div class="account-main">${institutionUI.badge(a)}<span class="statement-text"><strong>${e(a.name)}</strong><small>${e(a.type)}${a.openFinance?' · conectada ao banco':''}</small></span><span class="statement-amount ${balance<0?'negative':''}">${currency(balance)}</span></div>${a.openFinance?.investedBalance>0?`<p class="muted">Aplicado automaticamente: ${currency(a.openFinance.investedBalance)}, fora deste saldo</p>`:''}<div class="fixed-actions">${button('Ver extrato','account-transactions','list','btn small',id)}${button('Editar','account','edit','btn small',id)}</div></div>`;}).join('')}</section>`:empty('Nenhuma conta cadastrada','Cadastre seu banco ou carteira para acompanhar o saldo.','account','Adicionar conta')}
    <p class="hint">O saldo é o valor inicial da conta mais o que entrou e menos o que saiu.${connected?' Contas conectadas mostram o saldo informado pelo banco. ':''}</p>${connected?button('Ver conexão com bancos','open-banks','repeat','btn'):''}`;
}
function accountModal(id=''){const a=state.accounts.find(x=>x.id===id);if(a?.openFinance){renameImported('accounts',a);return;}openModal(a?'Editar conta':'Adicionar conta',`<form>${field('Nome da conta','name',a?.name||'','text','required maxlength="80"')}${institutionUI.picker(a,'wallet')}<div class="form-grid">${selectField('Tipo','type',['Conta corrente','Poupança','Dinheiro'].map(t=>`<option ${selected(a?.type,t)}>${t}</option>`).join(''))}${field('Saldo inicial','openingBalance',a?String(a.openingBalance/100).replace('.',','):'0','text','required inputmode="decimal"')}</div><p class="hint">Quanto havia na conta antes do primeiro lançamento registrado aqui.</p>${formFooter()}</form>`,{onSubmit:f=>{const item={id:a?.id||uid(),name:f.get('name').trim(),type:f.get('type'),openingBalance:moneyInput(f.get('openingBalance')),institutionId:f.get('institutionId')||null,color:a?.color||'#7cbfda'};commit(s=>{if(a)s.accounts[s.accounts.findIndex(x=>x.id===id)]=item;else s.accounts.push(item);},'Conta salva.');closeModal();}});}
function renderChat(){return maxChat.render();}
function sendMessage(text){return maxChat.send(text);}
function renderInvestments(){
  const total=state.investments.reduce((s,x)=>s+x.amount,0),list=[...state.investments].sort((x,y)=>y.amount-x.amount);
  return `${pageHeader('Investimentos','',list.length?button('Registrar investimento','investment','plus','btn'):'')}
    ${list.length?`<section class="panel home-balance accounts-total"><span>Total investido</span><strong>${currency(total)}</strong><small>${list.length} ${list.length===1?'posição registrada':'posições registradas'}</small></section>
    <section class="panel fixed-panel" aria-label="Seus investimentos">${list.map(i=>`<div class="account-card"><div class="account-main"><span class="category-icon">${icon('chart')}</span><span class="statement-text"><strong>${e(i.name)}</strong><small>${e(i.kind)} · ${total?(i.amount/total*100).toFixed(1).replace('.',','):0}% do total</small></span><span class="statement-amount">${currency(i.amount)}</span></div><div class="fixed-actions">${button('Atualizar valor','investment','edit','btn small',`data-id="${e(i.id)}"`)}</div></div>`).join('')}</section>`:empty('Nenhum investimento registrado','Registre o que você tem investido e atualize o valor quando quiser.','investment','Registrar investimento')}
    <p class="hint">Os investimentos não entram no saldo das contas.</p>`;
}
function investmentModal(id=''){const x=state.investments.find(i=>i.id===id);if(x?.openFinance){renameImported('investments',x);return;}openModal(x?'Atualizar investimento':'Registrar investimento',`<form>${field('Nome','name',x?.name||'','text','required maxlength="100"')}${selectField('Classe','kind',['Renda fixa','Renda variável','Fundos','Outros'].map(k=>`<option ${selected(x?.kind,k)}>${k}</option>`).join(''))}${field('Valor atual (R$)','amount',x?String(x.amount/100).replace('.',','):'','text','required inputmode="decimal"')}${formFooter()}</form>`,{onSubmit:f=>{const amount=moneyInput(f.get('amount'));if(amount<0)throw new Error('O valor não pode ser negativo.');const item={id:x?.id||uid(),name:f.get('name').trim(),kind:f.get('kind'),amount};commit(s=>{if(x)s.investments[s.investments.findIndex(i=>i.id===id)]=item;else s.investments.push(item);},'Investimento atualizado.');closeModal();}});}
const settingsOpen=new Set(['banks']);
document.addEventListener('toggle',ev=>{const id=ev.target.dataset?.settingsGroup;if(id&&ev.target.isConnected)settingsOpen[ev.target.open?'add':'delete'](id);},true);
function settingsGroup(id,ico,title,summary,body){return body?`<details class="settings-group" data-settings-group="${id}" ${settingsOpen.has(id)?'open':''}><summary><span class="category-icon">${icon(ico,18)}</span><span class="statement-text"><strong>${title}</strong><small>${e(summary)}</small></span>${icon('down',18)}</summary><div class="settings-body">${body}</div></details>`:'';}
function renderSettings(){
  const p=state.profile,surface=p.surface==='light'?'light':'dark',color=p.customColor||'#79e6b4';
  const palette=p.palette==='custom'||Object.hasOwn(palettes,p.palette||'')?p.palette:'green';
  const amount=value=>((value||0)/100).toFixed(2).replace('.',','),colorName=id=>id==='custom'?'Outra cor':palettes[id].name.replace(' · padrão','');
  const connections=state.openFinance?.sources?.length||0;
  return `${pageHeader('Configurações','')}<install-app></install-app><section class="panel settings-list" aria-label="Opções">
    ${settingsGroup('profile','user','Perfil e metas',p.name,`<form id="profile-form" class="entry-form">${field('Como quer ser chamado?','name',p.name,'text','required maxlength="80"')}${field('Salário por mês','salary',amount(p.salary))}<p class="hint">Só sugere o valor ao programar seu salário. Não altera o saldo.</p>${field('Quanto quer economizar por mês','monthlyGoal',amount(p.monthlyGoal),'text','required')}${field('Limite de gastos por mês','monthlyBudget',amount(p.monthlyBudget),'text','required')}<p class="hint">Você recebe avisos em 80% e em 100%. Deixe zero para não ter limite. Os limites das categorias são à parte.</p><button class="btn primary" type="submit">Salvar perfil</button></form>`)}
    ${settingsGroup('appearance','palette','Aparência',`${surface==='light'?'Claro':'Escuro'} · ${colorName(palette)}`,`<form id="appearance-form" class="entry-form"><fieldset class="entry-types surface-types"><legend class="sr-only">Fundo</legend>${[['dark','Escuro'],['light','Claro']].map(([value,label])=>`<label><input type="radio" name="surface" value="${value}" ${surface===value?'checked':''}><span>${label}</span></label>`).join('')}</fieldset><fieldset class="color-picks"><legend class="sr-only">Cor</legend>${[...Object.keys(palettes),'custom'].map(id=>`<label><input type="radio" name="palette" value="${id}" ${palette===id?'checked':''}><span><i style="background:${id==='custom'?e(color):palettes[id].accent}"></i>${colorName(id)}</span></label>`).join('')}</fieldset><div class="custom-color-field" ${palette==='custom'?'':'hidden'}><label for="custom-color">Sua cor</label><div><input id="custom-color" type="color" value="${e(color)}" aria-label="Escolher cor personalizada"><input id="custom-color-hex" aria-label="Código da cor" type="text" value="${e(color)}" maxlength="7" spellcheck="false"></div></div></form>`)}
    ${settingsGroup('notifications','bell','Avisos no celular',notifications.summary(),notifications.settings())}
    ${settingsGroup('banks','bank','Conexão com bancos',connections?`${connections} ${connections===1?'conexão':'conexões'}`:'Open Finance',openFinanceUI.panel())}
    ${settingsGroup('data','download','Backup e histórico','Guardar, restaurar e exportar',`<p>Seus registros ficam salvos na sua conta. O backup é uma cópia extra e pode conter informações pessoais: guarde em local seguro.</p><div class="settings-buttons">${button('Baixar backup','backup','download')}${button('Restaurar backup','restore','upload')}${button('Exportar transações do mês','export-csv','receipt')}${button('Histórico de alterações','activity','history')}${button('Gerenciar recorrências','recurrences','repeat')}${corruptedBackup?button('Recuperar arquivo anterior','recover-backup','download'):''}</div>`)}
    ${settingsGroup('restart','trash','Recomeçar','Trocar todos os dados',`<p>As duas opções substituem todos os seus registros. Baixe um backup antes. Você ainda confirma na próxima tela.</p><div class="settings-buttons">${button('Começar com dados vazios','reset-empty','','btn')}${button('Restaurar dados de exemplo','reset-demo','','btn')}</div>`)}
    ${settingsGroup('about','tool','Sobre esta versão','O que o app faz',`<ul class="settings-notes"><li>Contas, cartões e lançamentos feitos à mão</li><li>Bancos conectados pelo Open Finance, com atualização diária</li><li>Extratos em CSV e backup em JSON</li><li>Max, avisos no celular e recorrências com confirmação</li></ul><p>O app não faz pagamentos nem transferências no seu banco.</p>`)}
  </section><div class="settings-exit">${button('Sair da conta','logout','logout')}</div>`;
}
function download(name,text,mime){const blob=new Blob([text],{type:mime}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
function backup(){download(`financas-do-max-${localDate()}.json`,JSON.stringify(state,null,2),'application/json');toast('Backup exportado.');}
function correctImportedModal(){
  const rows=state.transactions.filter(t=>canCorrectCsvType(state,t)&&t.date.startsWith(month)&&(!account||t.accountId===account));
  if(!rows.length)return toast('Nenhum lançamento importado que possa ser corrigido neste mês e conta.');
  openModal('Corrigir lançamentos importados',`<p>Selecione apenas os registros com o tipo errado em ${e(monthName(month))}${account?' · '+e(acct(account).name):' · todas as contas'}. A próxima etapa mostra o efeito no saldo antes de salvar.</p><form id="correct-imported-form">${selectField('Alterar selecionados para','newType','<option value="expense" selected>Despesa</option><option value="income">Receita</option>')}<button type="button" class="btn" id="select-imported-income">Selecionar receitas deste filtro</button><div class="correction-list">${rows.map(t=>`<label class="correction-item"><input type="checkbox" name="transactionId" value="${e(t.id)}"><span><strong>${e(t.description)}</strong><small>${dateLabel(t.date)} · ${e(acct(t.accountId).name)} · ${t.type==='income'?'Receita':'Despesa'} · ${currency(t.amount)}</small></span></label>`).join('')}</div><div id="correction-preview" role="status"></div>${formFooter('Revisar alteração')}</form>`,{wide:true});
  const form=$('#correct-imported-form'),submit=form.querySelector('[type="submit"]');let reviewed=false;
  const reset=()=>{reviewed=false;$('#correction-preview').innerHTML='';submit.textContent='Revisar alteração';};
  form.addEventListener('change',reset);
  $('#select-imported-income').addEventListener('click',()=>{for(const input of form.querySelectorAll('[name="transactionId"]'))input.checked=rows.find(t=>t.id===input.value).type==='income';reset();});
  form.addEventListener('submit',event=>{event.preventDefault();try{
    const data=new FormData(form),ids=data.getAll('transactionId'),type=data.get('newType');
    const plan=planCsvTypeCorrection(state,ids,type);
    if(!reviewed){$('#correction-preview').innerHTML=`<div class="notice">${plan.count} lançamento(s) passarão para ${type==='expense'?'Despesa':'Receita'}. Os mesmos registros serão corrigidos, sem criar cópias.</div>${plan.accounts.map(a=>`<p>${e(a.name)}: ${currency(a.before)} → <strong>${currency(a.after)}</strong></p>`).join('')}`;reviewed=true;submit.textContent='Confirmar correção';return;}
    commit(current=>{const fresh=planCsvTypeCorrection(current,ids,type);current.transactions=fresh.transactions;},`${plan.count} lançamento(s) importado(s) corrigido(s).`);closeModal();
  }catch(error){toast(error.message);}});
}
function importModal(){
  const destinationOptions=(state.cards.length?'<option value="" selected disabled>Escolha o destino</option>':'')+
    '<option value="account">Extrato da conta</option>'+options(state.cards.filter(card=>!card.openFinance).map(card=>({...card,id:'card:'+card.id,name:'Fatura · '+card.name})), '');
  openModal('Importar extrato CSV', `<p class="muted">O arquivo é analisado somente neste navegador. Revise os registros e o impacto no saldo antes de confirmar.</p>
    <div class="notice">Escolha a fatura do cartão para registrar compras no crédito. Use Extrato da conta para movimentações da conta.</div>
    <form id="import-form">
      ${selectField('Destino da importação','importCardId',destinationOptions,'required')}${selectField('Conta de destino','accountId',options(state.accounts,account||state.accounts[0]?.id))}${field('Mês de vencimento da fatura','invoiceMonth',month,'month')}${selectField('Tipo dos lançamentos','importType','<option value="expense" selected>Despesa</option><option value="income">Receita</option><option value="auto">Usar o tipo do arquivo</option>')}<p class="hint">Escolha Despesa para compras e contas a pagar, ou Receita para dinheiro que entrou. No modo automático, valores positivos sem tipo são receitas. Faturas de cartão aceitam apenas despesas.</p>
      <label class="file-drop">${icon('upload',28)}<strong>Escolha seu extrato CSV</strong><span>Até 5 MB / 10.000 registros · datas AAAA-MM-DD ou DD/MM/AAAA</span><input type="file" name="file" accept=".csv,text/csv" required aria-label="Arquivo CSV"></label>
      <p id="csv-import-error" class="form-error" role="alert"></p><div id="import-preview"></div>
      <div class="form-footer">${button('Baixar modelo','csv-template','download','btn','type="button"')}<button type="submit" class="btn primary">Analisar extrato</button></div>
    </form>`, {wide:true});
  $('#modal-root .modal').classList.add('csv-import-modal');
  const form=$('#import-form'), previewNode=$('#import-preview'), errorNode=$('#csv-import-error'), submit=form.querySelector('button[type="submit"]');
  const selectedCardId=()=>form.elements.importCardId.value.startsWith('card:')?form.elements.importCardId.value.slice(5):'';
  let records=null, preview=null, selected=new Set(), previewPage=0;
  const pageSize=50;const selectedValue=(value,match)=>value===match?'selected':'';
  const reset=()=>{records=null;preview=null;selected.clear();previewPage=0;previewNode.innerHTML='';errorNode.textContent='';submit.textContent='Analisar extrato';submit.disabled=false;};
  const summaryMarkup=()=> {
    const summary=csvSelectionSummary(preview,selected);
    const destination=preview.cardId
      ? 'Fatura · '+state.cards.find(card=>card.id===preview.cardId).name+' · '+monthName(preview.invoiceMonth)
      : 'Extrato da conta · '+acct(preview.accountId).name;
    submit.textContent=`Confirmar importação (${summary.count})`;submit.disabled=!summary.count;
    return `<p><strong>${e(destination)}</strong></p><div class="csv-summary" role="status"><span>Saldo registrado antes<strong>${currency(summary.balanceBefore)}</strong></span><span>Entradas selecionadas<strong>${currency(summary.income)}</strong></span><span>${preview.cardId?'Compras selecionadas':'Saídas selecionadas'}<strong>${currency(summary.expense)}</strong></span><span>Saldo após importação<strong>${currency(summary.balanceAfter)}</strong></span></div><p class="hint">${summary.count} registro(s) selecionado(s). ${records?.skippedPayments||0} pagamento(s) de fatura ignorado(s). ${preview.duplicateCount} possível(is) duplicata(s) ignorada(s).</p>`;
  };
  const renderSummary=()=>{$('#csv-summary').innerHTML=summaryMarkup();};
  const renderPreview=()=> {
    const pages=Math.ceil(preview.rows.length/pageSize), start=previewPage*pageSize;
    previewNode.innerHTML=`<div id="csv-summary">${summaryMarkup()}</div>
      <div class="csv-review-actions"><button type="button" class="btn small" data-csv-select="all">Selecionar novos</button><button type="button" class="btn small" data-csv-select="none">Limpar seleção</button></div>
      <div class="csv-table-scroll"><table class="csv-review-table"><caption>Prévia do extrato: nenhum lançamento foi salvo</caption><thead><tr><th scope="col">Importar</th><th scope="col">Data / descrição</th><th scope="col">Categoria</th><th scope="col">Tipo</th><th scope="col">Valor</th><th scope="col">Situação</th></tr></thead><tbody>${preview.rows.slice(start,start+pageSize).map(row=>`<tr class="${row.duplicate?'csv-duplicate':''}"><td><input type="checkbox" data-csv-row="${row.index}" aria-label="Importar registro ${row.index+1}: ${e(row.description)}" ${selected.has(row.index)?'checked':''} ${row.duplicate?'disabled':''}></td><td><small>${e(row.date.split('-').reverse().join('/'))}</small><strong>${e(row.description)}</strong></td><td data-label="Categoria"><select data-csv-category="${row.index}" aria-label="Categoria de ${e(row.description)}">${options(state.categories,row.categoryId)}</select></td><td data-label="Tipo"><select data-csv-type="${row.index}" aria-label="Tipo de ${e(row.description)}" ${preview.cardId?'disabled':''}><option value="expense" ${selectedValue(row.type,'expense')}>Despesa</option><option value="income" ${selectedValue(row.type,'income')}>Receita</option></select></td><td data-label="Valor">${row.type==='expense'?'−':'+'}${currency(row.amount)}</td><td>${row.duplicate?'Possível duplicata':'Novo'}</td></tr>`).join('')}</tbody></table></div>
      <div class="csv-review-actions"><button type="button" class="btn small" data-csv-page="-1" ${previewPage===0?'disabled':''}>Anterior</button><span class="hint">Página ${previewPage+1} de ${pages} · ${preview.rows.length} registros</span><button type="button" class="btn small" data-csv-page="1" ${previewPage===pages-1?'disabled':''}>Próxima</button></div>
      <p class="hint">Duplicatas usam data, descrição, valor, tipo e conta. Se uma repetição for legítima, cadastre-a manualmente. Revise o tipo e a categoria de cada lançamento antes de confirmar.</p>`;
  };
  form.addEventListener('change',ev=>{
    if(ev.target.matches('[name="importCardId"]')){const card=state.cards.find(c=>c.id===selectedCardId());if(card){form.elements.accountId.value=card.accountId;form.elements.importType.value='expense';}form.elements.importType.disabled=!!card;}
    if(ev.target.matches('[name="file"],[name="accountId"],[name="importCardId"],[name="invoiceMonth"],[name="importType"]'))reset();
    if(ev.target.matches('[data-csv-category]')){const index=Number(ev.target.dataset.csvCategory),category=state.categories.find(c=>c.id===ev.target.value);if(category){records[index].categoryName=category.name;preview.rows[index].categoryId=category.id;}}
    if(ev.target.matches('[data-csv-type]')){const index=Number(ev.target.dataset.csvType);records[index].type=ev.target.value;preview=previewCsvImport(state,records,form.elements.accountId.value,selectedCardId(),form.elements.invoiceMonth.value);selected=new Set([...selected].filter(i=>!preview.rows[i].duplicate));renderPreview();}
    if(ev.target.matches('[data-csv-row]')){
      const index=Number(ev.target.dataset.csvRow);
      if(ev.target.checked)selected.add(index);else selected.delete(index);
      renderSummary();
    }
  });
  form.addEventListener('click',ev=>{
    const choose=ev.target.closest('[data-csv-select]'), move=ev.target.closest('[data-csv-page]');
    if(choose&&preview){selected=choose.dataset.csvSelect==='all'?new Set(preview.rows.filter(row=>!row.duplicate).map(row=>row.index)):new Set();renderPreview();}
    if(move&&preview){previewPage=Math.max(0,Math.min(Math.ceil(preview.rows.length/pageSize)-1,previewPage+Number(move.dataset.csvPage)));renderPreview();}
  });
  form.addEventListener('submit',async ev=>{
    ev.preventDefault();errorNode.textContent='';submit.disabled=true;
    try{
      if(!form.elements.importCardId.value)throw new Error('Escolha onde importar o CSV.');
      const accountId=form.elements.accountId.value, cardId=selectedCardId(), invoiceMonth=form.elements.invoiceMonth.value;
      if(!preview){
        const file=form.elements.file.files[0];
        if(!file)throw new Error('Selecione um arquivo CSV.');
        if(file.size>5_000_000)throw new Error('O arquivo deve ter até 5 MB.');
        for(const name of ['file','accountId','importCardId','invoiceMonth','importType'])form.elements[name].disabled=true;
        const parsed=applyCsvType(parseCSV(await file.text(),{cardInvoice:!!cardId}),cardId?'expense':form.elements.importType.value);
        if(!form.isConnected)return;
        const next=previewCsvImport(state,parsed,accountId,cardId,invoiceMonth);
        records=parsed;preview=next;selected=new Set(next.rows.filter(row=>!row.duplicate).map(row=>row.index));
        renderPreview();$('#csv-summary')?.scrollIntoView({block:'nearest'});
      }else{
        let result;
        commit(current=>{result=buildCsvImport(current,records,accountId,selected,uid,cardId,invoiceMonth);current.transactions.push(...result.transactions);});
        closeModal();toast(`${result.transactions.length} registros importados. ${result.duplicateCount} possíveis duplicatas ignoradas.`);
      }
    }catch(error){errorNode.textContent=error.message;}
    finally{for(const name of ['file','accountId','importCardId','invoiceMonth'])form.elements[name].disabled=false;form.elements.importType.disabled=!!selectedCardId();submit.disabled=preview?!csvSelectionSummary(preview,selected).count:false;}
  });
}
function restoreModal(){openModal('Restaurar backup',`<p class="muted">O backup substituirá os dados atuais após a validação. Exporte uma cópia primeiro.</p><form id="restore-form"><label class="file-drop">${icon('upload',28)}<strong>Selecione um backup JSON</strong><input type="file" name="file" accept=".json,application/json" required aria-label="Backup JSON"></label><div id="restore-error" role="alert" class="form-error"></div><label class="check-label"><input type="checkbox" name="confirm" required> Confirmo a substituição dos dados deste navegador.</label>${formFooter('Restaurar')}</form>`);const form=$('#restore-form');form.addEventListener('submit',async ev=>{ev.preventDefault();try{const file=form.elements.file.files[0];if(!file||file.size>10_000_000)throw new Error('Selecione um backup de até 10 MB.');const restored=validateState(JSON.parse(await file.text()));await persistState(restored).catch(error=>{remoteReady=false;throw error;});state=restored;corruptedBackup=null;account='';overviewCardId='';summaryAccount='';filters={search:'',category:'',kind:'',hidden:false,sort:'newest',day:'',status:'',basis:'consumption'};closeModal();render();toast('Backup restaurado.');}catch(err){$('#restore-error').textContent=err.message;}});}
function resetModal(demo){openModal(demo?'Restaurar demonstração':'Começar com dados vazios',`<p class="muted">Você está prestes a substituir todos os registros desta aplicação. Exporte um backup para manter uma cópia.</p>${button('Exportar backup antes','backup','download')}<form><label class="check-label"><input type="checkbox" name="confirm" required> Confirmo que posso substituir os dados atuais.</label>${formFooter('Substituir dados')}</form>`,{onSubmit:async()=>{const next=seedState();if(!demo){next.accounts=[{id:'wallet',name:'Minha carteira',type:'Dinheiro',color:'#72dbb0',openingBalance:0}];for(const key of ['transactions','cards','installments','subscriptions','investments','messages'])next[key]=[];next.profile=state.profile;next.agents=[];}await persistState(next).catch(error=>{remoteReady=false;throw error;});state=next;account='';overviewCardId='';summaryAccount='';filters={search:'',category:'',kind:'',hidden:false,sort:'newest',day:''};corruptedBackup=null;closeModal();go('overview');toast('Seu espaço foi atualizado.');}});}
function render(){applyPalette(state.profile.palette||'green',state.profile.surface||'dark',state.profile.customColor||'');document.body.classList.toggle('menu-is-open',menuOpen);const renderers={overview:renderOverview,transactions:renderTransactions,installments:renderInstallments,subscriptions:renderSubscriptions,recurrences:recurrenceUI.renderRecurrences,activity:operationsUI.renderActivity,categories:renderCategories,goals:goalsUI.renderGoals,cards:renderCards,accounts:renderAccounts,chat:renderChat,investments:renderInvestments,settings:renderSettings,notifications:()=>pageHeader('Avisos','Contas, faturas, orçamento e metas que merecem atenção.')+notifications.alerts()+'<section class="panel push-panel"><h3>Avisos no celular</h3>'+notifications.settings()+'</section>'};$('#app').innerHTML=shell(renderers[section()]());document.title=`${screens[section()][0]} · Finanças do Max`;bindControls();maxChat.bind();}
document.addEventListener('click',ev=>{for(const menu of document.querySelectorAll('.more-menu[open]'))if(!menu.contains(ev.target)||ev.target.closest('[data-action]'))menu.open=false;});
function bindControls(){$('#subscription-calendar')?.addEventListener('toggle',ev=>{if(ev.target.id==='subscription-calendar')subscriptionCalendarOpen=ev.target.open;});$('#statement-filters')?.addEventListener('toggle',ev=>{statementFiltersOpen=ev.target.open;});notifications.bind();goalsUI.bind();applyInputMasks($('#app'));sortSelectOptions($('#app'));mountThemeControls();recurrenceUI.bindControls();const changes={'summary-account':v=>{summaryAccount=v;overviewCardId='';},'overview-card':v=>{overviewCardId=v;},'summary-category':v=>{summaryCategory=v;},'report-basis':v=>{reportBasis=v;},'transaction-card-filter':v=>{filters.cardId=v;filters.summary=false;filters.hiddenOnly=false;filters.basis='consumption';page=1;},'transaction-basis':v=>{filters.basis=v;page=1;},'status-filter':v=>{filters.status=v;page=1;},'month-filter':v=>{month=v;filters.hiddenOnly=false;filters.day='';page=1;},'account-filter':v=>{account=v;filters.cardId='';page=1;},'category-filter':v=>{filters.category=v;page=1;},'origin-filter':v=>{filters.origin=v;page=1;},'sort-filter':v=>{filters.sort=v;page=1;}};for(const [id,fn]of Object.entries(changes))$('#'+id)?.addEventListener('change',ev=>{if(id==='month-filter'&&!/^\d{4}-\d{2}$/.test(ev.target.value))return;fn(ev.target.value);render();if(id!=='month-filter')$('#'+id)?.focus({preventScroll:true});});$('#hidden-filter')?.addEventListener('change',ev=>{filters.hidden=ev.target.checked;if(!filters.hidden)filters.hiddenOnly=false;page=1;render();});$('#search')?.addEventListener('input',ev=>{filters.search=ev.target.value;page=1;const pos=ev.target.selectionStart;render();$('#search')?.focus();$('#search')?.setSelectionRange(pos,pos);});$('#chat-form')?.addEventListener('submit',ev=>{ev.preventDefault();try{sendMessage(new FormData(ev.target).get('message'));}catch(err){toast(err.message);}});$('#chat-input')?.addEventListener('keydown',ev=>{if(ev.key==='Enter'&&!ev.shiftKey){ev.preventDefault();$('#chat-form').requestSubmit();}});$('#profile-form')?.addEventListener('submit',ev=>{ev.preventDefault();try{const f=new FormData(ev.target),goal=moneyInput(f.get('monthlyGoal')),salary=moneyInput(f.get('salary')||'0');if(salary<0)throw new Error('O salário não pode ser negativo.');if(goal<0)throw new Error('A meta não pode ser negativa.');const name=f.get('name').trim();if(!name)throw new Error('Informe como quer ser chamado.');commit(s=>{s.profile.name=name;s.profile.monthlyGoal=goal;s.profile.salary=salary;const budget=moneyInput(f.get('monthlyBudget')||'0');if(budget<0)throw new Error('O limite mensal não pode ser negativo.');s.profile.monthlyBudget=budget;},'Perfil salvo.');}catch(err){toast(err.message);}});}
document.addEventListener('click',ev=>{const target=ev.target.closest('[data-action]');if(!target||target.disabled)return;const {action,id,day,question}=target.dataset;if(menuOpen&&target.closest('.sidebar')){menuOpen=false;$('.sidebar')?.classList.remove('mobile-open');$('.sidebar-scrim')?.remove();document.body.classList.remove('menu-is-open');$('.mobile-bottom-nav [data-action=menu]')?.setAttribute('aria-expanded','false');}try{const actions={...goalsUI.actions(target.dataset),recurrence:()=>recurrenceUI.recurrenceModal(id),'generate-recurrences':()=>recurrenceUI.generationModal(),'toggle-recurrence':()=>recurrenceUI.toggleRecurrence(id),'subscription-recurrence':()=>recurrenceUI.recurrenceModal('',id),'recurrence-transactions':()=>showTransactionsForRule(id),'subscription-calendar-mode':()=>subscriptionCalendarUI.selectMode(target.dataset.mode),'subscription-calendar-day':()=>subscriptionCalendarUI.selectDay(target.dataset.date),'subscription-calendar-prev':()=>subscriptionCalendarUI.move(-1),'subscription-calendar-next':()=>subscriptionCalendarUI.move(1),'transaction-settle':()=>operationsUI.operationModal(id,'settle'),'transaction-cancel':()=>operationsUI.operationModal(id,'cancel'),'transaction-restore':()=>operationsUI.operationModal(id,'restore'),'transaction-subscription':()=>operationsUI.markSubscriptionModal(id),'audit-prev':()=>operationsUI.moveHistory(-1),'audit-next':()=>operationsUI.moveHistory(1),transactions:()=>go('transactions'),'open-banks':()=>{settingsOpen.add('banks');go('settings');setTimeout(()=>$('[data-settings-group=banks]')?.scrollIntoView({block:'start'}),50);},reconcile:()=>reconcileModal(id),'reconcile-confirm':()=>saveOnce(target,s=>reconcileTransactions(s,id,target.dataset.bank),'Conciliado. O valor conta uma vez só.'),'reconcile-dismiss':()=>saveOnce(target,s=>dismissSuggestion(s,id,target.dataset.bank),'Certo, são gastos diferentes.'),'reconcile-undo':()=>saveOnce(target,s=>undoReconciliation(s,id),'Conciliação desfeita.'),'clear-summary':()=>{summaryAccount='';overviewCardId='';summaryCategory='';render();},'summary-transactions':()=>{account=summaryAccount;filters={search:'',category:id,kind:'expense',hidden:false,sort:'newest',day:'',status:'',basis:'consumption',summary:true,cardId:overviewCardId};page=1;go('transactions');},'show-hidden':()=>{account=section()==='overview'?(state.cards.find(c=>c.id===overviewCardId)?.accountId||summaryAccount):account;filters={search:'',category:'',kind:'',hidden:true,hiddenOnly:true,sort:'newest',day:'',status:'',basis:'consumption'};page=1;go('transactions');},'plan-invoice':()=>{month=target.dataset.month;go('cards');},'clear-special-view':()=>{filters.summary=false;filters.hiddenOnly=false;filters.cardId='';filters.hidden=false;render();},'invoice-details':()=>invoiceDetails(id,target.dataset.month),'invoice-pay':()=>invoicePaymentModal(id,target.dataset.month),'invoice-payment-edit':()=>{const payment=state.invoicePayments.find(item=>item.id===id);invoicePaymentModal(payment.cardId,payment.month,payment);},'invoice-payment-cancel':()=>invoicePaymentCancelModal(id),'card-purchase':()=>transactionModal('',id),transaction:()=>transactionModal(id),installment:()=>installmentModal(id),subscription:()=>subscriptionModal(id),category:()=>categoryModal(id),card:()=>cardModal(id),account:()=>accountModal(id),'correct-imported':()=>correctImportedModal(),investment:()=>investmentModal(id),'close-modal':closeModal,'close-menu':()=>{menuOpen=false;render();},menu:()=>{menuOpen=!menuOpen;render();},'prev-month':()=>{filters.hiddenOnly=false;month=shiftMonth(month,-1);page=1;filters.day='';render();},'next-month':()=>{filters.hiddenOnly=false;month=shiftMonth(month,1);page=1;filters.day='';render();},'category-filter':()=>goCategory(id),'delete-category':()=>deleteCategoryModal(id),'day-filter':()=>{filters.cardId=overviewCardId;filters.basis=reportBasis;filters.day=day;filters.category='';page=1;go('transactions');},'kind-filter':()=>{filters.kind=id||'';page=1;render();$(`[data-action=kind-filter][data-id="${filters.kind}"]`)?.focus();},'drop-filter':()=>dropStatementFilter(id),'clear-filters':()=>{account='';filters={search:'',category:'',kind:'',hidden:false,sort:filters.sort,day:'',status:'',basis:'consumption'};page=1;render();$('#search')?.focus();},'prev-page':()=>{page--;render();},'next-page':()=>{page++;render();},'hide-transaction':()=>visibilityModal(id),'pay-installment':()=>commit(s=>{const i=s.installments.find(x=>x.id===id);i.paid=Math.min(i.count,i.paid+1);},'Parcela marcada como paga. Nenhum dinheiro foi movimentado.'),'toggle-subscription':()=>recurrenceUI.toggleSubscription(id),alerts:()=>go('notifications'),ask:()=>maxChat.ask(question),import:importModal,backup,restore:restoreModal,'reset-empty':()=>resetModal(false),'reset-demo':()=>resetModal(true),'export-csv':()=>download(`transacoes-${month}.csv`,csvExport(section()==='transactions'?filteredTransactions():monthlyRows(state,month,{account}),state),'text/csv;charset=utf-8'),'csv-template':()=>download('modelo-extrato.csv','\uFEFFdata;descricao;valor;tipo;categoria\r\n'+localDate()+';Mercado da semana;-125,50;despesa;Supermercado\r\n'+localDate()+';Pagamento recebido;1500,00;receita;Outros','text/csv;charset=utf-8'),'recover-backup':()=>download('armazenamento-anterior.json',corruptedBackup||'','application/json'),'account-transactions':()=>{account=id;filters={search:'',category:'',kind:'',hidden:false,sort:'newest',day:'',status:'',basis:'consumption'};page=1;go('transactions');},'card-transactions':()=>{account='';filters={search:'',category:'',kind:'',hidden:false,sort:'newest',day:'',status:'',basis:'consumption',cardId:id};page=1;go('transactions');},'transaction-delete':()=>operationsUI.deleteModal(id),'transaction-category':()=>changeCategoryModal(id)};if(actions[action])actions[action]();else if(routes.has(action))go(action);}catch(err){toast(err.message);}});
document.addEventListener('keydown',ev=>{if(ev.key==='Escape'&&menuOpen){menuOpen=false;render();$('.mobile-bottom-nav [data-action=menu]')?.focus();return;}const modal=$('#modal-root .modal');if(!modal)return;if(ev.key==='Escape'){ev.preventDefault();closeModal();}if(ev.key==='Tab'){const focusable=[...modal.querySelectorAll('button:not([disabled]),input:not([disabled]):not([type=hidden]),textarea,select,a[href],summary')].filter(x=>!x.closest('[hidden]')&&x.getClientRects().length);const first=focusable[0],last=focusable.at(-1);if(ev.shiftKey&&document.activeElement===first){ev.preventDefault();last.focus();}else if(!ev.shiftKey&&document.activeElement===last){ev.preventDefault();first.focus();}}});
document.addEventListener('click',ev=>{const link=ev.target.closest('.sidebar a[href]');if(menuOpen&&link&&link.getAttribute('href')===location.hash){menuOpen=false;render();}});
window.addEventListener('hashchange',()=>{if($('#modal-root .modal'))closeModal();menuOpen=false;render();window.scrollTo(0,0);});
window.addEventListener('storage',ev=>{if(ev.key!==STORE_KEY)return;try{if(ev.newValue){state=validateState(JSON.parse(ev.newValue));closeModal();render();toast('Dados atualizados em outra aba.');}}catch{toast('A atualização de outra aba contém dados inválidos.');}});
function showTransactionsForRule(id){
  const latest=state.transactions.filter(item=>item.recurringTransactionId===id).sort((a,b)=>b.date.localeCompare(a.date))[0];
  if(latest)month=latest.date.slice(0,7);account='';page=1;
  filters={search:'',category:'',kind:'',hidden:false,sort:'newest',day:'',status:'',basis:'consumption',recurrenceId:id};go('transactions');
}
const financeContext={getState:()=>state,getMonth:()=>month,setMonth:value=>{month=value;},getAccount:()=>account,commit,e,currency,localDate,dateLabel,openModal,closeModal,field,selectField,options,selected,formFooter,button,badge,pageHeader,statCard,empty,acct,render,refresh:render,go,toast,$,uid,periodControl,showTransactionsForRule};
const recurrenceUI=createRecurrenceUI({...financeContext,document,icon,categoryIcon,cat,fixedItem,fixedTotals});
const subscriptionCalendarUI=createSubscriptionCalendarUI(financeContext);
const operationsUI=createFinancialOperationsUI(financeContext);
const goalsUI=createGoalsUI({...financeContext,icon,categoryIcon,moneyInput,monthName});
const maxChat=createMaxChat({getState:()=>state,getMonth:()=>month,setMonth:value=>{month=value;},commit,remote,onSaved:async snapshot=>{const next=validateState(snapshot.state);remote.acceptSnapshot(snapshot);state=next;localStorage.setItem(STORE_KEY,JSON.stringify(state));},render,e,icon,$,fetcher:sessionFetch});
const openFinanceUI=createOpenFinanceUI({
  request:sessionFetch,getState:()=>state,render,escape:e,money:currency,
  confirmReview:row=>commitConfirmed(next=>{
    next.openFinance.reviewChoices??={};
    next.openFinance.reviewChoices[row.id]=row.choice;
    next.openFinance.review=next.openFinance.review.filter(item=>item.id!==row.id);
  },'Classificação salva.'),
  async synchronize(run){
    if(savingConfirmedChange||remote.pending||remote.failed)throw new Error('Aguarde a sincronização atual ou recarregue a página.');
    savingConfirmedChange=true;
    try {
      await run();
      state=validateState(await remote.load());
      localStorage.setItem(STORE_KEY,JSON.stringify(state));
    } finally {savingConfirmedChange=false;}
  },
});
const notifications=createNotificationUI({getState:()=>state,e,toast,refresh:render,fetcher:sessionFetch});
await Promise.all([maxChat.init(),notifications.init()]);
alerts=evaluateAgents(state,month);
render();
