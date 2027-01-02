import {icon} from './icons.mjs';
import {financialNotifications,notificationDate} from './notification-rules.mjs';

export function createNotificationUI({getState,e,toast,refresh,platform=globalThis,fetcher=globalThis.fetch}) {
  const {navigator,Notification,matchMedia}=platform;
  let config={configured:false},registration,subscription,busy=false,ready=false,tested=false,failure='',step='',status='Consultando notificações…';
  const INVITE='financas-max-push-invite';
  const supported=()=>platform.isSecureContext&&'serviceWorker' in navigator&&'PushManager' in platform&&'Notification' in platform;
  const ios=()=>/iPhone|iPad|iPod/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
  const installed=()=>matchMedia('(display-mode: standalone)').matches||navigator.standalone;
  async function api(path,data) {
    const res=await fetcher('/api/notifications/'+path,data===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
    const result=await res.json();if(!res.ok)throw Object.assign(new Error(result.error||'Não foi possível atualizar as notificações.'),{status:res.status});return result;
  }
  const android=()=>/Android/i.test(navigator.userAgent);
  const unblock=()=>installed()?'Segure o ícone do app na tela inicial, toque em Informações do app, depois em Notificações, e permita.':android()?'No Chrome, toque no ícone à esquerda do endereço, depois em Permissões, e permita Notificações. Volte aqui e recarregue.':'Libere este site nas configurações do navegador e recarregue a página.';
  const withTimeout=(promise,ms,text)=>{let timer;return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error(text)),ms);})]).finally(()=>clearTimeout(timer));};
  // Um único lugar decide a situação; a tela só mostra.
  function state() {
    if(ios()&&!installed())return {kind:'problem',title:'Falta instalar o app',text:'No iPhone ou iPad, adicione este site à Tela de Início e abra pelo ícone para ativar os avisos.'};
    if(!supported())return {kind:'problem',title:'Navegador sem suporte',text:'Este navegador não oferece notificações push. Abra em um navegador compatível com HTTPS, como o Chrome.'};
    if(!config.configured)return {kind:'problem',title:'Problema no servidor',text:config.problem||status};
    if(config.problem)return {kind:'problem',title:'Problema no servidor',text:config.problem};
    if(Notification.permission==='denied')return {kind:'problem',title:'Notificações bloqueadas',text:'As notificações estão bloqueadas neste aparelho. '+unblock()};
    if(!registration)return {kind:'problem',title:'Não foi possível preparar os avisos',text:status||'Recarregue a página e tente de novo.',retry:true};
    if(failure)return {kind:'problem',title:'Não foi possível concluir',text:failure,can:true};
    if(subscription&&Notification.permission==='granted')return {kind:'on',title:'Notificações ativadas neste celular',text:'Você recebe avisos mesmo com o aplicativo fechado.'};
    return {kind:'off',title:'Notificações desativadas',text:'Ative para receber avisos mesmo com o aplicativo fechado.',can:true};
  }
  const bytes=value=>Uint8Array.from(atob(value.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
  const sameKey=current=>{const key=current.options?.applicationServerKey;if(!key)return true;const expected=bytes(config.publicKey),actual=new Uint8Array(key);return actual.length===expected.length&&actual.every((value,index)=>value===expected[index]);};
  async function init() {
    try {
      config=await api('status');status=config.configured?'':'Notificações aguardando configuração no servidor.';
    } catch{status='Serviço de notificações indisponível. Tente novamente mais tarde.';}
    if(!supported())return;
    try {
      registration=await navigator.serviceWorker.register('/sw.js',{scope:'/'});
      await withTimeout(navigator.serviceWorker.ready,8000,'');
      subscription=await registration.pushManager.getSubscription();
    } catch{registration=null;subscription=null;if(!status)status='O navegador não conseguiu iniciar os avisos. Recarregue a página e tente de novo.';return;}
    if(!subscription||!config.configured)return;
    // Chave do servidor trocada ou permissão retirada: esta inscrição não entrega mais nada.
    if(Notification.permission!=='granted'||!sameKey(subscription)){await subscription.unsubscribe().catch(()=>{});subscription=null;return;}
    try{await api('subscribe',subscription.toJSON());config.devices=Math.max(1,config.devices||0);}
    catch(error){subscription=null;failure='Este celular não conseguiu se registrar no servidor: '+error.message;}
  }
  async function disable({logout=false}={}) {
    if(!subscription)return;
    try{await api('unsubscribe',{endpoint:subscription.endpoint});}catch(error){if(!logout)throw error;}
    await subscription.unsubscribe();subscription=null;
  }
  async function enable() {
    // The permission request starts directly in the user's tap handler (required on mobile).
    const permission=await Notification.requestPermission();
    if(permission==='denied')throw new Error('O Chrome bloqueou as notificações. '+unblock());
    if(permission!=='granted')throw new Error('Permissão não concedida. Toque de novo em “Ativar notificações” e escolha Permitir.');
    const existing=await registration.pushManager.getSubscription();
    if(existing&&(!subscription||!sameKey(existing)))await existing.unsubscribe();
    step='Conectando este celular ao serviço de avisos…';refresh();
    subscription=await withTimeout(registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:bytes(config.publicKey)}),45000,'O serviço de avisos do Google demorou para responder. Confira a internet e tente de novo.')
      .catch(error=>{throw error.name==='AbortError'?new Error('O Google não conseguiu registrar este celular. Confira a internet e se os serviços do Google estão ativos, e tente de novo.'):error;});
    try{await api('subscribe',subscription.toJSON());}catch(error){await subscription.unsubscribe();subscription=null;throw error;}
    config.devices=Math.max(1,config.devices||0);
  }
  async function action(kind) {
    if(busy)return;busy=true;failure='';
    try {
      if(kind==='enable') {await enable();toast('Notificações ativadas neste celular.');}
      else if(kind==='disable') {await disable();toast('Notificações desativadas neste celular.');}
      else if(kind==='reload') {status='';await init();}
      else if(kind==='dismiss') {try{platform.localStorage.setItem(INVITE,'1');}catch{}}
      else if(kind==='test') {await api('test',{endpoint:subscription.endpoint});tested=true;toast('Aviso de teste enviado. Confira as notificações do celular.');}
    } catch(error){failure=error.message||'Tente de novo.';if(error.status===410){await subscription?.unsubscribe().catch(()=>{});subscription=null;}toast(failure);}
    finally{busy=false;step='';refresh();}
  }
  function buttons(now) {
    if(busy&&step)return '<p role="status">'+e(step)+'</p>';
    if(now.retry)return '<button class="btn primary" data-notification="reload">Tentar de novo</button>';
    const main=subscription?'<button class="btn primary" data-notification="test">Enviar teste para este celular</button><button class="btn" data-notification="disable">Desativar neste celular</button>':
      '<button class="btn primary" data-notification="enable" '+(now.can&&!busy?'':'disabled')+'>Ativar notificações</button>';
    return main;
  }
  function settings() {
    const now=state(),check=(ok,text)=>'<li class="'+(ok?'ok':'bad')+'">'+icon(ok?'check':'close',18)+'<span>'+text+'</span></li>';
    const permission=supported()?Notification.permission:'';
    const sent=config.lastSentAt?new Date(config.lastSentAt).toLocaleString('pt-BR',{dateStyle:'short',timeStyle:'short'}):'';
    return '<div class="push-state is-'+now.kind+'" role="status">'+icon(now.kind==='problem'?'due':'bell')+'<div><strong>'+e(now.title)+'</strong><span>'+e(now.text)+'</span></div></div>'+
      '<ul class="push-checks">'+check(config.configured&&!config.problem,'Servidor '+(config.configured&&!config.problem?'pronto':'com problema'))+check(supported(),'Navegador '+(supported()?'compatível':'sem suporte'))+
      check(permission==='granted','Permissão '+({granted:'concedida',denied:'bloqueada',default:'ainda não pedida'}[permission]||'indisponível'))+check(Boolean(subscription),'Este celular '+(subscription?'inscrito':'não inscrito'))+'</ul>'+
      '<div class="settings-buttons">'+buttons(now)+'</div>'+
      (tested?'<p class="hint">Não apareceu? Veja se o Não perturbe está desligado e se as notificações do Chrome (ou deste app) estão permitidas nas configurações do Android.</p>':'')+
      '<ul class="settings-notes"><li>Contas e faturas: até 3 dias antes e no vencimento</li><li>Limites de gastos: em 80% e em 100%</li><li>Contas novas a pagar: após o cadastro</li><li>Metas: em 25, 50, 75 e 100%, e quando saírem do ritmo</li></ul>'+
      '<p class="hint">A verificação diária roda entre 9h e 10h.'+(sent?' Último aviso enviado em '+e(sent)+'.':'')+'</p>';
  }
  const summary=()=>({on:'Ativados neste celular',off:'Desativados',problem:'Precisa de atenção'})[state().kind];
  // Convite no Início: os avisos só chegam depois que cada aparelho é ativado.
  function invite() {
    let dismissed=false;try{dismissed=platform.localStorage?.getItem(INVITE)==='1';}catch{}
    const now=state();if(!ready||dismissed||now.kind!=='off')return '';
    return '<section class="panel push-invite" aria-label="Avisos no celular"><span class="push-state">'+icon('bell')+'<span><strong>Receba avisos neste aparelho</strong>Contas perto de vencer, limites e metas.</span></span><div>'+(busy&&step?'<span role="status">'+e(step)+'</span>':'<button class="btn primary" data-notification="enable" '+(busy?'disabled':'')+'>Ativar notificações</button><button class="btn" data-notification="dismiss">Agora não</button>')+'</div></section>';
  }
  function alerts() {
    const events=financialNotifications(getState(),notificationDate());
    return events.length?`<div class="notification-list">${events.map(event=>`<a class="panel notification-item" href="${e(event.url)}"><strong>${e(event.title)}</strong><span>${e(event.message)}</span></a>`).join('')}</div>`:'<p class="muted">Nenhuma conta, fatura, orçamento ou meta precisa de atenção agora.</p>';
  }
  return {init:async()=>{await init();ready=true;},disable,settings,summary,invite,alerts,count:()=>financialNotifications(getState(),notificationDate()).length,bind(){platform.document.querySelectorAll('[data-notification]').forEach(button=>button.addEventListener('click',()=>action(button.dataset.notification)));}};
}
