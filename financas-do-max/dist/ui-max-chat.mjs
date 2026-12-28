import {localMaxReply} from './max-financial-context.mjs';
import {evaluatePurchase,purchaseBudgetReply,isPurchaseQuestion} from './purchase-budget.mjs';
import {monthName,uid,moneyInput,localDate} from './domain.mjs';
import {createAssistantActions} from './ui-assistant-actions.mjs';

export function createMaxChat({getState,getMonth,setMonth,commit,remote,onSaved,render,e,icon,$,fetcher=fetch}){
  const actions=createAssistantActions({getState,getMonth,commit,remote,onSaved,render,e,$,fetcher});
  let configured=false,mode='local',busy=false,error='',draft='',purchaseOpen=false,purchaseError='',shown='',scrolled='';
  let purchaseDraft={item:'',amount:'',categoryId:'',payment:'',cardId:'',date:localDate(),installments:'1'};
  function purchaseForm(state){
    const p=purchaseDraft;
    return `<section class="panel purchase-guide" aria-label="Consulta guiada de compra"><h2>Essa compra cabe no orçamento?</h2><form id="purchase-form"><div class="purchase-fields"><label>Valor total<input name="amount" inputmode="decimal" placeholder="Ex.: 150,00" required value="${e(p.amount)}"></label><label>Categoria<select aria-label="Categoria" name="categoryId" required><option value="">Escolha a categoria</option>${state.categories.map(c=>`<option value="${e(c.id)}" ${c.id===p.categoryId?'selected':''}>${e(c.name)}</option>`).join('')}</select></label><label>Como vai pagar?<select aria-label="Como vai pagar?" name="payment" required><option value="">Escolha o pagamento</option><option value="cash" ${p.payment==='cash'?'selected':''}>À vista · Pix, débito ou dinheiro</option><option value="card" ${p.payment==='card'?'selected':''}>Cartão de crédito</option></select></label>${p.payment==='card'?`<label>Cartão<select aria-label="Cartão" name="cardId" required><option value="">Escolha o cartão</option>${state.cards.map(c=>`<option value="${e(c.id)}" ${p.cardId===c.id?'selected':''}>${e(c.name)}</option>`).join('')}</select></label><label>Parcelas sem juros<input name="installments" type="number" min="1" max="120" required value="${e(p.installments)}"></label>`:''}<label>Data da compra<input name="date" type="date" required value="${e(p.date)}"></label><label>O que quer comprar? (opcional)<input name="item" maxlength="120" value="${e(p.item)}"></label></div>${purchaseError?`<p role="alert">${e(purchaseError)}</p>`:''}<div class="assistant-buttons"><button type="submit" class="btn primary" ${busy?'disabled':''}>Ver se cabe</button><button type="button" class="btn" id="purchase-close" ${busy?'disabled':''}>Fechar</button></div></form></section>`;
  }
  function scroll(){setTimeout(()=>{if(!$('#chat-messages'))return;const panel=$('.assistant-operation:not(:empty)')||$('.purchase-guide');if(panel)panel.scrollIntoView({block:'start'});else scrollTo(0,document.documentElement.scrollHeight);});}
  return {
    get configured(){return configured;},
    async init(){try{const res=await fetcher('/api/chat/status',{signal:AbortSignal.timeout(5000)});if(res.ok)configured=(await res.json()).configured===true;}catch{/* Local queries remain available. */}},
    render(){
      const state=getState(),month=getMonth();
      const suggestions=mode==='gemini'?['Me ajude a organizar este mês','Onde posso reduzir meus gastos?','Como posso chegar à minha meta?','Compare meu consumo com o mês passado']:['Quanto gastei este mês?','Compare com o mês passado','Quais são minhas assinaturas?','Há cobranças duplicadas?'];
      const operation=mode==='agent'?actions.render():'',off=busy?'disabled':'';
      const modes=[['local','Perguntar'],['agent','Registrar'],...(configured?[['gemini','Gemini']]:[])];
      const privacy=mode==='agent'?'Só o que você escrever e a data de referência vão ao Gemini, quando disponível. Nada é salvo sem você confirmar.':mode==='gemini'?'Sua pergunta, as últimas mensagens e um resumo financeiro vão ao Google Gemini. Confira os valores antes de decidir.':`Respostas calculadas com seus registros. Nada é enviado a uma IA.${configured?'':' Gemini · indisponível.'}`;
      shown=state.messages.length||purchaseOpen||operation.includes('</')&&!operation.endsWith('polite"></section>')?`${state.messages.length}|${busy}|${purchaseOpen}|${operation}`:'';
      return `<div class="chat-page"><div class="page-heading"><div><h1>Max</h1></div><div class="heading-actions"><fieldset class="entry-types max-modes" id="max-mode" ${off}><legend class="sr-only">Como conversar</legend>${modes.map(([value,label])=>`<label><input type="radio" name="max-mode" value="${value}" ${mode===value?'checked':''}><span>${label}</span></label>`).join('')}</fieldset><div class="period-control"><label><span class="sr-only">Mês da análise</span><input id="max-month" type="month" value="${e(month)}" required ${off}></label></div></div></div>
        <div class="chat-messages" id="chat-messages" role="log" aria-label="Conversa com o Max" aria-live="polite" aria-relevant="additions text">${!state.messages.length?`<div class="chat-welcome"><span class="theme-logo">${icon('spark',34)}</span><h2>Olá, ${e(state.profile.name)}!</h2><p>${mode==='agent'?'Escreva o que gastou ou recebeu. Eu preparo e você confirma.':'O que você quer saber do seu dinheiro?'}</p></div>`:state.messages.slice(-50).map(m=>`<div class="message ${m.role==='assistant'?'assistant':'user'}"><div>${m.role==='assistant'?`<small class="max-message-source">${m.source==='gemini'?'Max · Gemini':'Max · cálculo local'}${m.month?' · '+e(monthName(m.month)):''}</small>`:''}<span>${e(m.content).replaceAll('\n','<br>')}</span>${m.notice?`<small class="max-answer-notice">${e(m.notice)}</small>`:''}</div></div>`).join('')}${busy?'<div class="message assistant max-thinking" role="status"><div>Consultando seus registros…</div></div>':''}</div>
        ${operation}${purchaseOpen?purchaseForm(state):''}
        <div class="chat-bottom">${error?`<p class="max-error" role="alert">${e(error)} Sua pergunta está abaixo para tentar novamente.</p>`:''}${purchaseOpen||operation.includes('<button')?'':`<div class="suggestions"><button type="button" class="suggestion" id="purchase-open" ${off}>Essa compra cabe no orçamento?</button>${suggestions.map(q=>`<button type="button" class="suggestion" data-action="ask" data-question="${e(q)}" ${off}>${e(q)}</button>`).join('')}</div>`}<form id="chat-form" class="chat-composer"><label class="sr-only" for="chat-input">${mode==='agent'?'O que registrar':'Sua pergunta'}</label><textarea id="chat-input" name="message" placeholder="${mode==='agent'?'Ex.: gastei 50 no mercado hoje':'Pergunte ao Max'}" rows="1" required maxlength="2000" ${off}>${e(draft)}</textarea><button type="button" class="icon-btn" id="max-voice" aria-label="Ditar">${icon('mic')}</button><button class="send-btn" type="submit" aria-label="Enviar" ${off}>${icon('up')}</button></form><p class="chat-disclaimer">${privacy}</p></div></div>`;
    },
    bind(){
      actions.bind();
      // Ao chegar na tela ou mudar a conversa, mostra o fim dela.
      if(!$('#chat-messages'))scrolled='';else if(shown!==scrolled){scrolled=shown;if(shown)scroll();}
      $('#purchase-open')?.addEventListener('click',()=>{if(busy)return;if(mode==='agent')mode='local';purchaseOpen=true;purchaseError='';render();$('#purchase-form [name="amount"]')?.focus();});
      $('#purchase-close')?.addEventListener('click',()=>{purchaseOpen=false;render();});
      const purchaseFormElement=$('#purchase-form');
      purchaseFormElement?.addEventListener('input',event=>{const {name,value}=event.target;if(Object.hasOwn(purchaseDraft,name))purchaseDraft[name]=value;});
      purchaseFormElement?.addEventListener('change',event=>{const {name,value}=event.target;if(Object.hasOwn(purchaseDraft,name))purchaseDraft[name]=value;if(name==='payment'){if(value!=='card'){purchaseDraft.cardId='';purchaseDraft.installments='1';}render();}});
      purchaseFormElement?.addEventListener('submit',async event=>{
        event.preventDefault();if(busy)return;
        try{
          const purchase={amount:moneyInput(purchaseDraft.amount),categoryId:purchaseDraft.categoryId,payment:purchaseDraft.payment,cardId:purchaseDraft.cardId,date:purchaseDraft.date,installments:purchaseDraft.payment==='card'?Number(purchaseDraft.installments):1};
          purchaseBudgetReply(getState(),purchase);
          purchaseError='';
          await this.send(`Essa compra cabe no orçamento? ${purchaseDraft.item||'Compra'}: R$ ${purchaseDraft.amount}.`,purchase);
        }catch(err){purchaseError=err.message;render();}
      });
      const Voice=globalThis.SpeechRecognition||globalThis.webkitSpeechRecognition;
      const voiceButton=$('#max-voice');
      if(voiceButton){voiceButton.hidden=!Voice;voiceButton.disabled=busy;voiceButton.title='Ditar sem enviar automaticamente';}
      voiceButton?.addEventListener('click',()=>{if(!Voice)return;const voice=new Voice();voice.lang='pt-BR';voice.onresult=event=>{draft=event.results[0][0].transcript.slice(0,2000);render();};voice.onerror=()=>{error='Não foi possível usar o microfone. Você pode continuar digitando.';render();};voice.start();});
      $('#max-mode')?.addEventListener('change',event=>{draft=$('#chat-input')?.value||'';mode=event.target.value==='agent'?'agent':event.target.value==='gemini'&&configured?'gemini':'local';if(mode==='agent')purchaseOpen=false;render();$('#max-mode input:checked')?.focus({preventScroll:true});});
      $('#max-month')?.addEventListener('change',event=>{if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(event.target.value))return;draft=$('#chat-input')?.value||'';setMonth(event.target.value);render();});
      $('#chat-input')?.addEventListener('input',event=>{draft=event.target.value;});
    },
    // Uma pergunta pronta tocada em “Registrar” volta sozinha para “Perguntar”.
    ask(text){if(mode==='agent'&&!busy)mode='local';return this.send(text);},
    async send(text,purchase){
      if(busy||typeof text!=='string'||!text.trim())return;
      if(!purchase&&isPurchaseQuestion(text)){draft=text.trim().slice(0,2000);purchaseOpen=true;purchaseError='Complete os dados abaixo para calcular com a categoria e o cartão corretos.';render();$('#purchase-form [name="amount"]')?.focus();return;}
      if(mode==='agent'&&!purchase){
        if(actions.blocked)return;
        const message=text.trim().slice(0,2000);draft='';
        commit(s=>{s.messages.push({id:uid(),role:'user',content:message,month:getMonth()});s.messages=s.messages.slice(-100);});
        await actions.send(message);return;
      }
      const message=text.trim().slice(0,2000),month=purchase?evaluatePurchase(getState(),purchase).months[0].month:getMonth(),chosenMode=mode==='agent'&&purchase?'local':mode;
      busy=true;error='';draft='';
      try{
        commit(s=>{const last=s.messages.at(-1);if(last?.role!=='user'||last.content!==message)s.messages.push({id:uid(),role:'user',content:message,month});s.messages=s.messages.slice(-100);});scroll();
        let reply;
        if(chosenMode==='local')reply={content:purchase?purchaseBudgetReply(getState(),purchase):localMaxReply(getState(),month,message),source:'local',month};
        else{
          const revision=await remote.flush();
          const res=await fetcher('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message,month,revision,...(purchase?{purchase}:{})}),signal:AbortSignal.timeout(28000)});
          reply=await res.json();
          if(!res.ok)throw new Error(reply.error||'Não foi possível consultar o Max.');
          if(typeof reply.content!=='string'||!reply.content.trim()||reply.content.length>9000)throw new Error('O Max não concluiu a resposta.');
        }
        if(purchase)purchaseOpen=false;
        commit(s=>{s.messages.push({id:uid(),role:'assistant',content:reply.content,source:reply.source==='gemini'?'gemini':'local',month,notice:reply.notice||null});s.messages=s.messages.slice(-100);});
      }catch(err){error=err.name==='TimeoutError'?'A consulta demorou mais que o esperado.':err.message;draft=message;}
      finally{busy=false;render();scroll();$('#chat-input')?.focus();}
    }
  };
}
