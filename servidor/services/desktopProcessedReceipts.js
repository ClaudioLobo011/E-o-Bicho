const {createHash}=require('node:crypto');
function canonical(value){if(Array.isArray(value))return value.map(canonical);if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]));return value;}
const digest=payload=>createHash('sha256').update(JSON.stringify(canonical(payload))).digest('hex');
async function processedReceipts(Event,host,eventIds){
 const ids=Array.isArray(eventIds)?[...new Set(eventIds.filter(x=>typeof x==='string'&&x.length<=128))].slice(0,200):[];
 if(!ids.length)return [];
 const rows=await Event.find({pdv:host.pdv,empresa:host.empresa,host:host._id,eventId:{$in:ids},status:'processed'}).select('eventId type payload').lean();
 return rows.map(r=>({eventId:r.eventId,type:r.type,payloadDigest:digest(r.payload||{})}));
}
module.exports={digest,processedReceipts};
