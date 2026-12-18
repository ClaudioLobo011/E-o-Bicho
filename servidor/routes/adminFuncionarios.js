const express = require('express');
const bcrypt = require('bcrypt'); // npm i bcrypt
const router = express.Router();

const User = require('../models/User');
const authMiddleware = require('../middlewares/authMiddleware');
const mongoose = require('mongoose');
const Store = require('../models/Store');
const UserGroup = require('../models/UserGroup');
const { hasAdminMasterGlobalAccess } = require('../utils/adminMasterMode');
const desktopCredentials = require('../utils/desktopCredentials');
const { employeeSituation, parseEmployeeSituation, selectableEmployeeQuery } = require('../utils/employeeSituation');
const {
  ensureScopedSequenceAtLeast,
  nextScopedSequence,
  customerSequenceKey,
} = require('../utils/sequences');

// ----- helpers / policies -----
const STAFF_ROLES = ['funcionario', 'franqueado', 'franqueador', 'admin', 'admin_master'];
const roleRank = { cliente: 0, funcionario: 1, franqueado: 2, franqueador: 3, admin: 4, admin_master: 5 };
const CURSO_SITUACOES = ['concluido', 'cursando'];
const HORARIO_DIAS = ['segunda', 'terca', 'quarta', 'quinta', 'sexta', 'sabado', 'domingo'];
const HORARIO_TIPOS = ['jornada', 'escala'];
const HORARIO_MODALIDADES_JORNADA = ['diurna', 'noturna', 'integral', 'parcial', 'extraordinaria', 'intermitente', 'estagio', 'remota', 'reduzida'];
const HORARIO_MODALIDADES_ESCALA = ['6x1', '5x1', '12x36'];
const HORARIO_MODALIDADES = [...HORARIO_MODALIDADES_JORNADA, ...HORARIO_MODALIDADES_ESCALA];
const RACA_COR_OPCOES = ['nao_informar', 'indigena', 'branco', 'preto', 'amarelo', 'pardo'];
const DEFICIENCIA_OPCOES = ['nao_portador', 'fisica', 'auditiva', 'visual', 'intelectual', 'multipla'];
const ESTADO_CIVIL_OPCOES = ['solteiro', 'casado', 'separado', 'viuvo'];
const MAX_CODIGO_CLIENTE_SEQUENCIAL = 999999999;

const normalizeStoreId = (value) => {
  if (!value) return '';
  const raw = typeof value === 'object' && value._id ? value._id : value;
  const str = String(raw || '').trim();
  return mongoose.Types.ObjectId.isValid(str) ? str : '';
};

const resolveUserStoreAccess = async (req, userId) => {
  if (!userId) return { allowedStoreIds: [], allowAllStores: false };
  const user = await User.findById(userId).select('empresaPrincipal empresas role').lean();
  if (!user) return { allowedStoreIds: [], allowAllStores: false };
  if (hasAdminMasterGlobalAccess(req, user)) {
    return { allowedStoreIds: [], allowAllStores: true };
  }

  const markedCompanies = Array.isArray(user.empresas)
    ? user.empresas
        .map((id) => normalizeStoreId(id))
        .filter(Boolean)
    : [];

  if (markedCompanies.length > 0) {
    return { allowedStoreIds: Array.from(new Set(markedCompanies)), allowAllStores: false };
  }

  const primary = normalizeStoreId(user.empresaPrincipal);
  return { allowedStoreIds: primary ? [primary] : [], allowAllStores: false };
};

function parseCodigoCliente(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const code = Math.trunc(raw);
    if (code >= 1 && code <= MAX_CODIGO_CLIENTE_SEQUENCIAL) return code;
    return null;
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^[\d.\-\/\s]+$/.test(trimmed)) return null;
  const digits = trimmed.replace(/\D/g, '');
  if (!digits) return null;
  const code = Number.parseInt(digits, 10);
  if (!Number.isFinite(code)) return null;
  if (code < 1 || code > MAX_CODIGO_CLIENTE_SEQUENCIAL) return null;
  return code;
}

async function obterMaiorCodigoCliente() {
  const candidatos = await User.find({ codigoCliente: { $exists: true } })
    .select('codigoCliente')
    .sort({ codigoCliente: -1 })
    .limit(20)
    .lean();

  return candidatos.reduce((maior, doc) => {
    const parsed = parseCodigoCliente(doc?.codigoCliente);
    if (parsed && parsed > maior) return parsed;
    return maior;
  }, 0);
}

async function gerarCodigoClienteSequencial() {
  const maior = await obterMaiorCodigoCliente();
  const key = customerSequenceKey();
  await ensureScopedSequenceAtLeast({
    scope: key.scope,
    reference: key.reference,
    value: maior,
  });
  return nextScopedSequence({
    scope: key.scope,
    reference: key.reference,
  });
}

async function corrigirCodigoClienteSeInvalido(userId) {
  if (!userId || !mongoose.Types.ObjectId.isValid(userId)) return;

  let attempt = 0;
  while (attempt < 3) {
    attempt += 1;
    const current = await User.findById(userId).select('codigoCliente').lean();
    if (!current) return;
    if (parseCodigoCliente(current.codigoCliente)) return;

    const nextCode = await gerarCodigoClienteSequencial();
    try {
      await User.updateOne({ _id: userId }, { $set: { codigoCliente: nextCode } });
      return;
    } catch (error) {
      const duplicateCodigo =
        error?.code === 11000 &&
        (error?.keyPattern?.codigoCliente ||
          String(error?.message || '').toLowerCase().includes('codigocliente'));
      if (!duplicateCodigo || attempt >= 3) {
        throw error;
      }
    }
  }
}

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseDate(value) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date;
}

function parseNumber(value, { allowFloat = false, min = null } = {}) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    if (min !== null && value < min) return null;
    return value;
  }
  const normalized = String(value).trim().replace(',', '.');
  if (!normalized) return null;
  const parsed = allowFloat ? Number.parseFloat(normalized) : Number.parseInt(normalized, 10);
  if (!Number.isFinite(parsed)) return null;
  if (min !== null && parsed < min) return null;
  return parsed;
}

function parseEnum(value, allowed = []) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const normalized = String(value).trim().toLowerCase();
  return allowed.includes(normalized) ? normalized : null;
}

function sanitizeCursosPayload(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      if (!item || typeof item !== 'object') return null;
      const nome = (item.nome || item.curso || item.formacao || '').trim();
      if (!nome) return null;

      const curso = { nome };

      if (Object.prototype.hasOwnProperty.call(item, 'data')) {
        if (item.data instanceof Date) {
          curso.data = item.data;
        } else {
          curso.data = parseDate(item.data);
        }
      }

      const situacao = parseEnum(item.situacao, CURSO_SITUACOES);
      if (situacao !== undefined) {
        curso.situacao = situacao;
      }

      if (Object.prototype.hasOwnProperty.call(item, 'observacao')) {
        const obs = (item.observacao || '').trim();
        curso.observacao = obs || null;
      }

      if (item._id && mongoose.Types.ObjectId.isValid(item._id)) {
        curso._id = item._id;
      }

      return curso;
    })
    .filter(Boolean);
}

