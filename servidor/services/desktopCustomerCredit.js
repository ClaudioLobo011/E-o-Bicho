const ledger = require('./customerCreditLedger');
const User = require('../models/User');
const holds = require('./desktopCreditHolds');
function register(router, authenticateHost) {
  const handle = operation => async (req, res) => {
    try { return res.json(await operation(req)); }
    catch (error) { return res.status(error.status || 503).json({ message: error.message, code: error.code || 'CUSTOMER_CREDIT_UNAVAILABLE' }); }
  };
  // One compact bootstrap, scoped to the same customers as the desktop directory.
  // Subsequent balances (including zero) ride the normal customer change stream.
  router.get('/customer-credit-snapshot', authenticateHost, handle(async req => {
    const rows = await User.find({ valorPendente: { $gt: 0 },
      $or: [{ role:'cliente' }, { codigoCliente:{ $exists:true,$ne:null } }] })
      .select(holds.select).lean();
    return { credits:rows.map(row=>({id:String(row._id),pendingAmount:row.valorPendente,updatedAt:row.updatedAt,hold:holds.snapshot(row,req.desktopHost)})) };
  }));
  router.get('/customer-credit/:customerId', authenticateHost, handle(req => ledger.balance(req.params.customerId)));
  router.post('/customer-credit-release',authenticateHost,handle(req =>
    holds.release(req.desktopHost,req.body.customerId,req.body.target)));
  for (const action of ['use', 'reverse']) router.post(`/customer-credit/${action}`, authenticateHost, handle(async req => {
    const input={scope:`pdv:${req.desktopHost.pdv}`,eventId:String(req.body?.eventId||''),
      customerId:String(req.body?.customerId||''),amount:req.body?.amount};
    try {return await ledger[action](input);}
    catch(error){
      if(action!=='use'||error.code!=='CUSTOMER_CREDIT_INSUFFICIENT')throw error;
      await holds.requestFree(req.app.get('socketio'),input.customerId,Math.round(input.amount*100));
      return ledger.use(input);
    }
  }));
}
module.exports = { register };
