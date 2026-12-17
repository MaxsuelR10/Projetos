import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {seedState,accountBalance,financialReport,monthlyRows,totals} from '../dist/domain.mjs';
import {invoiceFor} from '../dist/billing.mjs';
import {summaryFor} from '../dist/summary.mjs';
import {projectOpenFinance,hasPreexistingFinance} from '../open-finance-map.mjs';
import {createPluggyClient} from '../pluggy-client.mjs';
import {createOpenFinance,verifyPluggySignature} from '../open-finance.mjs';
import {configuredStartDate,pluggyCivilDate} from '../open-finance-period.mjs';

const itemId='11111111-1111-4111-8111-111111111111';
const otherId='22222222-2222-4222-8222-222222222222';
const date='2026-12-13';
function emptyState() {
  const state=seedState();
  state.accounts=[{id:'wallet',name:'Carteira',color:'#0aa555',openingBalance:0}];
  for(const key of ['transactions','cards','installments','subscriptions','investments','agents','invoicePayments'])state[key]=[];
  return state;
}
const transaction=(id,accountId,amount,type,description,extra={})=>({
  id,accountId,amount,type,description,date,currencyCode:'BRL',status:'POSTED',...extra,
});
function fixture() {
  return {
    connection:{id:itemId,status:'UPDATED',connector:{name:'Nubank'}},
    accounts:[
      {id:'bank',type:'BANK',name:'Conta Nubank',balance:100.19,currencyCode:'BRL',bankData:{automaticallyInvestedBalance:5}},
      {id:'card',type:'CREDIT',subtype:'CREDIT_CARD',name:'Cartão Nubank',currencyCode:'BRL',creditData:{creditLimit:300,availableCreditLimit:220,balanceDueDate:'2027-01-12'}},
    ],
    transactions:[
      transaction('salary','bank',900,'CREDIT','Salário'),
      transaction('meal','bank',-29.90,'DEBIT','iFood'),
      transaction('purchase','card',80,'DEBIT','Steam',{creditCardMetadata:{billId:'bill',installmentNumber:2,totalInstallments:3}}),
      transaction('refund','card',-10,'CREDIT','Estorno',{operationType:'ESTORNO',creditCardMetadata:{billId:'bill'}}),
      transaction('card-payment','card',-40,'CREDIT','Pagamento recebido',{operationType:'PAGAMENTO_FATURA'}),
      transaction('bank-payment','bank',-40,'DEBIT','Pagamento de fatura'),
      transaction('fund','bank',50,'CREDIT','Resgate',{operationType:'RESGATE_APLIC_FINANCEIRA'}),
      transaction('unknown','bank',-5,'DEBIT','Pix enviado',{operationType:'PIX'}),
      transaction('pair-out','bank',-30,'DEBIT','Pix enviado',{operationType:'PIX',paymentData:{referenceNumber:'same'}}),
    ],
    bills:[{id:'bill',accountId:'card',dueDate:'2026-12-16',billClosingDate:'2026-12-13',totalAmount:70,totalAmountCurrencyCode:'BRL',
      payments:[{id:'p',amount:40,currencyCode:'BRL',paymentDate:date}]}],
    investments:[{id:'invest',balance:120.5,name:'Caixinha',type:'FIXED_INCOME',currencyCode:'BRL'}],
  };
}
function inter() {
  return {
    connection:{id:otherId,status:'UPDATED',connector:{name:'Inter'}},
    accounts:[{id:'bank2',type:'BANK',name:'Inter',balance:30,currencyCode:'BRL'}],
    transactions:[transaction('pair-in','bank2',30,'CREDIT','Pix recebido',{operationType:'PIX',paymentData:{referenceNumber:'same'}})],
    bills:[],investments:[],
  };
}