function normalizeDiaValue(value) {
  if (!value) return null;
  const normalized = String(value)
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .trim();
  if (normalized.startsWith('seg')) return 'segunda';
  if (normalized.startsWith('ter')) return 'terca';
  if (normalized.startsWith('qua')) return 'quarta';
  if (normalized.startsWith('qui')) return 'quinta';
  if (normalized.startsWith('sex')) return 'sexta';
  if (normalized.startsWith('sab')) return 'sabado';
  if (normalized.startsWith('dom')) return 'domingo';
  return null;
}

function normalizeHorarioTipo(value) {
  if (!value) return null;
  const normalized = String(value).toLowerCase().trim();
  return HORARIO_TIPOS.includes(normalized) ? normalized : null;
}

function normalizeHorarioModalidade(tipo, value) {
  if (!value) return null;
  const normalized = String(value)
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .trim();
  const compact = normalized.replace(/[^a-z0-9]/g, '');
  if (tipo === 'escala') {
    if (compact.includes('6') && compact.includes('1')) return '6x1';
    if (compact.includes('5') && compact.includes('1')) return '5x1';
    if (compact.includes('12') && (compact.includes('36') || (compact.includes('3') && compact.includes('6')))) return '12x36';
    if (HORARIO_MODALIDADES_ESCALA.includes(normalized)) return normalized;
    if (HORARIO_MODALIDADES_ESCALA.includes(compact)) return compact;
    return null;
  }
  if (tipo === 'jornada') {
    if (normalized.includes('diurn')) return 'diurna';
    if (normalized.includes('noturn')) return 'noturna';
    if (normalized.includes('integral')) return 'integral';
    if (normalized.includes('parcial')) return 'parcial';
    if (normalized.includes('extra')) return 'extraordinaria';
    if (normalized.includes('intermit')) return 'intermitente';
    if (normalized.includes('estag')) return 'estagio';
    if (normalized.includes('remot')) return 'remota';
    if (normalized.includes('reduz')) return 'reduzida';
    if (HORARIO_MODALIDADES_JORNADA.includes(normalized)) return normalized;
    return null;
  }
  if (HORARIO_MODALIDADES.includes(normalized)) return normalized;
  return null;
}

function sanitizeHorarioTime(value) {
  if (!value) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  if (/^\d{2}:\d{2}$/.test(raw)) return raw;
  if (/^\d{1,2}:\d{2}$/.test(raw)) {
    const [h, m] = raw.split(':');
    const hour = Math.min(Math.max(parseInt(h, 10), 0), 23).toString().padStart(2, '0');
    const minute = Math.min(Math.max(parseInt(m, 10), 0), 59).toString().padStart(2, '0');
    return `${hour}:${minute}`;
  }
  if (/^\d{3,4}$/.test(raw)) {
    const padded = raw.padStart(4, '0');
    const hour = Math.min(Math.max(parseInt(padded.slice(0, 2), 10), 0), 23).toString().padStart(2, '0');
    const minute = Math.min(Math.max(parseInt(padded.slice(2), 10), 0), 59).toString().padStart(2, '0');
    return `${hour}:${minute}`;
  }
  const attempt = new Date(`1970-01-01T${raw}`);
  if (!Number.isNaN(attempt.getTime())) {
    const hour = attempt.getHours().toString().padStart(2, '0');
    const minute = attempt.getMinutes().toString().padStart(2, '0');
    return `${hour}:${minute}`;
  }
  return null;
}

function sanitizeHorariosPayload(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      if (!item || typeof item !== 'object') return null;
      const dia = normalizeDiaValue(item.dia || item.diaSemana || item.day);
      if (!dia || !HORARIO_DIAS.includes(dia)) return null;
      const tipo = normalizeHorarioTipo(item.tipoJornada || item.tipo || item.categoria);
      const modalidade = tipo ? normalizeHorarioModalidade(tipo, item.modalidade || item.modalidadeJornada || item.jornada || item.escala) : null;
      const horaInicio = sanitizeHorarioTime(item.horaInicio || item.inicio || item.horarioInicio);
      const horaFim = sanitizeHorarioTime(item.horaFim || item.termino || item.horarioFim);
      const almocoInicio = sanitizeHorarioTime(item.almocoInicio || item.intervaloInicio || item.almoco);
      const almocoFim = sanitizeHorarioTime(item.almocoFim || item.intervaloFim);
      if (!(tipo || modalidade || horaInicio || horaFim || almocoInicio || almocoFim)) return null;
      const horario = { dia };
      if (tipo) horario.tipoJornada = tipo;
      if (modalidade && HORARIO_MODALIDADES.includes(modalidade)) horario.modalidade = modalidade;
      if (horaInicio) horario.horaInicio = horaInicio;
      if (horaFim) horario.horaFim = horaFim;
      if (almocoInicio) horario.almocoInicio = almocoInicio;
      if (almocoFim) horario.almocoFim = almocoFim;
      return horario;
    })
    .filter(Boolean);
}

function normName(u) {
  return (
    (u.nomeCompleto && String(u.nomeCompleto).trim()) ||
    (u.nomeContato && String(u.nomeContato).trim()) ||
    (u.razaoSocial && String(u.razaoSocial).trim()) ||
    ''
  );
}

function normalizeUserGroup(value) {
  if (!value) return null;
  const id = typeof value === 'object' ? (value._id || value.id) : value;
  if (!id) return null;
  const group = { id: String(id) };
  if (value && typeof value === 'object') {
    if (Object.prototype.hasOwnProperty.call(value, 'nome')) group.nome = value.nome || null;
    if (Object.prototype.hasOwnProperty.call(value, 'codigo')) group.codigo = value.codigo ?? null;
    if (Object.prototype.hasOwnProperty.call(value, 'comissaoPercent')) {
      group.comissaoPercent = value.comissaoPercent ?? null;
    }
  }
  return group;
}

