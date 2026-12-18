'use strict';
const {createHmac,randomBytes,scryptSync,scrypt}=require('node:crypto');
const derive=require('node:util').promisify(scrypt);

function pinFields(pin) {
  const salt=randomBytes(16).toString('hex');
  return salt+':'+scryptSync(pin,salt,64).toString('hex');
}

// Called only after a successful check of the original PIN. A concurrent
// change of PIN must never make a previous credential valid again.
async function migratePin(User,user,pin) {
  if (!user?._id || !user.desktopPinHash || user.desktopOfflinePin || user.masterIdentity) return;
  const salt=randomBytes(16).toString('hex');
  const digest=await derive(pin,salt,64);
  await User.updateOne({_id:user._id,desktopPinHash:user.desktopPinHash,desktopOfflinePin:{$exists:false}},
    {$set:{desktopOfflinePin:salt+':'+digest.toString('hex')}});
}

function operator(user, host, rules, name) {
  const id=String(user._id);
  const context=JSON.stringify(['local-v1',String(host._id),String(host.pdv),id]);
  const verifier=(key,kind)=>createHmac('sha512',key).update(context+':'+kind).digest('hex');
  const password=/^\$2[aby]\$(0[4-9]|1[0-4])\$[./a-zA-Z0-9]{53}$/.test(user.senha||'') ? user.senha : '';
  const alias=user.desktopUsernameKey || '';
  const pin=alias && user.desktopPinHash && /^([0-9a-f]{32}):([0-9a-f]{128})$/.exec(user.desktopOfflinePin||'');
  const operational=user.role==='admin_master';
  const phone=String(user.celularNormalizado || user.celular || '').replace(/\D/g,'').replace(/^55(?=\d{10,11}$)/,'');
  const identifiers=[alias,user.email,user.cpf,user.cnpj];
  if (/^\d{10,11}$/.test(phone)) identifiers.push(phone,'55'+phone);
  return {id,name,email:user.email||'',role:operational?'funcionario':user.role,operational,
    groups:operational?[]:user.grupos||[],rules,identifiers:identifiers.filter(Boolean).map(String),
    passwordSalt:password.slice(0,29),passwordHash:password?verifier(password,'password'):'',
    alias,pinSalt:pin?pin[1]:'',pinHash:pin?verifier(pin[2],'pin'):'',legacyPin:Boolean(alias&&user.desktopPinHash&&!pin)};
}

async function roster(host,{User,roles,active,belongs,policy,name}) {
  const store=host.empresa;
  if(!store || !host.pdv || !host._id) throw Error('Pareamento incompleto.');
  const users=await User.find({role:{$in:Array.from(roles)},masterIdentity:{$ne:true},
    $or:[{empresaPrincipal:store},{empresaContratual:store},{empresas:store}]})
    .select('+desktopUsernameKey +desktopPinHash +desktopOfflinePin senha _id role grupos userGroup email cpf cnpj celular celularNormalizado nomeCompleto nomeContato razaoSocial situacao dataDemissao webAccountStatus masterIdentity empresaPrincipal empresaContratual empresas').lean();
  const groups=new Map(),operators=[];
  for(const user of users) {
    if(!roles.has(user.role)||!active(user)||!belongs(user,store)||user.masterIdentity) continue;
    const key=String(user.userGroup||'');
    if(!groups.has(key))groups.set(key,policy.readable(await policy.effective(store,user.userGroup)));
    operators.push(operator(user,host,groups.get(key),name(user)));
  }
  return {version:1,complete:true,hostId:String(host._id),pdvId:String(host.pdv),companyId:String(store),operators};
}
module.exports={roster,pinFields,migratePin};
