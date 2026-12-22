const express = require('express');
const mongoose = require('mongoose');

const Setting = require('../models/Setting');
const Store = require('../models/Store');
const User = require('../models/User');
const UserGroup = require('../models/UserGroup');
const requireAuth = require('../middlewares/requireAuth');
const authorizeRoles = require('../middlewares/authorizeRoles');
const { hasAdminMasterGlobalAccess } = require('../utils/adminMasterMode');
const desktopPolicy = require('../services/desktopActionPolicy');

const router = express.Router();

const SCREEN_SECURITY_PREFIX = 'admin_screen_security';
const MAX_SCREEN_KEY_LENGTH = 200;

const isValidObjectId = (value) => mongoose.Types.ObjectId.isValid(String(value || ''));

const normalizeStoreId = (value) => {
  if (!value) return '';
  const raw = typeof value === 'object' && value._id ? value._id : value;
  const str = String(raw || '').trim();
  return isValidObjectId(str) ? str : '';
};

const resolveUserStoreAccess = async (req, userId) => {
  if (!userId) return { allowedStoreIds: [], defaultStoreId: '', allowAllStores: false };
  const user = await User.findById(userId).select('empresaPrincipal empresas role userGroup').lean();
  if (!user) return { allowedStoreIds: [], defaultStoreId: '', allowAllStores: false };
  if (hasAdminMasterGlobalAccess(req, user)) {
    return { allowedStoreIds: [], defaultStoreId: '', allowAllStores: true };
  }

  const allowedSet = new Set();
  const principal = normalizeStoreId(user.empresaPrincipal);
  if (principal) allowedSet.add(principal);

  if (Array.isArray(user.empresas)) {
    user.empresas.forEach((id) => {
      const normalized = normalizeStoreId(id);
      if (normalized) allowedSet.add(normalized);
    });
  }

  const allowedStoreIds = Array.from(allowedSet);
  const defaultStoreId = principal || allowedStoreIds[0] || '';
  const allowAllStores = false;

  return { allowedStoreIds, defaultStoreId, allowAllStores, groupId: normalizeStoreId(user.userGroup) };
};

const getSettingKey = (storeId) => `${SCREEN_SECURITY_PREFIX}:${storeId}`;
const releasePrefix = (storeId, groupId) => `admin_screen_group_release:${storeId}:${groupId}:`;
const restricted = (rule) => rule?.hide || rule?.block || rule?.password;

const supportOnlyScreens = new Set([
  '/pages/admin/admin-importar.html', '/pages/admin/admin-verificar-imagens.html',
  '/pages/admin/admin-importar-clientes.html', '/pages/admin/admin-importar-animais.html',
]);

function releasableScreen(screen) {
  return typeof screen === 'string' && screen.length <= MAX_SCREEN_KEY_LENGTH && !supportOnlyScreens.has(screen.toLowerCase())
    && /^(?:\/pages\/[a-z\d/_-]+\.html|label:.+)$/i.test(screen);
}

function readRules(setting) {
  const value = setting?.value;
  return value && typeof value === 'object' && !Array.isArray(value) ? value.rules || value : {};
}

async function readGroupReleases(storeId, groupId) {
  const prefix = releasePrefix(storeId, groupId);
  const entries = await Setting.find({ key: { $regex: '^' + prefix } }).select('key').lean();
  return entries.map(entry => entry.key.slice(prefix.length)).filter(releasableScreen);
}

function requireReleaseAdmin(req, res, next) {
  if (!['admin', 'admin_master'].includes(req.user?.role)) {
    return res.status(403).json({ message: 'Apenas administradores podem configurar liberações por grupo.' });
  }
  return next();
}

async function releaseContext(req, res, next) {
  const input = req.method === 'GET' ? req.query : req.body;
  const storeId = typeof input?.storeId === 'string' ? normalizeStoreId(input.storeId).toLowerCase() : '';
  const groupId = typeof input?.groupId === 'string' ? normalizeStoreId(input.groupId).toLowerCase() : '';
  if (!storeId || (input?.groupId !== undefined && !groupId)) {
    return res.status(400).json({ message: 'Selecione uma empresa e um grupo válidos.' });
  }
  const access = await resolveUserStoreAccess(req, req.user.id);
  if (!access.allowAllStores && !access.allowedStoreIds.includes(storeId)) {
    return res.status(403).json({ message: 'Empresa não permitida.' });
  }
  if (!await Store.exists({ _id: storeId })) return res.status(404).json({ message: 'Empresa não encontrada.' });
  req.groupReleaseContext = { storeId, groupId };
  return next();
}