function userToDTO(u) {
  const userGroup = normalizeUserGroup(u.userGroup);
  const empresaContratualId = normalizeStoreId(u.empresaContratual);
  const empresaContratualNome = (u?.empresaContratual && typeof u.empresaContratual === 'object')
    ? (u.empresaContratual.nome || u.empresaContratual.razaoSocial || u.empresaContratual.nomeFantasia || '')
    : '';
  return {
    _id: u._id,
    codigo: parseCodigoCliente(u.codigoCliente) || null,
    codigoCliente: parseCodigoCliente(u.codigoCliente) || null,
    email: u.email,
    role: u.role,
    tipoConta: u.tipoConta,
    celular: u.celular,
    telefone: u.telefone,
    cpf: u.cpf,
    cnpj: u.cnpj,
    nome: normName(u),
    grupos: Array.isArray(u.grupos) ? u.grupos : [],
    empresas: Array.isArray(u.empresas) ? u.empresas : [],
    empresaContratual: empresaContratualId || null,
    empresaContratualId: empresaContratualId || null,
    empresaContratualNome: empresaContratualNome || '',
    userGroup,
    genero: u.genero || '',
    dataNascimento: u.dataNascimento || null,
    racaCor: u.racaCor || '',
    deficiencia: u.deficiencia || '',
    estadoCivil: u.estadoCivil || '',
    rgEmissao: u.rgEmissao || null,
    rgNumero: u.rgNumero || '',
    rgOrgaoExpedidor: u.rgOrgaoExpedidor || '',
    situacao: employeeSituation(u),
    dataCadastro: u.dataCadastro || u.criadoEm || null,
    criadoEm: u.criadoEm || null,
    periodoExperienciaInicio: u.periodoExperienciaInicio || null,
    periodoExperienciaFim: u.periodoExperienciaFim || null,
    dataAdmissao: u.dataAdmissao || null,
    diasProrrogacaoExperiencia: typeof u.diasProrrogacaoExperiencia === 'number'
      ? u.diasProrrogacaoExperiencia
      : null,
    exameMedico: u.exameMedico || null,
    dataDemissao: u.dataDemissao || null,
    cargoCarteira: u.cargoCarteira || '',
    habilitacaoNumero: u.habilitacaoNumero || '',
    habilitacaoCategoria: u.habilitacaoCategoria || '',
    habilitacaoOrgaoEmissor: u.habilitacaoOrgaoEmissor || '',
    habilitacaoValidade: u.habilitacaoValidade || null,
    nomeMae: u.nomeMae || '',
    nascimentoMae: u.nascimentoMae || null,
    nomeConjuge: u.nomeConjuge || '',
    formaPagamento: u.formaPagamento || '',
    tipoContrato: u.tipoContrato || '',
    salarioContratual: typeof u.salarioContratual === 'number' ? u.salarioContratual : null,
    horasSemanais: typeof u.horasSemanais === 'number' ? u.horasSemanais : null,
    horasMensais: typeof u.horasMensais === 'number' ? u.horasMensais : null,
    passagensPorDia: typeof u.passagensPorDia === 'number' ? u.passagensPorDia : null,
    valorPassagem: typeof u.valorPassagem === 'number' ? u.valorPassagem : null,
    banco: u.banco || '',
    tipoContaBancaria: u.tipoContaBancaria || '',
    agencia: u.agencia || '',
    conta: u.conta || '',
    tipoChavePix: u.tipoChavePix || '',
    chavePix: u.chavePix || '',
    cursos: Array.isArray(u.cursos)
      ? u.cursos.map((curso) => ({
          _id: curso?._id ? String(curso._id) : null,
          nome: curso?.nome || '',
          data: curso?.data || null,
          situacao: curso?.situacao || '',
          observacao: curso?.observacao || '',
        }))
      : [],
    horarios: Array.isArray(u.horarios)
      ? u.horarios.map((horario) => ({
          dia: horario?.dia || '',
          tipoJornada: horario?.tipoJornada || '',
          modalidade: horario?.modalidade || '',
          horaInicio: horario?.horaInicio || '',
          horaFim: horario?.horaFim || '',
          almocoInicio: horario?.almocoInicio || '',
          almocoFim: horario?.almocoFim || '',
        }))
      : [],
  };
}

function requireAdmin(req, res, next) {
  const role = req.user?.role;
  if (role && STAFF_ROLES.includes(role)) return next();
  return res.status(403).json({ message: 'Acesso negado. Apenas administradores.' });
}

function canAssignRole(actorRole, desiredRole) {
  if (!actorRole || !desiredRole) return false;
  if (!STAFF_ROLES.includes(desiredRole)) return false;
  const actorRank = roleRank[actorRole];
  const desiredRank = roleRank[desiredRole];
  if (actorRank === undefined || desiredRank === undefined) return false;
  if (actorRole === 'admin_master') return true;
  return actorRank > desiredRank;
}

function canChangeRole(actorRole, targetRole, desiredRole) {
  if (!actorRole || !targetRole || !desiredRole) return false;
  if (!STAFF_ROLES.includes(desiredRole)) return false;
  const actorRank = roleRank[actorRole];
  const targetRank = roleRank[targetRole];
  const desiredRank = roleRank[desiredRole];
  if (actorRank === undefined || targetRank === undefined || desiredRank === undefined) return false;
  if (actorRole === 'admin_master') return true;
  if (actorRank <= targetRank) return false;
  return actorRank > desiredRank;
}

async function desktopLoginFields(req, target) {
  const entry = req.body.desktopLogin;
  if (entry === undefined) return {};
  const role = req.user.originalRole || req.user.role;
  if (req.get('X-EoBicho-Admin-Client') !== 'rh' || !['admin', 'admin_master'].includes(role)
      || target?.masterIdentity || (target && !canChangeRole(role, target.role, target.role))) {
    return { status: 403, message: 'Seu acesso não permite definir credenciais de executável para este funcionário.' };
  }
  if (target) {
    const access = await resolveUserStoreAccess(req, req.user.id);
    const stores = [target.empresaPrincipal, target.empresaContratual, ...target.empresas || []].map(normalizeStoreId);
    if (!access.allowAllStores && !stores.some(store => access.allowedStoreIds.includes(store))) {
      return { status: 403, message: 'Funcionário fora das empresas autorizadas.' };
    }
  }
  const login = desktopCredentials.username(entry?.username);
  if (!login || !desktopCredentials.validPin(entry?.pin)) {
    return { status: 400, message: 'Informe um nome de usuário válido e uma senha com exatamente seis dígitos.' };
  }
  return { fields: desktopCredentials.credentialFields(login, entry.pin) };
}

function desktopLoginConflict(error, res) {
  if (error.code !== 11000 || !error.keyPattern?.desktopUsernameKey) return false;
  res.status(409).json({ message: 'Este usuário dos executáveis já está em uso nesta empresa.' });
  return true;
}

// ================== ROTAS ==================

