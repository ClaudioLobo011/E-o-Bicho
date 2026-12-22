'use strict';

const express = require('express');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const requireAuth = require('../middlewares/requireAuth');
const { bindOperationalIdentity } = require('../middlewares/desktopOperationalIdentity');
const Store = require('../models/Store');
const NfeEmissionDraft = require('../models/NfeEmissionDraft');
const { hasAdminMasterGlobalAccess } = require('../utils/adminMasterMode');
const { DEFAULT_COMPANY, getCompany } = require('../../scripts/core/config');
const credentials = require('../utils/desktopCredentials');
const desktopMasterLogin=require('../services/desktopMasterLogin').createDesktopMasterLogin({User:require('../models/User')});

const router = express.Router();
const futureApps = Object.freeze(['rh', 'fiscal', 'financeiro']);
const desktopApps = new Set(['compras', 'retaguarda', ...futureApps]);
const unifiedLoginApps = new Set(['compras', 'retaguarda', 'rh', 'financeiro', 'fiscal']);
const desktopRoles = new Set(['admin', 'admin_master']);
const staffRoles = new Set([...desktopRoles, 'funcionario', 'franqueado', 'franqueador']);
const productSupportPath = /^\/api\/(?:jobs\/import-products|admin\/produtos\/imagens)(?:\/|$)/i;
const customerSupportPath = /^\/api\/func\/(?:clientes\/(?:importar-lote|lookup-codigo-antigo)|pets\/importar-lote)(?:\/|$)/i;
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
  compras: /^\/api\/(?:compras-desktop\/label-templates|admin\/(?:screen-security|products\/bulk|produtos\/imagens)|jobs\/import-products|promocoes|stores|accounting-accounts|suppliers|transfers|deposits|inventory-adjustments|inventory-movement-logs|products|categories|receiving|purchase\/nfe\/drafts|bank-accounts|fiscal\/(?:cfop|rules|default-rules))(?:\/|$)/,
  retaguarda: /^\/api\/(?:stores|pdvs|products|categories|promocoes|banners|vehicles|delivery-zones|admin\/(?:screen-security|products\/bulk|produtos\/imagens|servicos|downloads)|func\/(?:clientes|pets)|orders\/web|integrations\/(?:external|whatsapp)|jobs\/import-products|retaguarda-desktop\/(?:orders|campaigns|support)|reports\/(?:billing|pdv-sales|products-sold)|desktop\/pdvs|fiscal\/default-rules|bank-accounts|accounting-accounts|deposits|suppliers|printers)(?:\/|$)/,
  rh: /^\/api\/(?:stores|admin\/(?:screen-security|funcionarios|grupos-usuarios|comissoes-profissionais|comissoes\/fechamentos)|addresses|func\/comissoes)(?:\/|$)/,
};

const objectId = '[a-f0-9]{24}';
const financeiroPaths = {
  GET: [
    /^\/api\/(?:stores(?:\/allowed)?|admin\/screen-security|reports\/(?:billing|pdv-sales|products-sold))$/,
    new RegExp('^/api/(?:pdvs(?:/' + objectId + '(?:/caixas)?)?|products(?:/' + objectId + ')?)$', 'i'),
    new RegExp('^/api/(?:accounting-accounts|bank-accounts|payment-methods|accounts-payable|accounts-receivable)(?:/' + objectId + '|/(?:options|agenda|parties))?$', 'i'),
    /^\/api\/admin\/comissoes\/(?:config\/data|fechamentos(?:\/(?:stores|professionals|report|analytics|preview))?)$/,
    new RegExp('^/api/admin/comissoes/fechamentos/' + objectId + '/(?:details|receipt|resumo-servicos)$', 'i'),
    new RegExp('^/api/integrations/external/' + objectId + '$', 'i'),
  ],
  POST: [
    /^\/api\/(?:accounting-accounts(?:\/import)?|bank-accounts|payment-methods|accounts-payable|accounts-receivable|admin\/comissoes\/(?:config|fechamentos))$/,
    new RegExp('^/api/accounts-receivable/' + objectId + '/payments$', 'i'),
    new RegExp('^/api/admin/comissoes/fechamentos/' + objectId + '/(?:pay|payment-approval|cancel|reconcile)$', 'i'),
  ],
  PUT: [new RegExp('^/api/(?:accounting-accounts|bank-accounts|payment-methods|accounts-payable|accounts-receivable|admin/comissoes/fechamentos|integrations/external)/' + objectId + '$', 'i')],
  PATCH: [new RegExp('^/api/accounts-(?:payable|receivable)/' + objectId + '/installments/\\d+/status$', 'i')],
  DELETE: [new RegExp('^/api/(?:accounting-accounts|bank-accounts|payment-methods|accounts-payable|accounts-receivable)/' + objectId + '$', 'i')],
};