router.get('/group-releases', requireAuth, requireReleaseAdmin, releaseContext, async (req, res) => {
  const { storeId, groupId } = req.groupReleaseContext;
  const [setting, groups, releases] = await Promise.all([
    Setting.findOne({ key: getSettingKey(storeId) }).lean(),
    UserGroup.find({ ativo: { $ne: false } }).select('codigo nome').sort({ codigo: 1 }).lean(),
    groupId ? readGroupReleases(storeId, groupId) : [],
  ]);
  if (groupId && !groups.some(group => String(group._id) === groupId)) {
    return res.status(404).json({ message: 'Grupo de usuários indisponível.' });
  }
  const screens = Object.entries(readRules(setting)).filter(([screen, rule]) => releasableScreen(screen) && restricted(rule));
  return res.json({ groups, screens: screens.map(([screen]) => screen), releases });
});

router.put('/group-releases', requireAuth, requireReleaseAdmin, releaseContext, async (req, res) => {
  const { storeId, groupId } = req.groupReleaseContext;
  const { screen, allowed } = req.body;
  if (!groupId || !releasableScreen(screen) || typeof allowed !== 'boolean') {
    return res.status(400).json({ message: 'Informe o grupo, a tela e a liberação desejada.' });
  }
  if (!await UserGroup.exists({ _id: groupId, ativo: { $ne: false } })) {
    return res.status(404).json({ message: 'Grupo de usuários indisponível.' });
  }
  const key = releasePrefix(storeId, groupId) + screen;
  if (allowed) {
    const setting = await Setting.findOne({ key: getSettingKey(storeId) }).lean();
    if (!restricted(readRules(setting)[screen])) {
      return res.status(409).json({ message: 'A tela já está disponível na configuração da empresa.' });
    }
    await Setting.updateOne({ key }, { $set: { value: { updatedBy: req.user.id, updatedAt: new Date() } } }, { upsert: true });
  } else {
    await Setting.deleteOne({ key });
  }
  return res.json({ screen, allowed });
});

router.get('/desktop-actions', requireAuth, requireReleaseAdmin, releaseContext, async (req, res) => {
  const { storeId, groupId } = req.groupReleaseContext;
  const program = req.query.program;
  if (!Object.hasOwn(desktopPolicy.actions, program) || !groupId) {
    return res.status(400).json({ message: 'Selecione o aplicativo e o grupo.' });
  }
  if (!await UserGroup.exists({ _id: groupId, ativo: { $ne: false } })) {
    return res.status(404).json({ message: 'Grupo de usuários indisponível.' });
  }
  const rules = desktopPolicy.readable(await desktopPolicy.read(storeId, groupId));
  let actions = desktopPolicy.actions[program];
  if (program === 'pdv') {
    const legacy = desktopPolicy.legacyAdjustment;
    if (req.query.splitAdjustments !== '1') {
      actions = actions.flatMap(action => action.id === 'pdv.sale.discount' ? [{ ...legacy, label: 'Aplicar desconto ou acréscimo' }]
        : action.id === 'pdv.sale.addition' ? [] : [action]);
    } else if (Object.hasOwn(rules, legacy.id)) {
      actions = [...actions, legacy];
    }
  }
  return res.json({ actions, rules });
});

router.put('/desktop-actions', requireAuth, requireReleaseAdmin, releaseContext, async (req, res) => {
  const { storeId, groupId } = req.groupReleaseContext;
  const { program, action, decision, limit, limitUnit } = req.body;
  const legacy = desktopPolicy.legacyAdjustment;
  const item = program === 'pdv' && action === legacy.id ? legacy
    : Object.hasOwn(desktopPolicy.actions, program) && desktopPolicy.actions[program].find(entry => entry.id === action);
  if (!groupId || !item || !['inherit', 'allow', 'deny', 'approval'].includes(decision) || (decision === 'approval' && !item.approval)) {
    return res.status(400).json({ message: 'Ação ou regra inválida para este grupo.' });
  }
  if ((limitUnit !== undefined && (limitUnit !== 'percent' || !item.percentLimit || limit === undefined))
      || (limit !== undefined && (!item.amountLimit || !['deny', 'approval'].includes(decision)
        || typeof limit !== 'number' || !Number.isFinite(limit) || limit < 0 || limit > 1000000))) {
    return res.status(400).json({ message: 'Informe um limite válido em reais ou em porcentagem.' });
  }
  if (!await UserGroup.exists({ _id: groupId, ativo: { $ne: false } })) {
    return res.status(404).json({ message: 'Grupo de usuários indisponível.' });
  }
  await desktopPolicy.write(storeId, groupId, action, decision, req.user.id, limit, limitUnit);
  return res.json({ action, decision, limit, limitUnit });
});

