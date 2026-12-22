'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const express = require('express');
const bcrypt = require('bcryptjs');
const { getCompany } = require('../../../scripts/core/config');

test('Compras, Retaguarda e RH preservam o login de funcionário sem herdar o master', { timeout: 90000 }, async t => {
  const database = getCompany().database;
  const password = 'WebPassword-local-fixture-42';
  const pin = '654317';
  const dbPassword = randomBytes(16).toString('hex');
  const mongo = await MongoMemoryServer.create({
    auth: { enable: true, extraUsers: [{ createUser: 'desktopqa', pwd: dbPassword, database, roles: [{ role: 'readWrite', db: database }] }] },
  });
  const configDir = await fs.mkdtemp(path.join(os.tmpdir(), 'desktop-unified-login-'));
  let server;
  t.after(async () => {
    server?.close();
    await mongoose.disconnect();
    await mongo.stop();
    await fs.unlink(path.join(configDir, 'master.json')).catch(() => {});
    await fs.rmdir(configDir);
  });
  process.env.SITE_EMPRESA = 'e_o_bicho';
  process.env.COMPRAS_DESKTOP_ENV = 'staging';
  process.env.JWT_SECRET = randomBytes(32).toString('hex');
  process.env.DESKTOP_CREDENTIAL_SECRET = randomBytes(32).toString('hex');
  process.env.DESKTOP_DAILY_MASTER_SECRET = randomBytes(32).toString('hex');
  const masterId = new mongoose.Types.ObjectId();
  const api = express();
  api.use(express.json());
  server = api.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  process.env.MASTER_AUTH_CONFIG_FILE = path.join(configDir, 'master.json');
  await fs.writeFile(process.env.MASTER_AUTH_CONFIG_FILE, JSON.stringify({
    subject: String(masterId), origin, email: 'master@desktop.test', secret: randomBytes(32).toString('base64url'),
  }));
  const uri = new URL(mongo.getUri(database));
  uri.username = 'desktopqa';
  uri.password = dbPassword;
  uri.searchParams.set('authSource', database);
  await mongoose.connect(uri.toString(), { dbName: database });
  const desktop = require('../comprasDesktop');
  const User = require('../../models/User');
  const Store = require('../../models/Store');
  const credentials = require('../../utils/desktopCredentials');
  const requireAuth = require('../../middlewares/requireAuth');
  const authMiddleware = require('../../middlewares/authMiddleware');
  const authorizeRoles = require('../../middlewares/authorizeRoles');
  const storeId = new mongoose.Types.ObjectId();
  await Store.collection.insertOne({ _id: storeId, nome: 'Vila QA' });
  await User.collection.insertMany([{
    _id: masterId, email: 'master@desktop.test', role: 'admin_master', nomeCompleto: 'Master QA',
    empresas: [storeId], grupos: ['admin'], senha: await bcrypt.hash(password, 4),
    totpEnabled: true, totpSecretEnc: 'fixture-desktop-does-not-use-the-totp-secret',
    ...credentials.credentialFields(credentials.username('clobo'), pin),
  }, {
    email: 'staff@desktop.test', role: 'funcionario', nomeCompleto: 'Staff QA',
    empresas: [storeId], senha: await bcrypt.hash(password, 4),
  }]);
  assert.equal(await desktop.checkDatabaseAccess(), true);

  api.use(desktop.desktopSession);
  api.use('/api/auth', require('../auth'));
  api.use('/api/compras-desktop', desktop.router);
  api.use('/api/retaguarda-desktop', require('../retaguardaDesktop').router);
  api.use('/api/rh-desktop', desktop.router);
  for(const name of ['financeiro','fiscal']) api.use('/api/'+name+'-desktop', desktop.router);
  api.get('/api/auth/probe', authMiddleware, (req, res) => res.json(req.user));
  api.get('/api/stores/probe', requireAuth, (req, res) => res.json(req.user));
  api.get('/api/stores/master-only', requireAuth, authorizeRoles('admin_master'), (_req, res) => res.sendStatus(200));
  api.use('/api/desktop', require('../pdvDesktop'));
  const hostToken = randomBytes(32).toString('hex');
  await require('../../models/PdvDesktopHost').create({empresa:storeId,pdv:new mongoose.Types.ObjectId(),status:'active',
    tokenHash:require('node:crypto').createHash('sha256').update(hostToken).digest('hex')});
  const binding = { 'X-EoBicho-Company': 'e_o_bicho', 'X-EoBicho-Environment': 'staging' };
  const post = (route, body, headers = {}) => fetch(origin + route,
    { method: 'POST', headers: { ...binding, ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const hostHeaders = {'X-Desktop-Token':hostToken};
  const roster = () => fetch(origin+'/api/desktop/local-operators',{headers:hostHeaders}).then(r=>r.json());
  assert.equal((await roster()).localSettingsOwner,String(masterId));
  const body={identifier:'clobo',password:pin,desktop:true,masterAccess:true};
  assert.equal((await post('/api/desktop/operator-login',body)).status,401);
  const session = await post('/api/desktop/operator-login',body,hostHeaders).then(r=>r.json());
  assert.equal(session.desktopSimpleMaster,true);
  assert.equal(session.operator.masterIdentity,true);
  const apps = ['compras', 'retaguarda', 'rh'];
  const daily = require('../../services/desktopDailyMasterPin').dailyPin(process.env.DESKTOP_DAILY_MASTER_SECRET);
  let token;
  for (const app of apps) {
    const root = '/api/' + app + '-desktop';
    const identityResponse = await fetch(origin + root + '/identity');
    assert.equal(identityResponse.status, 200, app + ' ' + await identityResponse.clone().text());
    const identity = await identityResponse.json();
    assert.equal(identity.unifiedDesktopLogin, true);
    for (const input of [
      { username: 'clobo', pin: password }, { username: 'clobo', pin },
      { username: 'master@desktop.test', pin: password }, { username: 'staff@desktop.test', pin: password },
    ]) {
      const login = await post(root + '/login', input);
      assert.equal(login.status, 200, app + ' ' + await login.clone().text());
      const result = await login.json();
      assert.equal(result.user.role, 'funcionario');
      assert.equal(require('jsonwebtoken').decode(result.token).exp,undefined,'a sessão do aplicativo não expira pelo relógio');
      const session = { ...binding, Authorization: 'Bearer ' + result.token, 'X-EoBicho-Desktop-App': app, 'X-Admin-Master-Active': '1' };
      const access = await fetch(origin + root + '/access', { headers: session }).then(r => r.json());
      assert.deepEqual(access, { ok: true, canChangeBinding: false, ...(app === 'compras' ? { labelTemplates: true } : {}) });
      if (input.username === 'staff@desktop.test') {
        const url = origin + root + '/label-templates';
        const call = (method, body, path = '', extra = {}) => fetch(url + path, {
          method, headers: { ...session, 'Content-Type': 'application/json', ...extra }, body: JSON.stringify(body),
        });
        if (app !== 'compras') {
          assert.equal((await call('GET')).status, 403);
        } else {
          const model = {
            name: 'Três colunas', width: 31, height: 17, columns: 3, rows: 1, gapX: 2, gapY: 0, marginX: 1.5, marginY: 0,
            fields: [{ kind: 'venda', x: 1, y: 1, w: 29, h: 5, align: 'center', bold: true, size: 10, text: '' }],
          };
          assert.equal((await call('GET', undefined, '', { 'X-EoBicho-Company': 'other' })).status, 403);
          assert.equal((await call('POST', { ...model, columns: 12 })).status, 400);
          assert.equal((await call('POST', { ...model, fields: [{ ...model.fields[0], x: 20 }] })).status, 400);
          const created = await call('POST', model);
          assert.equal(created.status, 201);
          const { item } = await created.json();
          assert.deepEqual(item, { ...model, code: '1', version: 1 });
          assert.equal((await call('POST', { ...model, name: model.name.toUpperCase() })).status, 409);
          assert.deepEqual(await call('GET').then(r => r.json()), { items: [item] });
          const updated = await call('PUT', { ...item, gapX: 1 }, '/1').then(r => r.json());
          assert.deepEqual(updated.item, { ...item, gapX: 1, version: 2 });
          assert.equal((await call('PUT', item, '/1')).status, 409);
          assert.equal((await call('DELETE', item, '/1')).status, 409);
          const Setting = require('../../models/Setting');
          const key = 'admin_screen_security:' + storeId;
          const screen = '/pages/admin/admin-compras-tipos-etiqueta.html';
          await Setting.create({ key, value: { rules: { [screen]: { block: true } } } });
          assert.equal((await call('DELETE', updated.item, '/1')).status, 403);
          assert.equal((await call('GET')).status, 200);
          await Setting.deleteOne({ key });
          assert.equal((await call('DELETE', updated.item, '/1')).status, 200);
          assert.deepEqual(await call('GET').then(r => r.json()), { items: [] });
        }
      }
      for (const route of ['/api/auth/check', '/api/stores/probe']) {
        const state = await fetch(origin + route, { headers: session }).then(r => r.json());
        const user = state.user || state;
        assert.equal(user.role, 'funcionario');
        assert.equal(user.originalRole, 'funcionario');
        if (route === '/api/stores/probe') assert.deepEqual(user.storeIds, [String(storeId)]);
      }
      assert.equal((await fetch(origin + '/api/stores/master-only', { headers: session })).status, 403);
      assert.equal((await post(root + '/binding-change', {}, session)).status, 403);
      assert.equal((await fetch(origin + '/api/auth/check', { headers: { Authorization: session.Authorization } })).status, 403);
      assert.equal((await fetch(origin + '/api/auth/check', { headers: { ...session, 'X-EoBicho-Desktop-App': apps.find(a => a !== app) } })).status, 401);
      if (input.username === 'clobo') token = session;
    }
    const direct = await post(root+'/login',{username:'clobo',pin,masterAccess:true}).then(r=>r.json());
    assert.equal(direct.desktopSimpleMaster,true);
    assert.equal(direct.user.role,'admin_master');
    assert.equal(direct.challenge,undefined);
    const gate = await post(root + '/login', { username: 'LobosTI', pin: daily });
    assert.equal(gate.status, 200);
    assert.deepEqual(await gate.json(), { challenge: 'LOBOSTI_MASTER_LOGIN' });
    assert.equal((await post(root + '/login', { username: 'clobo', pin, dailyPin: daily })).status, 401);
    const master = await post(root + '/login', { username: 'clobo', pin: password, dailyPin: daily }).then(r => r.json());
    assert.equal(master.desktopDailyMaster, true);
    assert.equal(master.user.role, 'admin_master');
    assert.equal(require('jsonwebtoken').decode(master.token).exp,undefined);
    const headers = { ...binding, Authorization: 'Bearer ' + master.token, 'X-EoBicho-Desktop-App': app };
    assert.deepEqual(await fetch(origin + root + '/access', { headers }).then(r => r.json()), {
      ok: true, canChangeBinding: true, ...(app === 'compras' ? { labelTemplates: true } : {}),
    });
    assert.equal((await fetch(origin + '/api/stores/master-only', { headers })).status, 200);
  }
  for(const name of ['financeiro','fiscal']) {
    const response = await post('/api/'+name+'-desktop/login',{username:'clobo',pin,masterAccess:true});
    assert.equal((await response.json()).desktopSimpleMaster,true);
  }
  await User.collection.updateOne({ _id: masterId }, { $set: { empresas: [] } });
  assert.equal((await roster()).localSettingsOwner,undefined);
  assert.equal((await fetch(origin + '/api/auth/check', { headers: token })).status, 403);
  assert.equal((await post('/api/rh-desktop/login', { username: 'clobo', pin })).status, 401);
});