const fiscalPaths = {
  GET: [
    /^\/api\/(?:auth\/check|stores\/allowed|admin\/screen-security|suppliers|bank-accounts|accounting-accounts|payment-methods|deposits)$/,
    /^\/api\/fiscal\/(?:cfop|icms-simples|default-rules|series(?:\/next-code|\/by-code\/\d+)?)$/,
    new RegExp('^/api/(?:nfe/drafts|nfse)(?:/' + objectId + '(?:/xml)?)?$', 'i'),
    new RegExp('^/api/(?:products(?:/' + objectId + ')?|func/clientes/(?:buscar|' + objectId + '))$', 'i'),
  ],
  POST: [
    /^\/api\/(?:fiscal\/(?:cfop\/(?:bulk|import)|icms-simples|default-rules|series)|nfe\/drafts)$/,
    new RegExp('^/api/nfe/drafts/' + objectId + '/(?:events|sefaz/status|xml(?:/sign|/transmit)?)$', 'i'),
    new RegExp('^/api/nfse/' + objectId + '/(?:refresh|cancel)$', 'i'),
  ],
  PUT: [
    /^\/api\/fiscal\/default-rules\/\d+$/,
    new RegExp('^/api/(?:fiscal/series|nfe/drafts)/' + objectId + '$', 'i'),
  ],
  DELETE: [/^\/api\/fiscal\/default-rules\/\d+$/],
};

async function localOperatorStores(ids) {
  const idsHere = [...new Set(ids.map(String))].filter(id => /^[a-f0-9]{24}$/i.test(id));
  if (!idsHere.length) return [];
  const stores = await Store.find({ _id: { $in: idsHere } }).select('_id').lean();
  return stores.map(store => String(store._id));
}

async function requireFiscalDraftAccess(req, res, next) {
  const match = /^\/api\/nfe\/drafts(?:\/([a-f0-9]{24})(?:\/.*)?)?$/i.exec(req.path);
  if (!match) return next();
  return requireDesktopAdmin(req, res, async () => {
    if (hasAdminMasterGlobalAccess(req, req.user)) return next();
    const allowed = new Set(req.user.storeIds || []);
    const canAccess = id => allowed.has(String(id || ''));
    const reject = () => res.status(403).json({ message: 'Selecione uma loja autorizada para operar a NF-e.' });
    try {
      if ((req.method === 'POST' && !match[1]) || req.method === 'PUT') {
        if (!canAccess(req.body?.selection?.companyId || req.body?.company?.id)) return reject();
      }
      if (!match[1]) return req.method === 'POST' || canAccess(req.query.companyId) ? next() : reject();
      const draft = await NfeEmissionDraft.findById(match[1]).select('companyId payload.company.id').lean();
      if (!draft) return res.status(404).json({ message: 'NF-e não encontrada.' });
      return canAccess(draft.companyId || draft.payload?.company?.id) ? next() : reject();
    } catch (error) {
      return next(error);
    }
  });
}


