'use strict';

const express = require('express');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const requireAuth = require('../middlewares/requireAuth');
const { DEFAULT_COMPANY, getCompany } = require('../../scripts/core/config');
const credentials = require('../utils/desktopCredentials');

const router = express.Router();
const futureApps = Object.freeze(['rh', 'fiscal', 'financeiro']);
const desktopApps = new Set(['compras', 'retaguarda', ...futureApps]);
const desktopRoles = new Set(['admin', 'admin_master']);
const staffRoles = new Set([...desktopRoles, 'funcionario', 'franqueado', 'franqueador']);
let verifiedDatabase = null;

async function checkDatabaseAccess() {
  verifiedDatabase = null;
  if (!['production', 'staging'].includes(process.env.COMPRAS_DESKTOP_ENV)) return false;
  const expected = getCompany(process.env.SITE_EMPRESA || DEFAULT_COMPANY).database;
  const connection = mongoose.connection;
  if (connection.readyState !== 1 || connection.db?.databaseName !== expected) return false;
  try {
    const status = await connection.getClient().db('admin').command({ connectionStatus: 1 });
    const roles = status.authInfo?.authenticatedUserRoles;
    if (roles?.length !== 1 || roles[0].role !== 'readWrite' || roles[0].db !== expected) return false;
    await credentials.ensureIndexes();
    verifiedDatabase = expected;
    return true;
  } catch {
    return false;
  }
}

const sessionPaths = {
  compras: /^\/api\/(?:admin\/(?:screen-security|products\/bulk)|stores|accounting-accounts|suppliers|transfers|deposits|inventory-adjustments|inventory-movement-logs|products|categories|receiving|purchase\/nfe\/drafts|bank-accounts|fiscal\/(?:cfop|rules|default-rules))(?:\/|$)/,
  retaguarda: /^\/api\/(?:stores|pdvs|products|categories|promocoes|banners|vehicles|delivery-zones|admin\/(?:screen-security|products\/bulk|produtos\/imagens|servicos|downloads)|func\/(?:clientes|pets)|orders\/web|integrations\/(?:external|whatsapp)|jobs\/import-products|retaguarda-desktop\/(?:orders|campaigns|support)|desktop\/pdvs|fiscal\/default-rules|bank-accounts|accounting-accounts|deposits|suppliers|printers)(?:\/|$)/,
  rh: /^\/api\/(?:stores|admin\/(?:screen-security|funcionarios|grupos-usuarios|comissoes-profissionais|comissoes\/fechamentos)|addresses|func\/comissoes)(?:\/|$)/,
};

async function desktopSession(req, res, next) {
  const client = req.get('X-EoBicho-Desktop-App');
  if (!client) return next();
  const identity = currentIdentity();
  const pathname = req.path;
  const access = pathname === '/api/' + client + '-desktop/access';
  if (!desktopApps.has(client) || clientBinding(req, identity) !== 200
      || (!access && pathname !== '/api/auth/check' && !sessionPaths[client]?.test(pathname))) {
    return res.status(403).json({ message: 'Operação indisponível para esta sessão do executável.' });
  }
  if (client === 'rh' && /\/comissoes\/fechamentos(?:\/|$)/.test(pathname) && !['GET', 'HEAD'].includes(req.method)
      && !(req.method === 'POST' && pathname === '/api/admin/comissoes/fechamentos')) {
    return res.status(403).json({ message: 'Esta operação de fechamento não está disponível no RH.' });
  }
  try {
    const token = (req.get('Authorization') || '').replace(/^Bearer /i, '');
    const claims = await credentials.verify(token, client, identity.companyId + ':' + identity.environment);
    // Existing route middleware receives an internal token that is never returned to the caller.
    req.headers.authorization = 'Bearer ' + jwt.sign({ id: claims.id }, process.env.JWT_SECRET, { expiresIn: '30s' });
    req.desktopPinSession = true;
    return next();
  } catch {
    return res.status(401).json({ message: 'Entre novamente no executável.' });
  }
}

function currentIdentity() {
  const companyId = process.env.SITE_EMPRESA || DEFAULT_COMPANY;
  const company = getCompany(companyId);
  const environment = process.env.COMPRAS_DESKTOP_ENV;
  const ready = ['production', 'staging'].includes(environment)
    && mongoose.connection.readyState === 1
    && mongoose.connection.db?.databaseName === company.database
    && verifiedDatabase === company.database;
  return { companyId, name: company.name, environment, ready, logoDataUrl: require('../services/desktopBranding').companyLogo(company) };
}

function requireDesktopAdmin(req, res, next) {
  if (!desktopRoles.has(req.user?.originalRole)) {
    return res.status(403).json({ message: 'O aplicativo requer uma conta administrativa desta empresa.' });
  }
  return next();
}

