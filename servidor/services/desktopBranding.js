const fs=require('node:fs');
const path=require('node:path');
function companyLogo(company){
 const configured=String(company.logo||'');
 if(!/^\/public\/image\/[a-zA-Z0-9_.-]+$/.test(configured))return '';
 const relative=configured.replace(/\.svg$/i,'.png');
 try{const file=path.join(__dirname,'../..',relative.slice(1)),bytes=fs.readFileSync(file);if(bytes.length>2000000||!bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return '';return 'data:image/png;base64,'+bytes.toString('base64');}catch{return '';}
}
module.exports={companyLogo};