// LISTAR quadro (inclui admin_master, admin e funcionário) com ordenação
router.get('/', authMiddleware, requireAdmin, async (req, res) => {
  try {
    const queryStoreId = normalizeStoreId(req.query.storeId || req.query.companyId || req.query.empresa);
    const { allowedStoreIds, allowAllStores } = await resolveUserStoreAccess(req, req.user?.id);
    let filter = { role: { $in: STAFF_ROLES } };
    if (req.query.operacionais === '1') Object.assign(filter, selectableEmployeeQuery());

    if (queryStoreId) {
      if (!allowAllStores && (!allowedStoreIds.length || !allowedStoreIds.includes(queryStoreId))) {
        return res.status(403).json({ message: 'Acesso negado.' });
      }
      filter = {
        ...filter,
        $or: [{ empresas: queryStoreId }, { empresaPrincipal: queryStoreId }],
      };
    } else if (!allowAllStores && allowedStoreIds.length > 0) {
      filter = {
        ...filter,
        $or: [{ empresas: { $in: allowedStoreIds } }, { empresaPrincipal: { $in: allowedStoreIds } }],
      };
    } else if (!allowAllStores) {
      return res.json([]);
    }

    const users = await User
      .find(
        filter,
        'nomeCompleto nomeContato razaoSocial email role tipoConta celular telefone cpf cnpj grupos empresas empresaContratual userGroup genero dataNascimento racaCor deficiencia estadoCivil situacao criadoEm dataCadastro periodoExperienciaInicio periodoExperienciaFim dataAdmissao diasProrrogacaoExperiencia exameMedico dataDemissao cargoCarteira nomeMae nascimentoMae nomeConjuge formaPagamento tipoContrato salarioContratual horasSemanais horasMensais passagensPorDia valorPassagem banco tipoContaBancaria agencia conta tipoChavePix chavePix cursos horarios codigoCliente'
      )
      .populate('userGroup', 'nome codigo comissaoPercent').populate('empresaContratual', 'nome razaoSocial nomeFantasia').lean();

    // Ordenar: Admin Master > Admin > Funcionário; depois por nome
    users.sort((a, b) => {
      const r = (roleRank[b.role] ?? -1) - (roleRank[a.role] ?? -1);
      if (r !== 0) return r;
      const an = normName(a).toLocaleLowerCase('pt-BR');
      const bn = normName(b).toLocaleLowerCase('pt-BR');
      return an.localeCompare(bn);
    });

    res.json(users.map(userToDTO));
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erro ao buscar funcionários.' });
  }
});

// ------- rotas específicas ANTES de "/:id" -------

// BUSCAR usuários (exclui quem já está no quadro)
// GET /api/admin/funcionarios/buscar-usuarios?q=...&limit=5
router.get('/buscar-usuarios', authMiddleware, requireAdmin, async (req, res) => {
  try {
    const { q = '', limit = 5 } = req.query;
    const lim = Math.min(parseInt(limit, 10) || 5, 10);

    const safe = String(q || '');
    const regex = safe ? require('../utils/searchWildcard').wildcardRegex(safe) : null;
    const digits = safe.replace(/\D/g, '');

    const or = [];
    if (regex) {
      or.push({ nomeCompleto: regex }, { nomeContato: regex }, { razaoSocial: regex });
      or.push({ email: regex });
    }
    if (digits.length >= 3) {
      const dRe = new RegExp(digits);
      or.push({ cpf: dRe }, { cnpj: dRe });
    }

    // base: NÃO trazer quem já está no quadro (funcionario, admin, admin_master)
    const base = { role: { $nin: STAFF_ROLES } };
    const filter = or.length ? { ...base, $or: or } : base;

    const users = await User
      .find(
        filter,
        'nomeCompleto nomeContato razaoSocial email role tipoConta celular telefone cpf cnpj grupos userGroup genero dataNascimento racaCor deficiencia estadoCivil situacao criadoEm dataCadastro periodoExperienciaInicio periodoExperienciaFim dataAdmissao diasProrrogacaoExperiencia exameMedico dataDemissao cargoCarteira nomeMae nascimentoMae nomeConjuge formaPagamento tipoContrato salarioContratual horasSemanais horasMensais passagensPorDia valorPassagem banco tipoContaBancaria agencia conta tipoChavePix chavePix cursos horarios codigoCliente'
      )
      .sort({ createdAt: -1 })
      .limit(lim)
      .populate('userGroup', 'nome codigo comissaoPercent').populate('empresaContratual', 'nome razaoSocial nomeFantasia').lean();

    res.json(users.map(userToDTO));
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erro na busca de usuários.' });
  }
});

