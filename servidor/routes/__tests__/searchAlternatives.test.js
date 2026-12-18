const {test,before,after}=require('node:test'),assert=require('node:assert/strict');
const mongoose=require('mongoose'),express=require('express'),request=require('supertest');
const {MongoMemoryServer}=require('mongodb-memory-server');
const Product=require('../../models/Product');
const {wildcardRegex}=require('../../utils/searchWildcard');
const app=express();app.use('/products',require('../products'));
let mongo;
before(async()=>{mongo=await MongoMemoryServer.create();await mongoose.connect(mongo.getUri());});
after(async()=>{await mongoose.disconnect();await mongo?.stop();});
test('text filters preserve OR alternatives and escape literal regex symbols',()=>{
  const names=['Claudio Henrique','Marco Antonio','Jose Moura'];
  assert.deepEqual(names.filter(n=>wildcardRegex('Cla*Henr+Marc*Anto').test(n)),names.slice(0,2));
  assert.equal(wildcardRegex('a.b+xyz').test('axb'),false);
  assert.equal(wildcardRegex('Golden+*').test('Premier'),false);
});
test('online catalogue applies complete alternatives before returning results and honours visibility',async()=>{
  const names=['Quatree Select Senior','Fórmula Natural Senior','Golden Senior','Golden Adulto','Premier Senior','Golden Senior Oculto'];
  for(let i=0;i<names.length;i++)await Product.create({cod:String(50000+i),nome:names[i],codbarras:String(123450000+i),custo:1,venda:20,naoMostrarNoSite:i===5});
  const q='Quatree*Senio+Formula*nat*senior+Golden*senior';
  const expected=names.slice(0,3).sort();
  const quick=await request(app).get('/products/search').query({q}).expect(200);
  assert.deepEqual(quick.body.products.map(p=>p.nome).sort(),expected);
  const paged=await request(app).get('/products').query({search:q,limit:20}).expect(200);
  assert.deepEqual(paged.body.products.map(p=>p.nome).sort(),expected);
  const brands=await request(app).get('/products/search').query({q:'golden+formula+premier'}).expect(200);
  assert.deepEqual(brands.body.products.map(p=>p.nome).sort(),names.slice(1,5).sort());
});