test('importa saldos e posições separados, concilia Pix e fatura sem duplicar pagamento ou parcelas',()=>{
  const state=projectOpenFinance(emptyState(),[fixture(),inter()]);
  assert.equal(state.accounts.length,3);
  assert.equal(accountBalance(state,state.accounts.find(a=>a.name==='Conta Nubank').id),10019);
  assert.equal(state.investments[0].amount,12050);
  assert.equal(state.transactions.filter(row=>row.type==='transfer').length,1);
  const cash=totals(state.transactions,{basis:'cash'});
  assert.equal(cash.income,90000);
  assert.equal(cash.expense,2990);
  assert.equal(state.openFinance.review.length,1);
  assert.equal(state.transactions.find(row=>row.description==='Pagamento de fatura').openFinance.paymentBillId,'bill');
  assert.equal(state.transactions.find(row=>row.description==='Resgate').openFinance.movement,'investment');
  const card=state.cards[0];
  const invoice=invoiceFor(state,card,'2026-12',date);
  assert.equal(invoice.total,7000);
  assert.equal(invoice.paidAmount,4000);
  assert.equal(invoice.remainingAmount,3000);
  assert.deepEqual(invoice.items.map(i=>i.amount),[8000,-1000]);
  assert.equal(invoice.items.find(i=>i.amount===8000).index,1);
  assert.equal(invoiceFor(state,card,'2027-01',date).items.length,0);
});

test('atualiza sem duplicatas, preserva ajustes e cancela exclusão confirmada',()=>{
  const snapshots=[fixture(),inter()];
  const state=projectOpenFinance(emptyState(),snapshots);
  const meal=state.transactions.find(row=>row.description==='iFood');
  assert.equal(state.categories.find(cat=>cat.id===meal.categoryId).name,'Alimentação');
  meal.description='Almoço';
  meal.categoryId=state.categories.at(0).id;
  snapshots[0].transactions.find(row=>row.id==='meal').amount=-31;
  const next=projectOpenFinance(state,snapshots,[{item:itemId,transaction:'refund'}]);
  assert.equal(next.transactions.length,state.transactions.length);
  const edited=next.transactions.find(row=>row.id===meal.id);
  assert.equal(edited.amount,3100);
  assert.equal(edited.description,'Almoço');
  assert.equal(edited.categoryId,meal.categoryId);
  assert.equal(next.transactions.find(row=>row.description==='Estorno').status,'cancelled');
});

test('consulta Pluggy renova chave expirada e percorre cursor sem seguir links externos',async()=>{
  let tokens=0,cursor=0;
  const client=createPluggyClient({clientId:'fake',clientSecret:'fake',fetcher:async (url,options)=>{
    const target=new URL(url);
    assert.equal(target.origin,'https://api.pluggy.ai');
    if(target.pathname==='/auth')return Response.json({apiKey:'test-'+(++tokens)});
    if(options.headers['X-API-KEY']==='test-1')return Response.json({}, {status:401});
    if(target.pathname.startsWith('/items/'))return Response.json({id:itemId,status:'UPDATED'});
    if(target.pathname==='/accounts')return Response.json({results:[{id:'bank',type:'BANK',itemId}],totalPages:1});
    if(target.pathname==='/v2/investments')return Response.json({results:[],next:null});
    if(target.pathname==='/v2/transactions'){
      ++cursor;
      assert.equal(target.searchParams.get('accountId'),'bank');
      return target.searchParams.has('after')?Response.json({results:[],next:null}):Response.json({results:[],next:'?accountId=irrelevante&after=c%2B%3D'});
    }
    assert.fail(target.pathname);
  }});
  await client.snapshot(itemId,Date.now()+10000);
  assert.equal(tokens,2);
  assert.equal(cursor,2);
});