const sanitizeRules = (rules) => {
  if (!rules || typeof rules !== 'object') return {};
  const sanitized = {};

  Object.entries(rules).forEach(([key, value]) => {
    if (!key || typeof key !== 'string') return;
    const trimmedKey = key.trim();
    if (!trimmedKey || trimmedKey.length > MAX_SCREEN_KEY_LENGTH) return;
    if (!value || typeof value !== 'object') return;

    const entry = {
      hide: Boolean(value.hide),
      block: Boolean(value.block),
      password: Boolean(value.password),
    };

    if (entry.hide || entry.block || entry.password) {
      sanitized[trimmedKey] = entry;
    }
  });

  return sanitized;
};

// GET /api/admin/screen-security?storeId=...
router.get('/', requireAuth, authorizeRoles('admin', 'admin_master', 'funcionario'), async (req, res) => {
  try {
    const queryStoreId = normalizeStoreId(req.query.storeId || req.query.companyId || req.query.empresa);
    const { allowedStoreIds, defaultStoreId, allowAllStores, groupId } = await resolveUserStoreAccess(req, req.user?.id);
    const storeId = queryStoreId || defaultStoreId;

    if (storeId && !allowAllStores && !allowedStoreIds.includes(storeId)) {
      return res.status(403).json({ message: 'Acesso negado' });
    }

    if (!storeId) {
      return res.json({ storeId: '', rules: {} });
    }

    const setting = await Setting.findOne({ key: getSettingKey(storeId) }).lean();
    const value = setting?.value;

    let rules = {};
    let updatedAt = null;
    let updatedBy = null;

    if (value && typeof value === 'object' && !Array.isArray(value)) {
      if (value.rules && typeof value.rules === 'object') {
        rules = value.rules;
        updatedAt = value.updatedAt || null;
        updatedBy = value.updatedBy || null;
      } else {
        rules = value;
      }
    }

    if (req.query.effective === '1') await applyGroupReleases(rules, storeId, groupId);
    return res.json({ storeId, rules, updatedAt, updatedBy });
  } catch (error) {
    console.error('Erro ao buscar regras de seguranca de telas:', error);
    return res.status(500).json({ message: 'Erro ao buscar regras de seguranca.' });
  }
});

// PUT /api/admin/screen-security { storeId, rules }
router.put('/', requireAuth, authorizeRoles('admin', 'admin_master'), async (req, res) => {
  try {
    const bodyStoreId = normalizeStoreId(
      req.body?.storeId || req.body?.companyId || req.body?.empresa || req.query.storeId
    );
    if (!bodyStoreId) {
      return res.status(400).json({ message: 'Informe a empresa.' });
    }

    const { allowedStoreIds, allowAllStores } = await resolveUserStoreAccess(req, req.user?.id);
    if (!allowAllStores && !allowedStoreIds.includes(bodyStoreId)) {
      return res.status(403).json({ message: 'Acesso negado' });
    }

    const rules = sanitizeRules(req.body?.rules);
    const payload = {
      rules,
      updatedAt: new Date().toISOString(),
      updatedBy: req.user?.id || null,
    };

    await Setting.findOneAndUpdate(
      { key: getSettingKey(bodyStoreId) },
      { value: payload },
      { upsert: true, new: true }
    );

    return res.json({
      storeId: bodyStoreId,
      rules,
      updatedAt: payload.updatedAt,
      updatedBy: payload.updatedBy,
    });
  } catch (error) {
    console.error('Erro ao salvar regras de seguranca de telas:', error);
    return res.status(500).json({ message: 'Erro ao salvar regras de seguranca.' });
  }
});

async function applyGroupReleases(rules, storeId, groupId) {
  if (groupId && await UserGroup.exists({ _id: groupId, ativo: { $ne: false } })) {
    for (const screen of await readGroupReleases(storeId, groupId)) delete rules[screen];
  }
}

router.effectiveDesktopRules = async req => {
  const { defaultStoreId, groupId } = await resolveUserStoreAccess(req, req.user.id);
  if (!defaultStoreId) return {};
  const rules = readRules(await Setting.findOne({ key: getSettingKey(defaultStoreId) }).lean());
  await applyGroupReleases(rules, defaultStoreId, groupId);
  return rules;
};
module.exports = router;
