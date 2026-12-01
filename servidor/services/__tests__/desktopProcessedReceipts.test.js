const test=require('node:test'),assert=require('node:assert/strict');
const {digest,processedReceipts}=require('../desktopProcessedReceipts');
test('receipts are scoped to host, company, PDV and processed state',async()=>{
 let filter;const Event={find:q=>{filter=q;return {select:()=>({lean:async()=>[{eventId:'a',type:'appointment.created',payload:{z:1,a:2}}]})}}};
 const receipts=await processedReceipts(Event,{pdv:'p',empresa:'s',_id:'h'},['a','a',null]);
 assert.deepEqual(filter,{pdv:'p',empresa:'s',host:'h',eventId:{$in:['a']},status:'processed'});
 assert.equal(receipts[0].payloadDigest,digest({a:2,z:1}));
});