test('falha de transporte não grava dados parciais e libera a trava',async()=>{
  const env={PLUGGY_CLIENT_ID:'app',PLUGGY_CLIENT_SECRET:'fake',PLUGGY_ITEM_IDS:itemId,OPEN_FINANCE_OWNER_ID:'owner',OPEN_FINANCE_IMPORT_ENABLED:'true'};
  let released;
  const service=createOpenFinance(env,{
    storeFactory:()=>({read:async()=>({revision:1,state:emptyState()}),write:()=>assert.fail('escrita indevida')}),
    repository:{claim:async()=>true,release:async (...args)=>{released=args.at(-1);}},
    pluggy:{snapshot:async()=>{throw new Error('offline');}},
  });
  await assert.rejects(service.manual('visitor'),{status:404});
  await assert.rejects(service.manual('owner'),/offline/);
  assert.equal(released,false);
  assert.equal(hasPreexistingFinance(seedState()),true);
  assert.equal(hasPreexistingFinance(emptyState()),false);
});

test('webhook verifica assinatura original, validade e eventos repetidos',async()=>{
  const now=Date.now(), ts=Math.floor(now/1000), secret='synthetic-secret';
  const sign=raw=>'t='+ts+',v1='+createHmac('sha256',secret).update(ts+'.').update(raw).digest('hex');
  const payload=Buffer.from(JSON.stringify({event:'transactions/deleted',eventId:otherId,itemId,clientId:'app',transactionIds:[otherId]}));
  const signature=sign(payload);
  assert.equal(verifyPluggySignature(payload,signature,secret,now),true);
  assert.equal(verifyPluggySignature(Buffer.from('{}'),signature,secret,now),false);
  assert.equal(verifyPluggySignature(payload,signature,secret,now+301000),false);
  let events=0,syncs=0;
  const service=createOpenFinance({PLUGGY_CLIENT_ID:'app',PLUGGY_CLIENT_SECRET:'fake',PLUGGY_WEBHOOK_SECRET:secret,
    OPEN_FINANCE_OWNER_ID:'owner',PLUGGY_ITEM_IDS:itemId,OPEN_FINANCE_IMPORT_ENABLED:'true'},{
    storeFactory:()=>({read:async()=>({revision:1,state:emptyState()}),write:async()=>{syncs++;}}),
    repository:{event:async()=>++events===1,status:async()=>({}),claim:async()=>true,release:async()=>{},deletions:async()=>[]},
    pluggy:{snapshot:async()=>fixture()},
  });
  await assert.rejects(service.webhook(payload,sign(Buffer.from('{}'))),{status:401});
  await service.webhook(payload,signature);
  await service.webhook(payload,signature);
  assert.equal(syncs,1);
});

test('diagnóstico usa os IDs separados, mantém isolamento e não importa dados',async()=>{
  const env={PLUGGY_CLIENT_ID:'app',PLUGGY_CLIENT_SECRET:'fake',PLUGGY_ITEM_IDS_NU:itemId,
    PLUGGY_ITEM_IDS_MPAG:otherId,OPEN_FINANCE_OWNER_ID:'owner',OPEN_FINANCE_IMPORT_ENABLED:'false'};
  const service=createOpenFinance(env,{
    storeFactory:()=>assert.fail('diagnóstico acessou o armazenamento financeiro'),
    pluggy:{snapshot:async id=>{
      if(id===otherId)throw Object.assign(new Error('fake'),{upstreamStatus:403});
      return fixture();
    }},
  });
  assert.equal((await service.status('owner')).configured,true);
  assert.equal((await service.status('owner')).enabled,false);
  await assert.rejects(service.check('visitor'),{status:404});
  await assert.rejects(service.manual('owner'),{status:409});
  const {connections}=await service.check('owner');
  assert.equal(connections[0].name,'Nubank');
  assert.equal(connections[0].balances,1);
  assert.equal(connections[0].cards,1);
  assert.equal(connections[0].bills,1);
  assert.equal(connections[0].hasNamedReserve,true);
  assert.deepEqual(connections[1],{name:'Mercado Pago',status:'CHECK_FAILED',httpStatus:403});
});

