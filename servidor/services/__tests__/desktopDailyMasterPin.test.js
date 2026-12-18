const { test } = require('node:test');
const assert = require('node:assert/strict');
const { dayKey, dailyPin, verifyDailyPin } = require('../desktopDailyMasterPin');
const { readCredentials } = require('../masterIdentity');
const { createDesktopMasterLogin } = require('../desktopMasterLogin');

test('troca o PIN na meia-noite de São Paulo e não aceita o dia anterior', () => {
  const key = 'a7'.repeat(32);
  const before = new Date('2026-12-04T02:59:59.999Z');
  const after = new Date('2026-12-04T03:00:00.000Z');
  const pin = dailyPin(key,before);
  assert.match(pin,/^[0-9]{6}$/);
  assert.equal(dayKey(before),'2026-12-03');
  assert.equal(dayKey(after),'2026-12-04');
  assert.equal(verifyDailyPin(pin,key,before),true);
  assert.equal(verifyDailyPin(pin,key,after),false);
  assert.equal(verifyDailyPin(pin,'',before),false);
  assert.equal(verifyDailyPin(Number(pin),key,before),false);
});

test('parâmetros do PIN não passam no fluxo web', () => {
  const input = {identifier:'master@example.test',senha:'individual',dailyPin:'004213',gateOnly:true};
  assert.deepEqual(readCredentials({...input,desktop:false}),{identifier:input.identifier,senha:input.senha,token:undefined});
  assert.equal(readCredentials({...input,desktop:true}).dailyPin,'004213');
});

test('a etapa LobosTI só devolve o desafio e não é repassada ao login de funcionários', async () => {
  const calls=[];
  const login=createDesktopMasterLogin({
    User:{}, auth:{
      loadMasterIdentityConfig:()=>({subject:'master'}),
      createAttemptLimiter:()=>({reserve:()=>true,reset(){}}),
      matchesMasterIdentifier:()=>false, readCredentials,
      authenticateWithProvider:async (_config,c)=>{calls.push(c);return {status:c.gateOnly?204:404};},
    },
  });
  assert.deepEqual(await login({identifier:'LobosTI',password:'004213',desktop:true}),{handled:true,gate:true});
  const failed = await login({identifier:'Funcionário',password:'individual',dailyPin:'004213',desktop:true});
  assert.equal(failed.handled,true);
  assert.equal(failed.status,401);
  assert.equal(calls[1].gateOnly,undefined);
});

test('login curto com PIN direto nunca aciona o autenticador, mesmo se o alias for reconhecido como master', async () => {
  const calls=[];
  const login=createDesktopMasterLogin({
    User:{}, auth:{
      loadMasterIdentityConfig:()=>({subject:'master'}),
      createAttemptLimiter:()=>({reserve:()=>true,reset(){}}),
      matchesMasterIdentifier:()=>true, readCredentials,
      authenticateWithProvider:async (_config,c)=>{calls.push(c);return {status:428};},
    },
  });
  assert.deepEqual(await login({identifier:'OperadorCurto',password:'004213',desktop:true}),{handled:false});
  assert.deepEqual(await login({identifier:'OperadorCurto',password:'004213',token:'123456',desktop:true}),{handled:false});
  assert.equal(calls.length,0);
  const conventional = await login({identifier:'master@example.test',password:'senha-individual',desktop:true});
  assert.equal(conventional.code,'MASTER_LOBOSTI_REQUIRED');
  assert.equal(calls.length,0);
  await login({identifier:'OperadorCurto',password:'senha-individual',dailyPin:'004213',desktop:true});
  assert.equal(calls[0].dailyPin,'004213');
});

test('um PIN de funcionário válido não se torna uma sessão master', async t => {
  const mongoose = require('mongoose');
  const User = require('../../models/User');
  const credentials = require('../../utils/desktopCredentials');
  const previous = process.env.DESKTOP_CREDENTIAL_SECRET;
  process.env.DESKTOP_CREDENTIAL_SECRET = 'isolated-desktop-credential-test';
  t.after(() => {
    if (previous === undefined) delete process.env.DESKTOP_CREDENTIAL_SECRET;
    else process.env.DESKTOP_CREDENTIAL_SECRET = previous;
  });
  const pin = '004213';
  let user = { _id: 'employee-test', role: 'funcionario', ...credentials.credentialFields(credentials.username('OperadorCurto'), pin) };
  const selected = () => ({ select: () => ({ lean: async () => user }) });
  t.mock.method(User, 'findOne', selected);
  t.mock.method(User, 'findById', selected);
  const attempts = mongoose.model('DesktopLoginAttempt');
  t.mock.method(attempts, 'findByIdAndUpdate', () => ({ lean: async () => ({count:1}) }));
  t.mock.method(attempts, 'deleteOne', async () => ({}));
  assert.equal((await credentials.authenticate('OperadorCurto', pin, 'test')).user.role, 'funcionario');
  assert.equal((await credentials.authenticate('OperadorCurto', '999999', 'test')).user, null);
  const session = credentials.sign(user, 'compras', 'test');
  assert.notEqual((await credentials.verify(session, 'compras', 'test')).master, true);
  user = { ...user, role: 'admin_master' };
  assert.equal((await credentials.authenticate('OperadorCurto', pin, 'test')).user, null);
  await assert.rejects(credentials.verify(session, 'compras', 'test'), /revogada/);
});