// TRANSFORMAR usuário (policy aplicada)
router.post('/transformar', authMiddleware, requireAdmin, async (req, res) => {
  try {
    const { userId, role = 'funcionario', empresas, empresaId } = req.body;
    if (!userId) return res.status(400).json({ message: 'userId é obrigatório.' });
    if (!STAFF_ROLES.includes(role)) {
      return res.status(400).json({ message: 'Cargo inválido.' });
    }

    const actorRole = req.user?.role;
    const target = await User.findById(userId, 'role empresas empresaPrincipal');
    if (!target) return res.status(404).json({ message: 'Usuário não encontrado.' });

    if (!canChangeRole(actorRole, target.role, role)) {
      return res.status(403).json({ message: 'Você não tem permissão para alterar este cargo.' });
    }

    target.role = role;

    const requestedEmpresas = Array.isArray(empresas)
      ? empresas
      : (empresaId ? [empresaId] : []);
    const normalizedEmpresas = requestedEmpresas
      .map((id) => normalizeStoreId(id))
      .filter(Boolean);
    const replaceEmpresas = req.body?.replaceEmpresas === true;

    if (normalizedEmpresas.length > 0 || replaceEmpresas) {
      const { allowedStoreIds, allowAllStores } = await resolveUserStoreAccess(req, req.user?.id);
      const allowedSet = new Set(allowedStoreIds || []);
      const allowed = allowAllStores ? normalizedEmpresas : normalizedEmpresas.filter((id) => allowedSet.has(id));

      if (allowed.length !== normalizedEmpresas.length) {
        return res.status(403).json({ message: 'Acesso negado para a empresa informada.' });
      }

      if (replaceEmpresas) {
        target.empresas = allowed;
        if (target.empresas.length === 1) {
          target.empresaPrincipal = target.empresas[0];
        } else if (target.empresas.length === 0) {
          target.empresaPrincipal = null;
        }
      } else {
        const current = Array.isArray(target.empresas)
          ? target.empresas.map((id) => normalizeStoreId(id)).filter(Boolean)
          : [];
        target.empresas = Array.from(new Set([...current, ...allowed]));

        if (!target.empresaPrincipal && target.empresas.length === 1) {
          target.empresaPrincipal = target.empresas[0];
        }
      }
    }

    await target.save();

    const ret = await User.findById(
      userId,
      'nomeCompleto nomeContato razaoSocial email role tipoConta celular telefone cpf cnpj grupos empresas empresaContratual userGroup genero dataNascimento racaCor deficiencia estadoCivil rgEmissao rgNumero rgOrgaoExpedidor situacao criadoEm dataCadastro periodoExperienciaInicio periodoExperienciaFim dataAdmissao diasProrrogacaoExperiencia exameMedico dataDemissao cargoCarteira habilitacaoNumero habilitacaoCategoria habilitacaoOrgaoEmissor habilitacaoValidade nomeMae nascimentoMae nomeConjuge formaPagamento tipoContrato salarioContratual horasSemanais horasMensais passagensPorDia valorPassagem banco tipoContaBancaria agencia conta tipoChavePix chavePix cursos horarios codigoCliente'
    ).populate('userGroup', 'nome codigo comissaoPercent').populate('empresaContratual', 'nome razaoSocial nomeFantasia').lean();
    res.json({ message: 'Usuário transformado com sucesso.', funcionario: userToDTO(ret) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erro ao transformar usuário.' });
  }
});

// ------- rotas com parâmetro DEPOIS das específicas -------

// OBTÉM um funcionário
router.get('/:id', authMiddleware, requireAdmin, async (req, res) => {
  try {
      await corrigirCodigoClienteSeInvalido(req.params.id);
      const u = await User.findById(
        req.params.id,
        'nomeCompleto nomeContato razaoSocial email role tipoConta celular telefone cpf cnpj grupos empresas empresaContratual userGroup genero dataNascimento racaCor deficiencia estadoCivil rgEmissao rgNumero rgOrgaoExpedidor situacao criadoEm dataCadastro periodoExperienciaInicio periodoExperienciaFim dataAdmissao diasProrrogacaoExperiencia exameMedico dataDemissao cargoCarteira habilitacaoNumero habilitacaoCategoria habilitacaoOrgaoEmissor habilitacaoValidade nomeMae nascimentoMae nomeConjuge formaPagamento tipoContrato salarioContratual horasSemanais horasMensais passagensPorDia valorPassagem banco tipoContaBancaria agencia conta tipoChavePix chavePix cursos horarios codigoCliente'
      ).populate('userGroup', 'nome codigo comissaoPercent').populate('empresaContratual', 'nome razaoSocial nomeFantasia').lean();
    if (!u || !STAFF_ROLES.includes(u.role)) {
      return res.status(404).json({ message: 'Funcionário não encontrado.' });
    }
    const payload = userToDTO(u);
    if (req.get('X-EoBicho-Admin-Client') === 'rh' && ['admin', 'admin_master'].includes(req.user.originalRole)) {
      const login = await User.findById(u._id).select('+desktopUsername').lean();
      payload.desktopUsername = login?.desktopUsername || '';
    }
    res.json(payload);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erro ao buscar funcionário.' });
  }
});

// CRIA funcionário (novo usuário)
router.post('/', authMiddleware, requireAdmin, async (req, res) => {
  try {
    const { nome, nomeCompleto, nomeContato, razaoSocial, email, senha, role, tipoConta, celular, telefone, grupos } = req.body;

    if (!email || !senha || !celular) {
      return res.status(400).json({ message: 'Email, senha e celular são obrigatórios.' });
    }
    const cargo = role || 'funcionario';
    if (!STAFF_ROLES.includes(cargo)) {
      return res.status(400).json({ message: 'Cargo invalido.' });
    }
    if (!canAssignRole(req.user?.role, cargo)) {
      return res.status(403).json({ message: 'Voce nao tem permissao para definir este cargo.' });
    }

    const existe = await User.findOne({ email });
    if (existe) return res.status(400).json({ message: 'Email já cadastrado.' });

    const hash = await bcrypt.hash(senha, 10);
    const conta = (tipoConta === 'pessoa_juridica') ? 'pessoa_juridica' : 'pessoa_fisica';

    const doc = { tipoConta: conta, email, senha: hash, celular, role: cargo };
    if (Object.prototype.hasOwnProperty.call(req.body, 'situacao')) {
      const situacao = parseEmployeeSituation(req.body.situacao);
      if (!situacao) return res.status(400).json({ message: 'Situação do funcionário inválida.' });
      doc.situacao = situacao;
    }
    const desktopLogin = await desktopLoginFields(req);
    if (desktopLogin.status) return res.status(desktopLogin.status).json({ message: desktopLogin.message });
    Object.assign(doc, desktopLogin.fields);
    if (telefone) doc.telefone = telefone;
    if (conta === 'pessoa_juridica') {
      doc.nomeContato = (nomeContato || nome || '').trim();
      if (razaoSocial) doc.razaoSocial = razaoSocial.trim();
    } else {
      doc.nomeCompleto = (nomeCompleto || nome || '').trim();
    }

    if (typeof req.body.genero !== 'undefined') {
      doc.genero = (req.body.genero || '').trim();
    } else if (typeof req.body.sexo !== 'undefined') {
      doc.genero = (req.body.sexo || '').trim();
    }

    if (Object.prototype.hasOwnProperty.call(req.body, 'dataNascimento')) {
      doc.dataNascimento = parseDate(req.body.dataNascimento);
    }
    const racaCor = parseEnum(req.body.racaCor, RACA_COR_OPCOES);
    if (racaCor !== undefined) {
      doc.racaCor = racaCor;
    }
    const deficiencia = parseEnum(req.body.deficiencia, DEFICIENCIA_OPCOES);
    if (deficiencia !== undefined) {
      doc.deficiencia = deficiencia;
    }
    const estadoCivil = parseEnum(req.body.estadoCivil, ESTADO_CIVIL_OPCOES);
    if (estadoCivil !== undefined) {
      doc.estadoCivil = estadoCivil;
    }

    if (Object.prototype.hasOwnProperty.call(req.body, 'rgEmissao')) {
      doc.rgEmissao = parseDate(req.body.rgEmissao);
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'rgNumero')) {
      const rgNumero = (req.body.rgNumero || '').trim();
      doc.rgNumero = rgNumero || null;
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'rgOrgaoExpedidor')) {
      const rgOrgao = (req.body.rgOrgaoExpedidor || '').trim();
      doc.rgOrgaoExpedidor = rgOrgao || null;
    }

    if (Object.prototype.hasOwnProperty.call(req.body, 'cpf')) {
      const cpfDigits = String(req.body.cpf || '').replace(/\D/g, '');
      doc.cpf = cpfDigits || null;
    }

    const ALLOWED_GROUPS = ['gerente','vendedor','esteticista','veterinario'];
    let gruposArr = [];
    if (Array.isArray(grupos)) gruposArr = grupos;
    else if (typeof grupos === 'string' && grupos) gruposArr = [grupos];
    gruposArr = [...new Set(gruposArr.filter(g => ALLOWED_GROUPS.includes(g)))];
    doc.grupos = gruposArr;

    if (Object.prototype.hasOwnProperty.call(req.body, 'userGroup')) {
      const rawGroup = req.body.userGroup;
      if (rawGroup === null || rawGroup === '') {
        doc.userGroup = null;
      } else if (mongoose.Types.ObjectId.isValid(rawGroup)) {
        const groupExists = await UserGroup.findById(rawGroup).select('_id').lean();
        if (!groupExists) {
          return res.status(400).json({ message: 'Grupo de usuário não encontrado.' });
        }
        doc.userGroup = rawGroup;
      } else {
        return res.status(400).json({ message: 'Grupo de usuário inválido.' });
      }
    }

    // Empresas (lojas): aceita array/string de IDs; valida ObjectId e existência
    let empresasArr = [];
    if (Array.isArray(req.body.empresas)) empresasArr = req.body.empresas;
    else if (typeof req.body.empresas === 'string' && req.body.empresas) empresasArr = [req.body.empresas];
    empresasArr = [...new Set(empresasArr)].filter(id => mongoose.Types.ObjectId.isValid(id));
    if (empresasArr.length) {
      const exists = await Store.find({ _id: { $in: empresasArr } }).select('_id').lean();
      const foundIds = new Set(exists.map(e => String(e._id)));
      empresasArr = empresasArr.filter(id => foundIds.has(String(id)));
    }
    doc.empresas = empresasArr;

    if (Object.prototype.hasOwnProperty.call(req.body, 'empresaContratual')) {
      const empresaContratualId = normalizeStoreId(req.body.empresaContratual);
      if (!empresaContratualId) {
        doc.empresaContratual = null;
      } else {
        const exists = await Store.exists({ _id: empresaContratualId });
        if (!exists) {
          return res.status(400).json({ message: 'Empresa contratual nao encontrada.' });
        }
        doc.empresaContratual = empresaContratualId;
      }
    }

    if (Object.prototype.hasOwnProperty.call(req.body, 'periodoExperienciaInicio')) {
      doc.periodoExperienciaInicio = parseDate(req.body.periodoExperienciaInicio);
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'periodoExperienciaFim')) {
      doc.periodoExperienciaFim = parseDate(req.body.periodoExperienciaFim);
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'dataAdmissao')) {
      doc.dataAdmissao = parseDate(req.body.dataAdmissao);
    }
    const diasProrrogacao = parseNumber(req.body.diasProrrogacaoExperiencia, { min: 0 });
    if (diasProrrogacao !== undefined) {
      doc.diasProrrogacaoExperiencia = diasProrrogacao;
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'exameMedico')) {
      doc.exameMedico = parseDate(req.body.exameMedico);
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'dataDemissao')) {
      doc.dataDemissao = parseDate(req.body.dataDemissao);
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'cargoCarteira')) {
      const cargo = (req.body.cargoCarteira || '').trim();
      doc.cargoCarteira = cargo || null;
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'habilitacaoNumero')) {
      const habilitacaoNumero = (req.body.habilitacaoNumero || '').trim();
      doc.habilitacaoNumero = habilitacaoNumero || null;
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'habilitacaoCategoria')) {
      const categoria = (req.body.habilitacaoCategoria || '').trim();
      doc.habilitacaoCategoria = categoria || null;
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'habilitacaoOrgaoEmissor')) {
      const orgao = (req.body.habilitacaoOrgaoEmissor || '').trim();
      doc.habilitacaoOrgaoEmissor = orgao || null;
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'habilitacaoValidade')) {
      doc.habilitacaoValidade = parseDate(req.body.habilitacaoValidade);
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'nomeMae')) {
      const nomeMae = (req.body.nomeMae || '').trim();
      doc.nomeMae = nomeMae || null;
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'nascimentoMae')) {
      doc.nascimentoMae = parseDate(req.body.nascimentoMae);
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'nomeConjuge')) {
      const nomeConjuge = (req.body.nomeConjuge || '').trim();
      doc.nomeConjuge = nomeConjuge || null;
    }
    const formaPagamento = parseEnum(req.body.formaPagamento, ['mensal', 'quinzenal', 'semanal', 'diaria']);
    if (formaPagamento !== undefined) {
      doc.formaPagamento = formaPagamento;
    }
    const tipoContrato = parseEnum(req.body.tipoContrato, ['clt', 'mei', 'estagiario', 'temporario', 'avulso']);
    if (tipoContrato !== undefined) {
      doc.tipoContrato = tipoContrato;
    }
    const salarioContratual = parseNumber(req.body.salarioContratual, { allowFloat: true, min: 0 });
    if (salarioContratual !== undefined) {
      doc.salarioContratual = salarioContratual;
    }
    const horasSemanais = parseNumber(req.body.horasSemanais, { allowFloat: true, min: 0 });
    if (horasSemanais !== undefined) {
      doc.horasSemanais = horasSemanais;
    }
    const horasMensais = parseNumber(req.body.horasMensais, { allowFloat: true, min: 0 });
    if (horasMensais !== undefined) {
      doc.horasMensais = horasMensais;
    }
    const passagensPorDia = parseNumber(req.body.passagensPorDia, { min: 0 });
    if (passagensPorDia !== undefined) {
      doc.passagensPorDia = passagensPorDia;
    }
    const valorPassagem = parseNumber(req.body.valorPassagem, { allowFloat: true, min: 0 });
    if (valorPassagem !== undefined) {
      doc.valorPassagem = valorPassagem;
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'banco')) {
      const banco = (req.body.banco || '').trim();
      doc.banco = banco || null;
    }
    const tipoContaBancaria = parseEnum(req.body.tipoContaBancaria, ['corrente', 'poupanca', 'cartao_salario', 'conta_salario']);
    if (tipoContaBancaria !== undefined) {
      doc.tipoContaBancaria = tipoContaBancaria;
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'agencia')) {
      const agencia = (req.body.agencia || '').trim();
      doc.agencia = agencia || null;
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'conta')) {
      const conta = (req.body.conta || '').trim();
      doc.conta = conta || null;
    }
    const tipoChavePix = parseEnum(req.body.tipoChavePix, ['cpf', 'cnpj', 'email', 'telefone']);
    if (tipoChavePix !== undefined) {
      doc.tipoChavePix = tipoChavePix;
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'chavePix')) {
      const chavePix = (req.body.chavePix || '').trim();
      doc.chavePix = chavePix || null;
    }

    if (Object.prototype.hasOwnProperty.call(req.body, 'cursos')) {
      doc.cursos = sanitizeCursosPayload(req.body.cursos);
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'horarios')) {
      doc.horarios = sanitizeHorariosPayload(req.body.horarios);
    }

    const novo = await User.create(doc);
    res.status(201).json({ message: 'Funcionário criado com sucesso.', id: novo._id });
  } catch (err) {
    if (desktopLoginConflict(err, res)) return;
    console.error(err);
    res.status(500).json({ message: 'Erro ao criar funcionário.' });
  }
});