function clientBinding(req, identity) {
  if (!identity.ready) return 503;
  return req.get('X-EoBicho-Company') === identity.companyId && req.get('X-EoBicho-Environment') === identity.environment ? 200 : 409;
}

function requireCompany(req, res, next) {
  const status = clientBinding(req, currentIdentity());
  if (status === 503) return res.status(status).json({ message: 'O banco da empresa ainda não foi validado.' });
  if (status === 409) return res.status(status).json({ message: 'A estação está vinculada a outra empresa ou ambiente.' });
  return requireAuth(req, res, () => {
    if (!staffRoles.has(req.user.originalRole)) {
      return res.status(403).json({ message: 'O aplicativo requer uma conta de colaborador desta empresa.' });
    }
    return next();
  });
}

function auditBinding(value) {
  if (!value || !/^[a-z0-9_-]{1,80}$/.test(value.companyId) || !['production', 'staging'].includes(value.environment)) return null;
  try {
    const url = new URL(value.url);
    if (url.protocol !== 'https:' || url.origin !== value.url || value.url.length > 400) return null;
    return { companyId: value.companyId, environment: value.environment, url: value.url };
  } catch {
    return null;
  }
}

router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

router.get('/identity', (_req, res) => {
  const identity = currentIdentity();
  if (!identity.ready) return res.status(503).json({ message: 'Banco ou ambiente do aplicativo indisponível para esta empresa.' });
  return res.json(identity);
});

router.get('/access', requireCompany, (req, res) => res.json({
  ok: true, canChangeBinding: !req.desktopPinSession && desktopRoles.has(req.user.originalRole),
}));

router.post('/login', async (req, res, next) => {
  const identity = currentIdentity();
  const status = clientBinding(req, identity);
  const client = req.baseUrl.match(/^\/api\/([a-z]+)-desktop$/)?.[1];
  if (status !== 200) return res.status(status).json({ message: 'Vínculo da estação indisponível ou incorreto.' });
  if (!desktopApps.has(client)) return res.sendStatus(404);
  try {
    const result = await credentials.authenticate(req.body?.username, req.body?.pin, req.ip);
    if (result.limited) return res.status(429).json({ message: 'Muitas tentativas. Aguarde alguns minutos antes de tentar novamente.' });
    const user = result.user;
    if (!user) return res.status(401).json({ message: 'Usuário ou senha inválidos.' });
    return res.json({
      token: credentials.sign(user, client, identity.companyId + ':' + identity.environment),
      user: { id: user._id, nome: user.nomeCompleto || user.nomeContato || user.razaoSocial, email: user.email, role: user.role },
    });
  } catch (error) {
    return next(error);
  }
});

router.post('/binding-change', requireCompany, requireDesktopAdmin, async (req, res, next) => {
  const from = auditBinding(req.body?.from);
  const to = auditBinding(req.body?.to);
  const identity = currentIdentity();
  if (!from || !to || from.companyId !== identity.companyId || from.environment !== identity.environment) {
    return res.status(400).json({ message: 'Vínculo de origem ou destino inválido.' });
  }
  try {
    const application = req.baseUrl.match(/^\/api\/([a-z]+)-desktop$/)?.[1];
    if (!desktopApps.has(application)) return res.sendStatus(404);
    const result = await mongoose.connection.db.collection('comprasdesktopbindingchanges').insertOne({
      from, to, authorId: req.user.id, authorizedAt: new Date(), appliedAt: null,
      application,
    });
    return res.status(201).json({ changeId: String(result.insertedId) });
  } catch (error) {
    return next(error);
  }
});

router.post('/binding-change/:id/applied', requireCompany, requireDesktopAdmin, async (req, res, next) => {
  if (!/^[a-f0-9]{24}$/i.test(req.params.id)) return res.sendStatus(400);
  try {
    const result = await mongoose.connection.db.collection('comprasdesktopbindingchanges').updateOne(
      { _id: new mongoose.Types.ObjectId(req.params.id), authorId: req.user.id, appliedAt: null },
      { $set: { appliedAt: new Date() } },
    );
    return res.status(result.matchedCount ? 200 : 404).json({ ok: !!result.matchedCount });
  } catch (error) {
    return next(error);
  }
});

function protectDesktopOperations(req, res, next) {
  const desktopClient = req.get('X-EoBicho-Admin-Client');
  if (desktopClient && !futureApps.includes(desktopClient)) {
    return res.status(400).json({ message: 'Aplicativo administrativo inválido.' });
  }
  if (!desktopClient && req.get('X-EoBicho-Compras-Client') !== '1') return next();
  return requireCompany(req, res, next);
}

module.exports = { router, checkDatabaseAccess, desktopSession, protectDesktopOperations, requireCompany, futureApps };
