'use strict';
const mongoose=require('mongoose');
const Sale=require('../models/PdvStateSale');
const State=require('../models/PdvState');
const Cash=require('../models/PdvCaixaSession');
const Pdv=require('../models/Pdv');
const WebOrder=require('../models/WebOrder');
const User=require('../models/User');
const Address=require('../models/UserAddress');
const policy=require('./desktopActionPolicy');
const str=value=>({$convert:{input:value,to:'string',onError:'',onNull:''}});
const date=value=>({$convert:{input:value,to:'date',onError:null,onNull:null}});
const coalesce=(...values)=>values.reduceRight((fallback,input)=>({$cond:[{$in:[{$ifNull:[input,'']},['',null]]},fallback,input]}),'');
const identities=['customerId','customer.id','customer._id','snapshotCustomer.id','snapshotCustomer._id'];
const documents=['customerDocument','customer.document','snapshotCustomer.documento'];
const registeredFilter={$or:[{role:'cliente'},{codigoCliente:{$exists:true,$ne:null}}]};
const cleanDoc=expression=>['.','-','/',' '].reduce((input,find)=>({$replaceAll:{input,find,replacement:''}}),str(expression));
const cancelled=['cancelled','canceled','cancelado','cancelada','voided','refunded','estornado','estornada'];
const incomplete=['pending','registrado','emseparacao','emrota','aberto','aguardando','draft','orcamento'];
function range(start,end){
  function day(value){
    if(!/^\d{4}-\d{2}-\d{2}$/.test(value||''))throw Object.assign(Error('Informe o período.'),{status:400});
    const d=new Date(value+'T00:00:00.000Z');
    if(!Number.isFinite(+d)||d.toISOString().slice(0,10)!==value)throw Object.assign(Error('Data inválida.'),{status:400});
    return new Date(value+'T00:00:00-03:00');
  }
  const from=day(start),last=day(end);
  if(last<from)throw Object.assign(Error('Período inválido.'),{status:400});
  return {from,to:new Date(+last+86400000)};
}
async function scopeFor(store){
  const pdvs=await Pdv.find({empresa:store}).select('_id').lean();
  return {$or:[{empresa:store},{empresa:null,pdv:{$in:pdvs.map(p=>p._id)}}]};
}
const itemFields=['productId','produtoId','id','_id','serviceId','itemType','type','tipo','name','nome','descricao','description','productName','code','codigo','cod','sku','barcode','quantity','quantidade','qtd','qty','unitPrice','valorUnitario','preco','price','total','totalValue','valorTotal','subtotal'];
const snapshotFields=['name','nome','serviceId','itemType','type','tipo','code','barcode'];
function compactStage(priority){
  const p='$payload.';
  const mapItem=Object.fromEntries([...itemFields.map(key=>[key,'$$item.'+key]),['payload',Object.fromEntries(snapshotFields.map(key=>[key,'$$item.payload.'+key]))]]);
  return {$project:{
    pdv:1,updatedAt:1,priority:{$literal:priority},
    createdAt:date(coalesce(p+'createdAt',p+'date',p+'data','$createdAtFromEntity')),
    id:str(coalesce('$saleId',p+'id',p+'_id')),
    code:{$toUpper:{$trim:{input:str(coalesce('$saleCode',p+'saleCode',p+'saleCodeLabel',p+'receiptSnapshot.meta.saleCode'))}}},
    customerId:str(coalesce(...identities.map(k=>p+k))),
    customerDocument:str(coalesce(...documents.map(k=>p+k))),
    customerName:str(coalesce(p+'customerName',p+'customer.name',p+'snapshotCustomer.nome',p+'receiptSnapshot.customer.name')),
    rawStatus:{$toLower:str(p+'status')}, cancellation:coalesce(p+'cancellationAt',p+'cancelledAt'),
    saleType:{$toLower:str(coalesce(p+'type',p+'tipo'))}, inventoryProcessed:p+'inventoryProcessed',
    items:{$map:{input:{$cond:[{$gt:[{$size:{$ifNull:[p+'items',[]]}},0]},p+'items',{$ifNull:[p+'receiptSnapshot.items',{$ifNull:[p+'receiptSnapshot.itens',[]]}]}]},as:'item',in:mapItem}},
  }};
}
function legacy(scope,field,priority,from,to){
  // The timestamp of each sale, not the closing session or snapshot timestamp,
  // determines its place in the history.
  return [{$match:scope},{$project:{pdv:1,updatedAt:1,entries:{$filter:{input:{$ifNull:['$'+field,[]]},as:'s',cond:{$let:{vars:{d:date(coalesce('$$s.createdAt','$$s.date','$$s.data'))},in:{$and:[{$gte:['$$d',from]},{$lt:['$$d',to]}]}}}}}}},
    {$unwind:'$entries'},{$project:{pdv:1,updatedAt:1,payload:'$entries'}},compactStage(priority)];
}
function webPipeline(store,from,to){
  return [{$match:{'store.id':store,createdAt:{$gte:from,$lt:to},'payment.status':{$in:['approved','refunded','charged_back','cancelled']}}},
    {$project:{pdv:{$literal:'web'},updatedAt:1,priority:{$literal:0},createdAt:1,id:str('$_id'),code:{$toUpper:'$code'},
      customerId:str('$customer.id'),customerDocument:str('$customer.document'),customerName:str('$customer.name'),
      rawStatus:{$cond:[{$or:[{$in:[{$toLower:'$status'},cancelled]},{$ne:['$payment.status','approved']}]},'cancelled','completed']},items:1}}];
}
function text(v){return String(v??'').trim();}
function compact(row){
  return {sourcePdv:String(row.pdv),id:row.id,code:row.code,createdAt:row.createdAt,
    status:cancelled.includes(row.rawStatus)||row.cancellation?'cancelled':'completed',
    customerId:row.customerId,customerName:row.customerName,registered:true,
    items:(row.items||[]).flatMap(i=>{
      const p=i.payload||{},kind=text(i.itemType||i.type||i.tipo||p.itemType||p.type||p.tipo).toLowerCase();
      const serviceId=text(i.serviceId||p.serviceId),isService=['service','servico','serviço'].includes(kind)||Boolean(serviceId);
      const quantity=Number(i.quantity??i.quantidade??i.qtd??i.qty??0),unit=Number(i.unitPrice??i.valorUnitario??i.preco??i.price??0);
      const total=Number(i.total??i.totalValue??i.valorTotal??i.subtotal??quantity*unit);
      if(!Number.isFinite(quantity)||!Number.isFinite(total)||quantity<=0)return [];
      return [{productId:text(i.productId||i.produtoId||i.id||i._id||serviceId),serviceId,itemType:isService?'service':'product',name:text(p.name||p.nome||i.name||i.nome||i.descricao||i.description||i.productName),
        code:text(i.code||i.codigo||i.cod||i.sku||p.code),barcode:text(i.barcode||p.barcode),quantity,total}];
    }),
  };
}
async function page(store,{start,end,cursor='',limit=200}){
  const {from,to}=range(start,end);
  const scope=await scopeFor(store);
  const size=Math.min(250,Math.max(1,Math.trunc(Number(limit)||200)));
  let after;
  if(cursor){
    try{after=JSON.parse(Buffer.from(cursor,'base64url'));}catch{}
    if(!Array.isArray(after)||after.length!==2||!Number.isFinite(Date.parse(after[0]))||typeof after[1]!=='string'||after[1].length>350)throw Object.assign(Error('Cursor inválido.'),{status:400});
  }
  const pipeline=[
    {$match:{$and:[scope,{$or:[{createdAtFromEntity:{$gte:from,$lt:to}},{createdAtFromEntity:null}]}]}},
    compactStage(0),
    {$match:{createdAt:{$gte:from,$lt:to}}},
    {$unionWith:{coll:State.collection.name,pipeline:legacy(scope,'completedSales',1,from,to)}},
    {$unionWith:{coll:Cash.collection.name,pipeline:legacy(scope,'completedSalesSnapshot',2,from,to)}},
    {$unionWith:{coll:WebOrder.collection.name,pipeline:webPipeline(store,from,to)}},
    {$match:{$or:[{id:{$ne:''}},{code:{$ne:''}}]}},
    {$set:{scopeKey:{$concat:[str('$pdv'),'|',{$cond:[{$ne:['$code','']},'$code',{$concat:['id:','$id']}]}]}}},
    {$sort:{priority:1,updatedAt:-1,_id:-1}},
    {$group:{_id:'$scopeKey',row:{$first:'$$ROOT'}}},{$replaceRoot:{newRoot:'$row'}},
    // A cancellation in the authoritative mirror must win over an older
    // copy. Registered/unpaid deliveries are not completed purchases.
    {$match:{rawStatus:{$nin:incomplete},$or:[{saleType:{$ne:'delivery'}},{inventoryProcessed:{$ne:false}}]}},
    {$set:{customerObjectId:{$convert:{input:'$customerId',to:'objectId',onError:null,onNull:null}},doc:cleanDoc('$customerDocument')}},
    {$match:{$or:[{customerObjectId:{$ne:null}},{customerId:'',doc:/^(?:\d{11}|\d{14})$/}]}},
    {$lookup:{from:User.collection.name,localField:'customerObjectId',foreignField:'_id',as:'registeredCustomer',pipeline:[{$match:registeredFilter},{$project:{nome:1,nomeCompleto:1}}]}},
    {$set:{legacyDoc:{$cond:[{$eq:['$customerId','']},'$doc','']}}},
    // Documents are used only when the sale has no customer ID; permit both
    // punctuation formats without ever matching by name.
    {$set:{documentVariants:{$cond:[{$regexMatch:{input:'$legacyDoc',regex:/^\d{11}$/}},['$legacyDoc',{$concat:[{$substrCP:['$legacyDoc',0,3]},'.',{$substrCP:['$legacyDoc',3,3]},'.',{$substrCP:['$legacyDoc',6,3]},'-',{$substrCP:['$legacyDoc',9,2]}]}],{$cond:[{$regexMatch:{input:'$legacyDoc',regex:/^\d{14}$/}},['$legacyDoc',{$concat:[{$substrCP:['$legacyDoc',0,2]},'.',{$substrCP:['$legacyDoc',2,3]},'.',{$substrCP:['$legacyDoc',5,3]},'/',{$substrCP:['$legacyDoc',8,4]},'-',{$substrCP:['$legacyDoc',12,2]}]}],[]]}]}}},
    {$set:{documentVariants:{$cond:[{$gt:[{$size:'$documentVariants'},0]},'$documentVariants',['__no_document__']]}}},
    {$lookup:{from:User.collection.name,localField:'documentVariants',foreignField:'cpf',as:'cpfCustomers',pipeline:[{$match:registeredFilter},{$project:{nome:1,nomeCompleto:1}}]}},
    {$lookup:{from:User.collection.name,localField:'documentVariants',foreignField:'cnpj',as:'cnpjCustomers',pipeline:[{$match:registeredFilter},{$project:{nome:1,nomeCompleto:1}}]}},
    {$set:{registeredCustomer:{$cond:[{$eq:['$customerId','']},{$setUnion:['$cpfCustomers','$cnpjCustomers']},'$registeredCustomer']}}},
    {$match:{$expr:{$eq:[{$size:'$registeredCustomer'},1]}}},
    {$set:{customerId:str({$first:'$registeredCustomer._id'}),customerName:coalesce({$first:'$registeredCustomer.nomeCompleto'},{$first:'$registeredCustomer.nome'},'$customerName')}},
    {$match:{customerName:{$not:/^\s*(consumidor\s+final|cliente\s+n[aã]o\s+informado)\s*$/i}}},
    {$unset:['registeredCustomer','customerObjectId','doc','legacyDoc','documentVariants','cpfCustomers','cnpjCustomers']},
    ...(after?[{$match:{$or:[{createdAt:{$lt:new Date(after[0])}},{createdAt:new Date(after[0]),scopeKey:{$lt:after[1]}}]}}]:[]),
    {$sort:{createdAt:-1,scopeKey:-1}},{$limit:size+1},
  ];
  const rows=await Sale.aggregate(pipeline).option({maxTimeMS:30000,allowDiskUse:true});
  const more=rows.length>size, selected=rows.slice(0,size),last=selected.at(-1);
  return {sales:selected.map(compact),nextCursor:more?Buffer.from(JSON.stringify([last.createdAt,last.scopeKey])).toString('base64url'):''};
}
async function customer(store,id){
  if(!mongoose.isValidObjectId(id))return null;
  const scope=await scopeFor(store),oid=new mongoose.Types.ObjectId(id);
  const u=await User.findOne({_id:oid,...registeredFilter}).select('nomeCompleto nome codigoCliente email celular telefone celularSecundario telefoneSecundario cpf cnpj').lean();
  if(!u)return null;
  const matches=prefix=>{
    const ids=identities.map(k=>({[prefix+k]:{$in:[id,oid]}}));
    const digits=String(u.cpf||u.cnpj||'').replace(/\D/g,'');
    if([11,14].includes(digits.length)){
      const formatted=digits.length===11?digits.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/,'$1.$2.$3-$4'):digits.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/,'$1.$2.$3/$4-$5');
      ids.push({$and:[...identities.map(k=>({[prefix+k]:{$in:[null,'']}})),{$or:documents.map(k=>({[prefix+k]:{$in:[digits,formatted]}}))}]});
    }
    return {$or:ids};
  };
  const match=matches(''),cloudMatch=matches('payload.');
  if(!await Sale.exists({$and:[scope,cloudMatch]})&&!await State.exists({$and:[scope,{completedSales:{$elemMatch:match}}]})
    &&!await Cash.exists({$and:[scope,{completedSalesSnapshot:{$elemMatch:match}}]})
    &&!await WebOrder.exists({'store.id':store,'customer.id':oid,'payment.status':'approved'}))return null;
  const addresses=await Address.find({user:oid}).sort({updatedAt:-1}).limit(25).select('logradouro numero complemento bairro cidade uf cep').lean();
  return {id,name:u.nomeCompleto||u.nome||'',code:String(u.codigoCliente||''),email:u.email||'',whatsapp:'',
    phones:[...new Set([u.celular,u.telefone,u.celularSecundario,u.telefoneSecundario].filter(Boolean))],
    addresses:addresses.map(a=>({street:a.logradouro,number:a.numero,complement:a.complemento,district:a.bairro,city:a.cidade,state:a.uf,zip:a.cep}))};
}
function register(router,authenticateHost,{active,belongs}){
  async function authorize(req,res,next){
    try{
      const id=req.get('x-recontact-operator');
      if(!mongoose.isValidObjectId(id))return res.sendStatus(403);
      const user=await User.findById(id).select('role userGroup empresaPrincipal empresaContratual empresas situacao dataDemissao webAccountStatus masterIdentity').lean();
      if(!active(user)||!belongs(user,req.desktopHost.empresa))return res.sendStatus(403);
      const rule=policy.readable(await policy.effective(req.desktopHost.empresa,user.userGroup))['pdv.customers.recontact'];
      const decision=rule?.decision||rule;
      if(decision==='deny'||(decision!=='allow'&&!['admin','admin_master','franqueado','franqueador'].includes(user.role)))return res.sendStatus(403);
      next();
    }catch(error){next(error);}
  }
  router.get('/recontact/sales',authenticateHost,authorize,async(req,res,next)=>{
    try{res.set('Cache-Control','private, no-store');res.json(await page(req.desktopHost.empresa,req.query));}
    catch(error){if(error.status===400)return res.status(400).json({message:error.message});next(error);}
  });
  router.get('/recontact/customers/:id',authenticateHost,authorize,async(req,res,next)=>{
    try{const record=await customer(req.desktopHost.empresa,req.params.id);res.set('Cache-Control','private, no-store');return record?res.json({customer:record}):res.sendStatus(404);}
    catch(error){next(error);}
  });
}
module.exports={register,page,customer,range,compact};