// ATUALIZA funcionário (policy aplicada para mudar role)
router.put('/:id', authMiddleware, requireAdmin, async (req, res) => {
  try {
    const { nome, nomeCompleto, nomeContato, razaoSocial, email, senha, role, tipoConta, celular, telefone, grupos } = req.body;

    const target = await User.findById(req.params.id).select('role masterIdentity empresaPrincipal empresaContratual empresas situacao dataDemissao').lean();
    if (!target) return res.status(404).json({ message: 'Funcionário não encontrado.' });

    const update = {};
    if (Object.prototype.hasOwnProperty.call(req.body, 'situacao')) {
      const situacao = parseEmployeeSituation(req.body.situacao);
      if (!situacao) return res.status(400).json({ message: 'Situação do funcionário inválida.' });
      update.situacao = situacao;
    }
    const desktopLogin = await desktopLoginFields(req, target);
    if (desktopLogin.status) return res.status(desktopLogin.status).json({ message: desktopLogin.message });
    Object.assign(update, desktopLogin.fields);
    if (email) update.email = email;
    if (celular) update.celular = celular;
    if (typeof telefone !== 'undefined') update.telefone = telefone || '';

    if (role) {
      if (!STAFF_ROLES.includes(role)) {
        return res.status(400).json({ message: 'Cargo inválido.' });
      }
      if (!canChangeRole(req.user?.role, target.role, role)) {
        return res.status(403).json({ message: 'Você não tem permissão para alterar este cargo.' });
      }
      update.role = role;
    }

    if (typeof grupos !== 'undefined') {
      const ALLOWED_GROUPS = ['gerente','vendedor','esteticista','veterinario'];
      let arr = [];
      if (Array.isArray(grupos)) arr = grupos;
      else if (typeof grupos === 'string' && grupos) arr = [grupos];
      arr = [...new Set(arr.filter(g => ALLOWED_GROUPS.includes(g)))];
      update.grupos = arr;

      if (typeof req.body.empresas !== 'undefined') {
        let arr = [];
        if (Array.isArray(req.body.empresas)) arr = req.body.empresas;
        else if (typeof req.body.empresas === 'string' && req.body.empresas) arr = [req.body.empresas];
        arr = [...new Set(arr)].filter(id => mongoose.Types.ObjectId.isValid(id));
        if (arr.length) {
          const exists = await Store.find({ _id: { $in: arr } }).select('_id').lean();
          const foundIds = new Set(exists.map(e => String(e._id)));
          arr = arr.filter(id => foundIds.has(String(id)));
        }
        update.empresas = arr;
      }
    }

    if (Object.prototype.hasOwnProperty.call(req.body, 'empresaContratual')) {
      const empresaContratualId = normalizeStoreId(req.body.empresaContratual);
      if (!empresaContratualId) {
        update.empresaContratual = null;
      } else {
        const exists = await Store.exists({ _id: empresaContratualId }).select('_id').lean();
        if (!exists) {
          return res.status(400).json({ message: 'Empresa contratual nao encontrada.' });
        }
        update.empresaContratual = empresaContratualId;
      }
    }

    if (Object.prototype.hasOwnProperty.call(req.body, 'userGroup')) {
      const rawGroup = req.body.userGroup;
      if (rawGroup === null || rawGroup === '') {
        update.userGroup = null;
      } else if (mongoose.Types.ObjectId.isValid(rawGroup)) {
        const exists = await UserGroup.findById(rawGroup).select('_id').lean();
        if (!exists) return res.status(400).json({ message: 'Grupo de usuário não encontrado.' });
        update.userGroup = rawGroup;
      } else {
        return res.status(400).json({ message: 'Grupo de usuário inválido.' });
      }
    }

    const conta = (tipoConta === 'pessoa_juridica') ? 'pessoa_juridica' : undefined;
    if (conta === 'pessoa_juridica') {
      if (nomeContato || nome) update.nomeContato = (nomeContato || nome).trim();
      if (razaoSocial) update.razaoSocial = razaoSocial.trim();
    } else {
      if (nomeCompleto || nome) update.nomeCompleto = (nomeCompleto || nome).trim();
    }

    if (senha && senha.length >= 8) update.senha = await bcrypt.hash(senha, 10);

    if (Object.prototype.hasOwnProperty.call(req.body, 'rgEmissao')) {
      update.rgEmissao = parseDate(req.body.rgEmissao);
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'rgNumero')) {
      const rgNumero = (req.body.rgNumero || '').trim();
      update.rgNumero = rgNumero || null;
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'rgOrgaoExpedidor')) {
      const rgOrgao = (req.body.rgOrgaoExpedidor || '').trim();
      update.rgOrgaoExpedidor = rgOrgao || null;
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'cpf')) {
      const cpfDigits = String(req.body.cpf || '').replace(/\D/g, '');
      update.cpf = cpfDigits || null;
    }

    if (typeof req.body.genero !== 'undefined') {
      update.genero = (req.body.genero || '').trim();
    } else if (typeof req.body.sexo !== 'undefined') {
      update.genero = (req.body.sexo || '').trim();
    }

    if (Object.prototype.hasOwnProperty.call(req.body, 'dataNascimento')) {
      update.dataNascimento = parseDate(req.body.dataNascimento);
    }
    const racaCorUpdate = parseEnum(req.body.racaCor, RACA_COR_OPCOES);
    if (racaCorUpdate !== undefined) {
      update.racaCor = racaCorUpdate;
    }
    const deficienciaUpdate = parseEnum(req.body.deficiencia, DEFICIENCIA_OPCOES);
    if (deficienciaUpdate !== undefined) {
      update.deficiencia = deficienciaUpdate;
    }
    const estadoCivilUpdate = parseEnum(req.body.estadoCivil, ESTADO_CIVIL_OPCOES);
    if (estadoCivilUpdate !== undefined) {
      update.estadoCivil = estadoCivilUpdate;
    }

    if (Object.prototype.hasOwnProperty.call(req.body, 'periodoExperienciaInicio')) {
      update.periodoExperienciaInicio = parseDate(req.body.periodoExperienciaInicio);
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'periodoExperienciaFim')) {
      update.periodoExperienciaFim = parseDate(req.body.periodoExperienciaFim);
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'dataAdmissao')) {
      update.dataAdmissao = parseDate(req.body.dataAdmissao);
    }
    const diasProrrogacao = parseNumber(req.body.diasProrrogacaoExperiencia, { min: 0 });
    if (diasProrrogacao !== undefined) {
      update.diasProrrogacaoExperiencia = diasProrrogacao;
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'exameMedico')) {
      update.exameMedico = parseDate(req.body.exameMedico);
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'dataDemissao')) {
      update.dataDemissao = parseDate(req.body.dataDemissao);
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'cargoCarteira')) {
      const cargo = (req.body.cargoCarteira || '').trim();
      update.cargoCarteira = cargo || null;
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'habilitacaoNumero')) {
      const habilitacaoNumero = (req.body.habilitacaoNumero || '').trim();
      update.habilitacaoNumero = habilitacaoNumero || null;
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'habilitacaoCategoria')) {
      const categoria = (req.body.habilitacaoCategoria || '').trim();
      update.habilitacaoCategoria = categoria || null;
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'habilitacaoOrgaoEmissor')) {
      const orgao = (req.body.habilitacaoOrgaoEmissor || '').trim();
      update.habilitacaoOrgaoEmissor = orgao || null;
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'habilitacaoValidade')) {
      update.habilitacaoValidade = parseDate(req.body.habilitacaoValidade);
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'nomeMae')) {
      const nomeMae = (req.body.nomeMae || '').trim();
      update.nomeMae = nomeMae || null;
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'nascimentoMae')) {
      update.nascimentoMae = parseDate(req.body.nascimentoMae);
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'nomeConjuge')) {
      const nomeConjuge = (req.body.nomeConjuge || '').trim();
      update.nomeConjuge = nomeConjuge || null;
    }
    const formaPagamento = parseEnum(req.body.formaPagamento, ['mensal', 'quinzenal', 'semanal', 'diaria']);
    if (formaPagamento !== undefined) {
      update.formaPagamento = formaPagamento;
    }
    const tipoContrato = parseEnum(req.body.tipoContrato, ['clt', 'mei', 'estagiario', 'temporario', 'avulso']);
    if (tipoContrato !== undefined) {
      update.tipoContrato = tipoContrato;
    }
    const salarioContratual = parseNumber(req.body.salarioContratual, { allowFloat: true, min: 0 });
    if (salarioContratual !== undefined) {
      update.salarioContratual = salarioContratual;
    }
    const horasSemanais = parseNumber(req.body.horasSemanais, { allowFloat: true, min: 0 });
    if (horasSemanais !== undefined) {
      update.horasSemanais = horasSemanais;
    }
    const horasMensais = parseNumber(req.body.horasMensais, { allowFloat: true, min: 0 });
    if (horasMensais !== undefined) {
      update.horasMensais = horasMensais;
    }
    const passagensPorDia = parseNumber(req.body.passagensPorDia, { min: 0 });
    if (passagensPorDia !== undefined) {
      update.passagensPorDia = passagensPorDia;
    }
    const valorPassagem = parseNumber(req.body.valorPassagem, { allowFloat: true, min: 0 });
    if (valorPassagem !== undefined) {
      update.valorPassagem = valorPassagem;
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'banco')) {
      const banco = (req.body.banco || '').trim();
      update.banco = banco || null;
    }
    const tipoContaBancaria = parseEnum(req.body.tipoContaBancaria, ['corrente', 'poupanca', 'cartao_salario', 'conta_salario']);
    if (tipoContaBancaria !== undefined) {
      update.tipoContaBancaria = tipoContaBancaria;
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'agencia')) {
      const agencia = (req.body.agencia || '').trim();
      update.agencia = agencia || null;
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'conta')) {
      const conta = (req.body.conta || '').trim();
      update.conta = conta || null;
    }
    const tipoChavePix = parseEnum(req.body.tipoChavePix, ['cpf', 'cnpj', 'email', 'telefone']);
    if (tipoChavePix !== undefined) {
      update.tipoChavePix = tipoChavePix;
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'chavePix')) {
      const chavePix = (req.body.chavePix || '').trim();
      update.chavePix = chavePix || null;
    }

    if (Object.prototype.hasOwnProperty.call(req.body, 'cursos')) {
      update.cursos = sanitizeCursosPayload(req.body.cursos);
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'horarios')) {
      update.horarios = sanitizeHorariosPayload(req.body.horarios);
    }

    const previousDate = target.dataDemissao ? new Date(target.dataDemissao).getTime() : null;
    const nextDate = Object.hasOwn(update, 'dataDemissao') ? update.dataDemissao : target.dataDemissao;
    const statusChanged = Object.hasOwn(update, 'situacao') && update.situacao !== employeeSituation(target);
    const dateChanged = (nextDate ? new Date(nextDate).getTime() : null) !== previousDate;
    if (statusChanged || dateChanged) {
      const actorRole = req.user.role;
      const access = await resolveUserStoreAccess(req, req.user.id);
      const stores = [target.empresaPrincipal, target.empresaContratual, ...(target.empresas || [])].map(normalizeStoreId);
      if (target.masterIdentity || !canChangeRole(actorRole, target.role, target.role)
          || (!access.allowAllStores && !stores.some(store => access.allowedStoreIds.includes(store)))) {
        return res.status(403).json({ message: 'Seu acesso não permite alterar a situação deste funcionário.' });
      }
      if (update.situacao === 'ativo' && nextDate) {
        return res.status(400).json({ message: 'Remova a data de demissão antes de reativar o funcionário.' });
      }
    }

    const updated = await User.findByIdAndUpdate(
      req.params.id,
      update,
      { new: true, runValidators: true, fields: 'nomeCompleto nomeContato razaoSocial email role tipoConta celular telefone cpf cnpj grupos empresas empresaContratual userGroup genero dataNascimento racaCor deficiencia estadoCivil rgEmissao rgNumero rgOrgaoExpedidor situacao criadoEm dataCadastro periodoExperienciaInicio periodoExperienciaFim dataAdmissao diasProrrogacaoExperiencia exameMedico dataDemissao cargoCarteira habilitacaoNumero habilitacaoCategoria habilitacaoOrgaoEmissor habilitacaoValidade nomeMae nascimentoMae nomeConjuge formaPagamento tipoContrato salarioContratual horasSemanais horasMensais passagensPorDia valorPassagem banco tipoContaBancaria agencia conta tipoChavePix chavePix cursos horarios codigoCliente' }
    ).populate('userGroup', 'nome codigo comissaoPercent').populate('empresaContratual', 'nome razaoSocial nomeFantasia').lean();

    res.json({
      message: 'Funcionário atualizado com sucesso.',
      funcionario: { ...userToDTO(updated), codigo: parseCodigoCliente(updated.codigoCliente), codigoCliente: parseCodigoCliente(updated.codigoCliente),
        ...(desktopLogin.fields ? { desktopUsername: desktopLogin.fields.desktopUsername } : {}) },
    });
  } catch (err) {
    if (desktopLoginConflict(err, res)) return;
    console.error(err);
    res.status(500).json({ message: 'Erro ao atualizar funcionário.' });
  }
});

// REMOVER do quadro (rebaixa para cliente) com policy
router.delete('/:id', authMiddleware, requireAdmin, async (req, res) => {
  try {
    const actorRole = req.user?.role;
    const target = await User.findById(req.params.id, 'role');
    if (!target) return res.status(404).json({ message: 'Funcionário não encontrado.' });

    if (!(actorRole === 'admin_master' || (actorRole === 'admin' && roleRank[target.role] < roleRank.admin))) {
      return res.status(403).json({ message: 'Você não tem permissão para remover este usuário do quadro.' });
    }

    target.role = 'cliente';
    await target.save();
    res.json({ message: 'Funcionário removido com sucesso.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erro ao remover funcionário.' });
  }
});

module.exports = router;