test('código genérico PAGAMENTO preserva compras do cartão e despesas bancárias',()=>{
  const snapshot=fixture();
  snapshot.connection.connector.name='MeuPluggy';
  snapshot.institutionName='Nubank';
  snapshot.transactions.find(row=>row.id==='purchase').operationType='PAGAMENTO';
  snapshot.transactions.find(row=>row.id==='meal').operationType='PAGAMENTO';
  snapshot.transactions.find(row=>row.id==='card-payment').operationType='PAGAMENTO';
  const state=projectOpenFinance(emptyState(),[snapshot,inter()]);
  assert.equal(state.cards[0].institutionId,'nubank');
  assert.equal(state.openFinance.sources[0].name,'Nubank');
  assert.ok(state.transactions.some(row=>row.description==='Steam'));
  assert.ok(state.transactions.some(row=>row.description==='iFood'));
  assert.equal(state.openFinance.review.some(row=>row.reason.includes('Pagamento')),false);
  assert.equal(state.transactions.find(row=>row.description==='Pagamento de fatura').openFinance.movement,'invoice-payment');
});

test('corte fixo preserva saldo e parcela antiga de fatura no período, com idempotência',()=>{
  const snapshot=fixture();
  snapshot.transactions.find(row=>row.id==='purchase').date='2026-11-28';
  snapshot.transactions.find(row=>row.id==='purchase').creditCardMetadata.purchaseDate='2026-11-28';
  snapshot.transactions.push(transaction('old-debit','bank',-25,'DEBIT','Compra antiga',{date:'2026-11-30'}));
  snapshot.transactions.push(transaction('old-bill-row','card',90,'DEBIT','Fatura novembro',
    {date:'2026-11-10',creditCardMetadata:{billId:'november'}}));
  snapshot.bills.push({id:'november',accountId:'card',dueDate:'2026-11-16',totalAmount:90,totalAmountCurrencyCode:'BRL'});
  const now=new Date('2027-02-01T12:00:00Z');
  const start=configuredStartDate('2026-12-01');
  const result=projectOpenFinance(emptyState(),[snapshot,inter()],[],now,start);
  const invoice=invoiceFor(result,result.cards[0],'2026-12',date);
  assert.equal(result.openFinance.startDate,'2026-12-01');
  assert.ok(result.accounts.some(account=>account.openFinance?.investedBalance===500));
  assert.equal(accountBalance(result,result.accounts.find(account=>account.name==='Conta Nubank').id),10019);
  assert.equal(result.openFinance.bills.length,1);
  assert.equal(result.transactions.some(row=>row.description==='Compra antiga'||row.description==='Fatura novembro'),false);
  assert.equal(invoice.total,7000);
  assert.ok(invoice.items.some(row=>row.purchaseDate==='2026-11-28'&&row.amount===8000&&row.index===1));
  assert.deepEqual(projectOpenFinance(result,[snapshot,inter()],[],now,start),result);

  const legacy=projectOpenFinance(emptyState(),[snapshot,inter()],[],now);
  const synced=projectOpenFinance(legacy,[snapshot,inter()],[],now,start);
  assert.ok(synced.transactions.some(row=>row.description==='Compra antiga'));
  assert.ok(synced.openFinance.bills.some(bill=>bill.id==='november'));
});

test('data civil preserva meia-noite de extrato e converte instantes para São Paulo',()=>{
  assert.equal(pluggyCivilDate('2026-12-01T00:00:00.000Z'),'2026-12-01');
  assert.equal(pluggyCivilDate('2026-12-01T01:45:00Z'),'2026-11-30');
  assert.equal(pluggyCivilDate('2026-12-01T03:00:00Z'),'2026-12-01');
  assert.throws(()=>configuredStartDate('2026-02-30'),{status:503});
});