async function desktopSession(req, res, next) {
  const client = req.get('X-EoBicho-Desktop-App');
  const legacyDesktop = req.get('X-EoBicho-Retaguarda-Client') === '1' || req.get('X-EoBicho-Compras-Client') === '1';
  const productSupport = productSupportPath.test(req.path);
  const customerSupport = customerSupportPath.test(req.path);
  const supportOperation = Boolean(client || legacyDesktop) && (productSupport || customerSupport);
  if (supportOperation && !(productSupport ? ['compras', 'retaguarda'].includes(client) : client === 'retaguarda')) {
    return res.status(403).json({ message: 'Operação exclusiva do suporte LobosTI.' });
  }
  if (!client) return next();
  const identity = currentIdentity();
  const pathname = req.path;
  const read = req.method === 'GET' || req.method === 'HEAD';
  const fiscalDraft = client === 'fiscal' && /^\/api\/nfe\/drafts(?:\/|$)/i.test(pathname);
  const restrictedPaths = client === 'financeiro' ? financeiroPaths : client === 'fiscal' ? fiscalPaths : null;
  const allowed = restrictedPaths ? restrictedPaths[read ? 'GET' : req.method]?.some(route => route.test(pathname))
    : sessionPaths[client]?.test(pathname);
  if (client === 'retaguarda' && pathname.startsWith('/api/reports/') && !read) {
    return res.status(403).json({ message: 'Relatórios disponíveis somente para consulta.' });
  }
  const access = pathname === '/api/' + client + '-desktop/access';
  const bindingChange = req.method === 'POST' && (pathname === '/api/' + client + '-desktop/binding-change'
    || new RegExp('^/api/' + (desktopApps.has(client) ? client : 'invalid') + '-desktop/binding-change/[a-f0-9]{24}/applied$','i').test(pathname));
  if (!desktopApps.has(client) || clientBinding(req, identity) !== 200
      || (!access && !bindingChange && pathname !== '/api/auth/check' && !allowed)) {
    return res.status(403).json({ message: 'Operação indisponível para esta sessão do executável.' });
  }
  if (client === 'rh' && /\/comissoes\/fechamentos(?:\/|$)/.test(pathname) && !['GET', 'HEAD'].includes(req.method)
      && !(req.method === 'POST' && pathname === '/api/admin/comissoes/fechamentos')) {
    return res.status(403).json({ message: 'Esta operação de fechamento não está disponível no RH.' });
  }
  try {
    const token = (req.get('Authorization') || '').replace(/^Bearer /i, '');
    const claims = await credentials.verify(token, client, identity.companyId + ':' + identity.environment);
    if (supportOperation && claims.master !== true) {
      return res.status(403).json({ message: 'Operação exclusiva do suporte LobosTI.' });
    }
    if (bindingChange && claims.login === 'operational') {
      return res.status(403).json({ message: 'Este login não pode alterar o vínculo da estação.' });
    }
    if (claims.login === 'operational') {
      if (fiscalDraft || (restrictedPaths && !read)) return res.status(403).json({ message: 'O cadastro operacional não pode registrar alterações neste aplicativo.' });
      const storeIds = await localOperatorStores(claims.storeIds || []);
      if (!storeIds.length) return res.status(403).json({ message: 'Este funcionário não possui acesso à empresa deste executável.' });
      bindOperationalIdentity(req, { id: claims.id, email: claims.email, storeIds });
      // Deliberately do not mint a general web token for a reduced master.
      delete req.headers.authorization;
      req.desktopPinSession = true;
      return next();
    }
    // Existing route middleware receives an internal token that is never returned to the caller.
    req.headers.authorization = 'Bearer ' + jwt.sign({ id: claims.id }, process.env.JWT_SECRET, { expiresIn: '30s' });
    req.desktopPinSession = claims.master !== true && claims.login !== 'password';
    if (fiscalDraft) return requireAuth(req, res, () => requireFiscalDraftAccess(req, res, next));
    if (restrictedPaths && !read) return requireAuth(req, res, () => requireDesktopAdmin(req, res, next));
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

router.get('/identity', (req, res) => {
  const identity = currentIdentity();
  if (!identity.ready) return res.status(503).json({ message: 'Banco ou ambiente do aplicativo indisponível para esta empresa.' });
  const client = req.baseUrl.match(/^\/api\/([a-z]+)-desktop$/)?.[1];
  return res.json({ ...identity, unifiedDesktopLogin: unifiedLoginApps.has(client) });
});

router.get('/access', requireCompany, (req, res) => res.json({
  ok: true, canChangeBinding: desktopRoles.has(req.user.originalRole),
  ...(req.baseUrl === '/api/compras-desktop' && req.get('X-EoBicho-Desktop-App') === 'compras' ? { labelTemplates: true } : {}),
}));

router.use('/label-templates', (req, res, next) => {
  if (req.baseUrl !== '/api/compras-desktop/label-templates' || req.get('X-EoBicho-Desktop-App') !== 'compras') {
    return res.status(403).json({ message: 'Abra o aplicativo Compras.' });
  }
  return next();
}, requireCompany, require('./comprasLabelTemplates'));

router.post('/login', async (req, res, next) => {
  const identity = currentIdentity();
  const status = clientBinding(req, identity);
  const client = req.baseUrl.match(/^\/api\/([a-z]+)-desktop$/)?.[1];
  if (status !== 200) return res.status(status).json({ message: 'Vínculo da estação indisponível ou incorreto.' });
  if (!desktopApps.has(client)) return res.sendStatus(404);
  try {
    const identifier = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
    const password = typeof req.body?.pin === 'string' ? req.body.pin : '';
    if (!identifier || identifier.length > 254 || !password || password.length > 1024) return res.status(400).json({ message: 'Informe usuário e senha válidos.' });
    const unified = unifiedLoginApps.has(client);
    const tenant = identity.companyId + ':' + identity.environment;
    const source = 'desktop:' + req.ip;
    const master=await desktopMasterLogin({masterAccess:req.body?.masterAccess===true,identifier,password,token:req.body?.token,dailyPin:req.body?.dailyPin,desktop:true,source,allowLocalEmployee:unified});
    if(master.status)return res.status(master.status).json({message:master.message,code:master.code});
    if(master.gate)return res.json({challenge:'LOBOSTI_MASTER_LOGIN'});
    if(master.handled)return res.json({token:await credentials.signMaster(master.user,client,identity.companyId+':'+identity.environment),user:{id:master.user._id,nome:master.user.nomeCompleto,email:master.user.email,role:master.user.role},...(master.desktopSimpleMaster ? {desktopSimpleMaster:true} : {}), ...(master.desktopDailyMaster?{desktopDailyMaster:true}:{})});
    let result = await credentials.authenticate(identifier, password, source);
    let newToken;
    if (!result.user && !result.limited && unified) {
      const candidate = await credentials.desktopPasswordAccount(identifier);
      if (candidate?.role === 'admin_master') {
        const storeIds = await localOperatorStores([candidate.empresaPrincipal, candidate.empresaContratual, ...(candidate.empresas || [])].filter(Boolean));
        if (storeIds.length) {
          result = await credentials.authenticateOperationalMaster(candidate, password, source, {
            allowPin: !!candidate.desktopUsernameKey && credentials.username(identifier)?.key === candidate.desktopUsernameKey,
          });
          if (result.user) newToken = credentials.signPassword(candidate, client, tenant, { operational: true });
        }
      } else {
        result = await credentials.authenticateEmployeePassword(candidate, password, source);
        if (result.user) newToken = credentials.signPassword(candidate, client, tenant);
      }
    }
    if (result.limited) return res.status(429).json({ message: 'Muitas tentativas. Aguarde alguns minutos antes de tentar novamente.' });
    const user = result.user;
    if (!user) return res.status(401).json({ message: 'Usuário ou senha inválidos.' });
    return res.json({
      token: newToken || credentials.sign(user, client, tenant),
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
