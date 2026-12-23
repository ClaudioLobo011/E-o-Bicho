const User = require('../models/User');
const hostKey = host => {
  const id = String(host?._id || host || '');
  if (!/^[a-f0-9]{24}$/i.test(id)) throw Error('Servidor do crédito inválido.');
  return id;
};
const field = host => 'desktopCreditHolds.' + hostKey(host);
const held = row => (row?.issued || 0) - (row?.spent || 0) - (row?.released || 0);
const select = '+desktopCreditHolds valorPendente updatedAt';
function snapshot(user,host) {
  const entries = user.desktopCreditHolds || {};
  const own = entries[hostKey(host)] || {};
  return {issued:own.issued||0,spent:own.spent||0,released:own.released||0,
    reserved:Object.values(entries).reduce((sum,row)=>sum+held(row),0)};
}
function available(user) {
  return Math.round(Number(user.valorPendente || 0)*100) -
    Object.values(user.desktopCreditHolds||{}).reduce((sum,row)=>sum+held(row),0);
}
async function debit(customerId,cents,session,origin) {
  // The read and update are in the ledger transaction. Concurrent writes to
  // this customer cause MongoDB to retry against the new balance.
  const user=await User.findById(customerId).select(select).session(session).lean();
  if(!user || Math.round(user.valorPendente*100)<cents) return null;
  if(origin ? held(user.desktopCreditHolds?.[hostKey(origin)])<cents : available(user)<cents) return null;
  const path=origin && field(origin)+'.spent';
  return User.findByIdAndUpdate(customerId,[{$set:{
    valorPendente:{$round:[{$subtract:['$valorPendente',cents/100]},2]},
    ...(path?{[path]:{$add:[{$ifNull:['$'+path,0]},cents]}}:{})
  }}],{new:true,session}).select(select);
}
async function release(host,customerId,target) {
  if(!Number.isSafeInteger(target)||target<=0) throw Error('Liberação inválida.');
  const path=field(host);
  const user=await User.findOneAndUpdate({_id:customerId,
    [path+'.issued']:{$exists:true},
    $expr:{$gte:[{$subtract:['$'+path+'.issued',{$ifNull:['$'+path+'.spent',0]}]},target]}
  },{$max:{[path+'.released']:target}},{new:true}).select(select).lean();
  if(!user)throw Error('Reserva alterada. Sincronize novamente.');
  return snapshot(user,host);
}
async function requestFree(io,customerId,cents) {
  if(!io) return;
  const user=await User.findById(customerId).select(select).lean();
  if(!user || Math.round(user.valorPendente*100)<cents)return;
  let need=cents-available(user);
  if(need<=0)return;
  for(const [id,row] of Object.entries(user.desktopCreditHolds||{})){
    const amount=Math.min(need,held(row));
    if(amount<=0)continue;
    const socket=[...io.sockets.sockets.values()].find(s=>s.data?.desktopSyncHost?.hostId===id);
    if(!socket)continue;
    // An ACK alone never authorizes spending: only an authenticated POST
    // from the issuer changes the reservation, then debit() rechecks it.
    const ok=await new Promise(resolve=>socket.timeout(3500).emit('desktop:release-credit',
      {customerId,hostId:id,cents:amount,released:row.released||0},(err,result)=>resolve(!err&&result?.ok)));
    if(ok)need-=amount;
    if(need<=0)break;
  }
}
module.exports={snapshot,available,field,debit,release,requestFree,select};