test('distingue Pix de terceiro, Pix sem identificação e rendimento creditado',()=>{
  const snapshot=fixture();
  snapshot.accounts[0].taxNumber='111.444.777-35';
  snapshot.transactions.push(
    transaction('third-out','bank',-70,'DEBIT','Pix terceiro',{operationType:'PIX',
      paymentData:{receiver:{documentNumber:{value:'123.456.789-09'}}}}),
    transaction('third-in','bank',100,'CREDIT','Pix de terceiro',{operationType:'PIX',
      paymentData:{payer:{documentNumber:{value:'123.456.789-09'}}}}),
    transaction('yield','bank',2,'CREDIT','Rendimento aplicação',{operationType:'RENDIMENTO_APLIC_FINANCEIRA'}),
  );
  const state=projectOpenFinance(emptyState(),[snapshot,inter()],[],new Date(),'2026-12-01');
  assert.equal(state.transactions.find(row=>row.description==='Pix terceiro').type,'expense');
  assert.equal(state.transactions.find(row=>row.description==='Pix de terceiro').type,'income');
  assert.equal(state.transactions.find(row=>row.description==='Rendimento aplicação').type,'income');
  assert.ok(state.openFinance.review.some(row=>row.description==='Pix enviado'&&row.choice==='expense'));
  assert.doesNotMatch(JSON.stringify(state),/111\.444\.777|123\.456\.789/);
});

test('ciclos de Nubank e Inter usam compras, previsão e total oficial sem duplicar parcelas',()=>{
  const nubank=fixture(), bank2=inter();
  nubank.accounts[1].creditData={balanceDueDate:'2026-11-23',balanceCloseDate:null};
  nubank.bills=[];
  nubank.transactions=[
    transaction('nu-nov','card',80,'DEBIT','Compra de novembro',{date:'2026-11-20',status:'POSTED'}),
    transaction('nu-dez','card',20,'DEBIT','Compra de dezembro',{date:'2026-12-08',status:'PENDING'}),
    transaction('nu-future','card',35,'DEBIT','Parcela 2',{date:'2026-10-20',creditCardMetadata:{
      purchaseDate:'2026-10-20',billForecastDate:'2027-02',installmentNumber:2,totalInstallments:3,totalAmount:105}}),
    transaction('nu-old','card',90,'DEBIT','Compra anterior',{date:'2026-11-12'}),
    transaction('nu-bank-old','bank',-100,'DEBIT','Débito anterior',{date:'2026-11-20'}),
  ];
  bank2.accounts.push({id:'inter-card',subtype:'CREDIT_CARD',currencyCode:'BRL',creditData:{balanceDueDate:'2026-12-12'}});
  bank2.transactions=[
    transaction('inter-dec','inter-card',100,'DEBIT','Parcela de dezembro',{date:'2026-12-01',creditCardMetadata:{billId:'inter-dec-bill'}}),
    transaction('inter-new','inter-card',50,'DEBIT','Compra depois do fechamento',{date:'2026-12-07'}),
    transaction('inter-other','inter-card',20,'DEBIT','Compra anterior ao fechamento',{date:'2026-12-03'}),
    transaction('inter-refund','inter-card',-8,'CREDIT','Estorno',{operationType:'ESTORNO',creditCardMetadata:{billId:'inter-dec-bill'}}),
    transaction('inter-pay','bank2',-100,'DEBIT','Pagamento de fatura',{date:'2026-12-11',operationType:'PAGAMENTO_FATURA'}),
  ];
  bank2.bills=[{id:'inter-dec-bill',accountId:'inter-card',dueDate:'2026-12-12',billClosingDate:'2026-12-06',
    totalAmount:100,totalAmountCurrencyCode:'BRL',payments:[{id:'1',amount:40,paymentDate:'2026-12-01',currencyCode:'BRL'},
      {id:'2',amount:80,paymentDate:'2026-12-11',currencyCode:'BRL'},{id:'3',amount:-20,paymentDate:'2026-12-11',currencyCode:'BRL'}]}];
  const now=new Date('2026-12-14T12:00:00Z'), cutoff='2026-12-01';
  const prior=projectOpenFinance(emptyState(),[nubank,bank2],[],now,cutoff);
  prior.cards[0].openFinance.cycle={closingDay:16,dueDay:20};
  const state=projectOpenFinance(prior,[nubank,bank2],[],now,cutoff);
  const [nu,it]=state.cards;
  const nuDec=invoiceFor(state,nu,'2026-12','2026-12-14');
  assert.deepEqual([nuDec.total,nuDec.status,nuDec.statementTotal,nuDec.dueDate],[10000,'open',null,'2026-12-20']);
  assert.ok(nuDec.items.some(item=>item.purchaseDate==='2026-11-20'));
  assert.equal(invoiceFor(state,nu,'2026-11').items.length,0);
  const nuFeb=invoiceFor(state,nu,'2027-02');
  assert.deepEqual([nuFeb.total,nuFeb.items[0].index,nuFeb.items[0].cycleBasis],[3500,1,'provider-forecast']);
  const itDec=invoiceFor(state,it,'2026-12','2026-12-14');
  assert.deepEqual([itDec.total,itDec.transactionTotal,itDec.status,itDec.paymentDate],[10000,11200,'paid','2026-12-11']);
  assert.equal(invoiceFor(state,it,'2027-01','2026-12-14').total,5000);
  assert.equal(financialReport(state,'2026-12',{basis:'consumption'}).summary.expense,21200);
  assert.equal(summaryFor(state,'2026-12',{today:'2026-12-14'}).spending,21200);
  assert.ok(!monthlyRows(state,'2026-11').some(row=>row.description==='Débito anterior'));
  assert.deepEqual(projectOpenFinance(state,[nubank,bank2],[],now,cutoff),state);

  nubank.bills=[{id:'nu-consolidated',accountId:'card',dueDate:'2026-12-20',totalAmount:100,totalAmountCurrencyCode:'BRL',payments:[]}];
  nubank.transactions[0].creditCardMetadata={billId:'nu-consolidated'};
  const next=projectOpenFinance(state,[nubank,bank2],[],new Date('2027-02-09T12:00:00Z'),cutoff);
  assert.equal(invoiceFor(next,next.cards[0],'2026-12').total,10000);
  assert.equal(invoiceFor(next,next.cards[0],'2026-12').items.length,2);
});

