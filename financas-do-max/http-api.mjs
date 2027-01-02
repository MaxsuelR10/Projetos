import {createAuth} from './auth.mjs';
import {createStore} from './storage.mjs';
import {createMaxAI} from './max-ai.mjs';
import {validMonth} from './dist/billing.mjs';
import {createAssistant} from './assistant-service.mjs';
import {createAssistantRepository} from './assistant-repository.mjs';
import {createPushService,cronAuthorized} from './push-service.mjs';
import {createOpenFinance} from './open-finance.mjs';
export function createApi(env=process.env,{auth,storeFactory=createStore,maxAI=createMaxAI(env),assistant,push,openFinance}={}){
  openFinance??=createOpenFinance(env,{storeFactory});
  push??=createPushService(env,{readState:async userId=>(await storeFactory(env.DATABASE_URL,'user:'+userId).read()).state});
  assistant??=createAssistant({repository:createAssistantRepository(env.DATABASE_URL),env});
  const production=env.VERCEL==='1'||env.NODE_ENV==='production';
  const allowed=new Set((env.APP_ORIGIN||'').split(',').filter(Boolean));
  auth??=createAuth({url:env.NEON_AUTH_URL,secret:env.SESSION_SECRET,secure:production});
  async function rawBody(req,max=10000000){let size=0;const chunks=[];for await(const chunk of req){size+=chunk.length;if(size>max)throw Object.assign(new Error('Corpo da requisição acima do limite.'),{status:413});chunks.push(chunk);}return Buffer.concat(chunks);}
  async function body(req){const raw=await rawBody(req);try{return JSON.parse(raw.toString());}catch{throw Object.assign(new Error('JSON inválido.'),{status:400});}}
  return async(req,res)=>{
    const send=(status,data)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(data));};
    try{
      const path=new URL(req.url,'http://localhost').pathname;
      if(path==='/api/open-finance/webhook'&&req.method==='POST'){
        if(!openFinance.enabled)return send(404,{error:'Rota indisponível.'});
        if(!req.headers['content-type']?.startsWith('application/json'))return send(415,{error:'JSON obrigatório.'});
        await openFinance.webhook(await rawBody(req,1024*1024),req.headers['x-pluggy-signature']);
        return send(200,{ok:true});
      }
      const host=req.headers.host,local=!production&&/^((127\.0\.0\.1)|(localhost))(:\d+)?$/.test(host||'');
      const expected=local?`http://${host}`:null;
      if(req.headers['sec-fetch-site']==='cross-site'||(req.headers.origin&&!allowed.has(req.headers.origin)&&req.headers.origin!==expected))return send(403,{error:'Origem não permitida.'});
      if(!['GET','POST','PUT'].includes(req.method))return send(405,{error:'Método não permitido.'});
      if(req.method!=='GET'&&!req.headers['content-type']?.startsWith('application/json'))return send(415,{error:'JSON obrigatório.'});
      if(req.method!=='GET'&&!req.headers.origin)return send(403,{error:'Origem obrigatória.'});
      if(path==='/api/release'&&req.method==='GET')return send(200,{release:env.VERCEL_DEPLOYMENT_ID||env.VERCEL_URL||null});
      if(path==='/api/notifications/cron'&&req.method==='GET'){
        if(!cronAuthorized(req.headers.authorization,env.CRON_SECRET))return send(401,{error:'Não autorizado.'});
        // Primeiro os bancos, para os avisos saírem com os dados do dia; se demorarem, os avisos não esperam mais.
        const syncing=Promise.allSettled([openFinance.reconcile()]);
        let timer;await Promise.race([syncing,new Promise(done=>{timer=setTimeout(done,150000);})]);clearTimeout(timer);
        const [notifications]=await Promise.allSettled([push.run()]),[finance]=await syncing;
        const result=notifications.status==='fulfilled'?notifications.value:{failed:1};
        return send(result.failed||finance.status==='rejected'?503:200,{...result,openFinanceOk:finance.status==='fulfilled'});
      }
      if(['/api/login','/api/signup'].includes(path)&&req.method==='POST'){
        res.setHeader('Set-Cookie',await auth.login(await body(req),path==='/api/signup',req.headers.origin));return send(200,{ok:true});
      }
      if(path==='/api/password-reset/request'&&req.method==='POST'){
        await auth.requestPasswordReset(await body(req),req.headers.origin);
        return send(200,{ok:true});
      }
      if(path==='/api/password-reset/confirm'&&req.method==='POST'){
        res.setHeader('Set-Cookie',await auth.resetPassword(await body(req),req.headers.origin));
        return send(200,{ok:true});
      }
      const expectedUser=req.headers['x-financas-user'];
      if(path==='/api/logout'&&req.method==='POST'){
        if(expectedUser!==undefined&&(await auth.user(req))?.id!==expectedUser)return send(409,{error:'A sessão mudou. Recarregue a página.'});
        res.setHeader('Set-Cookie',await auth.logout(req));return send(200,{ok:true});
      }
      const user=await auth.user(req);if(!user?.id)return send(401,{error:'Entre na sua conta para continuar.'});
      if(expectedUser!==undefined&&expectedUser!==user.id)return send(409,{error:'A conta ativa mudou. Recarregue a página.'});
      if(path==='/api/open-finance/status'&&req.method==='GET')return send(200,await openFinance.status(user.id));
      if(path==='/api/open-finance/check'&&req.method==='POST')return send(200,await openFinance.check(user.id));
      if(path==='/api/open-finance/sync'&&req.method==='POST'){
        if(expectedUser===undefined)return send(409,{error:'Atualize o aplicativo.'});
        return send(200,await openFinance.manual(user.id));
      }
      if(path==='/api/notifications/status'&&req.method==='GET')return send(200,{...push.status(),...await push.overview?.(user.id)});
      if(path==='/api/notifications/subscribe'&&req.method==='POST')return send(200,await push.subscribe(user.id,await body(req)));
      if(path==='/api/notifications/unsubscribe'&&req.method==='POST')return send(200,await push.remove(user.id,(await body(req))?.endpoint));
      if(path==='/api/notifications/test'&&req.method==='POST')return send(200,await push.test(user.id,(await body(req))?.endpoint));
      if(path==='/api/assistant/conversations/latest'&&req.method==='GET'){
        const saved=await storeFactory(env.DATABASE_URL,'user:'+user.id).read();
        return send(200,{messages:saved.state?.messages||[]});
      }
      if(path==='/api/assistant/chat'&&req.method==='POST')return send(200,await assistant.chat(user.id,await body(req)));
      if(path==='/api/assistant/confirm'&&req.method==='POST'){
        const previous=(await storeFactory(env.DATABASE_URL,'user:'+user.id).read()).state;
        const result=await assistant.confirm(user.id,(await body(req))?.token);
        try{await push.dispatch(user.id,result.state,{previous});}catch{/* Daily check retries; a push failure must not undo a financial save. */}
        return send(200,result);
      }
      if(path==='/api/assistant/cancel'&&req.method==='POST')return send(200,await assistant.cancel(user.id,(await body(req))?.token));
      if(path==='/api/session'&&req.method==='GET')return send(200,{user:{id:user.id,name:user.name,email:user.email}});
      if(path==='/api/chat/status'&&req.method==='GET')return send(200,maxAI.status());
      if(path==='/api/chat'&&req.method==='POST'){
        const input=await body(req);
        if(!input||typeof input.message!=='string'||!input.message.trim()||input.message.length>2000||!validMonth(input.month)||!Number.isSafeInteger(input.revision)||input.revision<1||input.purchase!==undefined&&(!input.purchase||typeof input.purchase!=='object'||Array.isArray(input.purchase)))return send(400,{error:'Informe uma pergunta de até 2.000 caracteres e um mês válido.'});
        const snapshot=await storeFactory(env.DATABASE_URL,'user:'+user.id).read();
        if(!snapshot.state||snapshot.revision!==input.revision)return send(409,{error:'Os dados mudaram. Aguarde a sincronização ou recarregue antes de consultar o Max.'});
        return send(200,await maxAI.reply({state:snapshot.state,month:input.month,message:input.message.trim(),userId:user.id,...(input.purchase!==undefined?{purchase:input.purchase}:{})}));
      }
      if(path!=='/api/state')return send(404,{error:'Rota não encontrada.'});
      const store=storeFactory(env.DATABASE_URL,'user:'+user.id);
      if(req.method==='GET')return send(200,await store.read());
      if(req.method!=='PUT')return send(405,{error:'Método não permitido.'});
      if(expectedUser===undefined)return send(409,{error:'Atualize o aplicativo antes de salvar alterações.'});
      const input=await body(req);
      try{
        const previous=push.status().configured?(await store.read()).state:null;
        const result=await store.write(input.state,input.revision);
        try{await push.dispatch(user.id,input.state,{previous});}catch{/* Scheduled check retries later. */}
        return send(200,result);
      }catch(err){if(!err.status&&!err.code)err.status=400;throw err;}
    }catch(err){send(err.status||503,{error:err.status?err.message:'Serviço indisponível. Tente novamente.'});}
  };
}