test('sincronização manual, agendada e webhook usam o mesmo corte sem duplicar dados',async()=>{
  const env={PLUGGY_CLIENT_ID:'app',PLUGGY_CLIENT_SECRET:'fake',PLUGGY_ITEM_IDS_NU:itemId,
    PLUGGY_WEBHOOK_SECRET:'test-secret',OPEN_FINANCE_OWNER_ID:'owner',OPEN_FINANCE_IMPORT_ENABLED:'true',OPEN_FINANCE_START_DATE:'2026-12-01'};
  const snapshot=fixture();
  snapshot.transactions.push(transaction('prev','bank',-10,'DEBIT','Novembro',{date:'2026-11-30'}));
  let state=emptyState(), writes=0;
  const service=createOpenFinance(env,{
    storeFactory:()=>({read:async()=>({state,revision:writes}),write:async(next,revision)=>{
      assert.equal(revision,writes);state=next;writes++;
    }}),
    repository:{claim:async()=>true,release:async()=>{},deletions:async()=>[],event:async()=>true},
    pluggy:{snapshot:async(id,deadline,start)=>{assert.equal(start,'2026-12-01');return snapshot;}},
  });
  await service.manual('owner');
  const ids=state.transactions.map(row=>row.id);
  assert.equal(state.openFinance.lastScheduledAt,undefined);
  await service.reconcile();
  const daily=state.openFinance.lastScheduledAt;
  assert.ok(daily);
  const raw=Buffer.from(JSON.stringify({clientId:'app',itemId,event:'item/updated',eventId:otherId}));
  const time=Math.floor(Date.now()/1000);
  const signature=createHmac('sha256',env.PLUGGY_WEBHOOK_SECRET).update(time+'.').update(raw).digest('hex');
  await service.webhook(raw,`t=${time},v1=${signature}`);
  assert.equal(writes,3);
  assert.deepEqual(state.transactions.map(row=>row.id),ids);
  assert.equal(state.openFinance.lastScheduledAt,daily);
  assert.ok(!state.transactions.some(row=>row.description==='Novembro'));
});
