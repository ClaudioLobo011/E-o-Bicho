const { resolveServiceCommission, commissionAmount } = require('../../scripts/common/professional-commission-engine');
const { commissionPaymentCoverage } = require('../../scripts/common/commission-payment-coverage');
const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const requireAuth = require('../middlewares/requireAuth');
const authorizeRoles = require('../middlewares/authorizeRoles');
const Pdv = require('../models/Pdv');
const PdvState = require('../models/PdvState');
const PdvStateSale = require('../models/PdvStateSale');
const PaymentMethod = require('../models/PaymentMethod');
const paymentMetadata = require('../utils/pdvPaymentMetadata');
const Product = require('../models/Product');
const User = require('../models/User');
const { canEmployeeLogIn, isEmployeeSelectable } = require('../utils/employeeSituation');
const Pet = require('../models/Pet');
const { desktopPetAppearance } = require('../utils/petAppearance');
const UserAddress = require('../models/UserAddress');
const PdvDesktopHost = require('../models/PdvDesktopHost');
const PdvDesktopEvent = require('../models/PdvDesktopEvent');
const { processAppointmentEvent } = require('../services/desktopAppointmentTransaction');
const PdvCodeRange = require('../models/PdvCodeRange');
const PdvConversionBackup = require('../models/PdvConversionBackup');
const AccountReceivable = require('../models/AccountReceivable');
const Appointment = require('../models/Appointment');
const Exchange = require('../models/Exchange');
const Transfer = require('../models/Transfer');
const VetAttachment = require('../models/VetAttachment');
const FiscalDefaultRule = require('../models/FiscalDefaultRule');
const Store = require('../models/Store');
const Deposit = require('../models/Deposit');
const Service = require('../models/Service');
const ProfessionalCommissionConfig = require('../models/ProfessionalCommissionConfig');
const pdvDomain = require('./pdvs');
const { syncActiveDeliveryCustomer } = require('../services/desktopDeliveryCustomer');
const { adjustProductStockForDeposit, toObjectIdOrNull } = require('../utils/inventoryStock');
const { decryptBuffer, decryptText } = require('../utils/certificates');
const { deriveAppointmentStatus } = require('../services/appointmentStatus');
const { normalizeBrazilPhone, phoneLookupQuery, effectiveWebAccountStatus } = require('../utils/customerIdentity');
const { isR2Configured, uploadBufferToR2, buildPublicUrl } = require('../utils/cloudflareR2');
const createDesktopSyncV2Router = require('./pdvDesktopSyncV2');
const { reserveScopedSequence, pdvSaleSequenceKey, pdvBudgetSequenceKey } = require('../utils/sequences');
const { canonicalSaleCodeIdentifier, historicalPdvSequence } = require('../utils/pdvCodeSequences');
const { getPdvNfseConfiguration } = require('../utils/nfseEnvironment');
const desktopCredentials = require('../utils/desktopCredentials');
const desktopMasterLogin = require('../services/desktopMasterLogin').createDesktopMasterLogin({ User });

const router = express.Router();
require('../services/desktopPetHistory').registerPetHistory(router, authenticateHost);
const adminOnly = [requireAuth, authorizeRoles('admin', 'admin_master')];
const hash = (value) => crypto.createHash('sha256').update(String(value || '')).digest('hex');
const clean = (value) => String(value || '').trim();
const desktopEventError = (message, code, disposition = 'conflict') => {
  const error = new Error(message);
  error.code = code;
  error.disposition = disposition;
  error.retryable = false;
  return error;
};
const desktopAddressZip = (entry = {}) => clean(entry.zipCode || entry.cep).replace(/\D/g, '');
const desktopCustomerAddressCandidates = (source = {}) => (
  Array.isArray(source.addresses) && source.addresses.length
    ? source.addresses
    : source.address && typeof source.address === 'object' ? [source.address] : []
).filter((entry) => entry && typeof entry === 'object');
const requireDesktopCustomerCep = (source = {}) => {
  const candidates = desktopCustomerAddressCandidates(source);
  if (!candidates.length || !candidates.every((entry) => desktopAddressZip(entry).length === 8)) {
    throw desktopEventError(
      'Informe um CEP válido com 8 dígitos para cadastrar o cliente.',
      'CUSTOMER_CEP_REQUIRED',
      'requires_action'
    );
  }
};
const desktopAppointmentReference = (value) => {
  const reference = clean(value);
  const marker = ':occurrence:';
  const markerIndex = reference.indexOf(marker);
  return markerIndex < 0
    ? { reference, appointmentId: reference, occurrenceKey: '' }
    : { reference, appointmentId: reference.slice(0, markerIndex), occurrenceKey: reference.slice(markerIndex + marker.length) };
};
const resolveDesktopAppointmentReference = async (value, host) => {
  const parsed = desktopAppointmentReference(value);
  if (mongoose.Types.ObjectId.isValid(parsed.appointmentId)) return parsed;
  const mutationId = parsed.appointmentId.startsWith('local:')
    ? parsed.appointmentId.slice('local:'.length)
    : parsed.appointmentId;
  if (!mutationId) return parsed;
  const appointment = await Appointment.findOne({
    clientMutationId: mutationId,
    store: host.empresa,
  }).select('_id').lean();
  if (!appointment) return parsed;
  const appointmentId = String(appointment._id);
  return {
    ...parsed,
    originalReference: parsed.reference,
    appointmentId,
    reference: parsed.occurrenceKey
      ? `${appointmentId}:occurrence:${parsed.occurrenceKey}`
      : appointmentId,
  };
};
const resolveDesktopAppointmentReferences = async (values, host) => {
  const resolved = await Promise.all((values || []).map((value) => resolveDesktopAppointmentReference(value, host)));
  return Array.from(new Map(resolved
    .filter((entry) => mongoose.Types.ObjectId.isValid(entry.appointmentId))
    .map((entry) => [`${entry.appointmentId}:${entry.occurrenceKey}`, entry])).values());
};
const desktopEventActor = (source, host) => ({
  id: clean(source?.operator?.id) || String(host._id),
  name: clean(source?.operator?.name) || host.name || 'PDV Desktop',
  email: clean(source?.operator?.email),
  role: clean(source?.operator?.role) || 'desktop',
});
const userName = (user) => clean(user?.nomeCompleto || user?.nomeContato || user?.razaoSocial || user?.email);
const DESKTOP_STAFF_ROLES = new Set(['funcionario', 'franqueado', 'franqueador', 'admin', 'admin_master']);

const DESKTOP_SYNC_METRIC_PATHS = new Set([
  '/bootstrap', '/sales/history', '/catalog/products', '/directory/snapshot',
  '/appointments', '/deliveries', '/transfers', '/customer-sales-history/snapshot',
]);

function countSyncDocuments(payload) {
  if (!payload || typeof payload !== 'object') return 0;
  return Object.values(payload).reduce((total, value) => total + (Array.isArray(value) ? value.length : 0), 0);
}

function desktopSyncMetrics(req, res, next) {
  const isSyncRoute = req.method === 'GET'
    && (req.path.startsWith('/sync/v2/') || DESKTOP_SYNC_METRIC_PATHS.has(req.path) || /^\/customers\/[^/]+\/sales-history$/.test(req.path));
  if (!isSyncRoute) return next();
  const startedAt = process.hrtime.bigint();
  const originalJson = res.json.bind(res);
  res.json = (payload) => {
    const serialized = JSON.stringify(payload ?? null);
    const metric = {
      route: String(req.originalUrl || req.path).split('?')[0],
      status: res.statusCode,
      documents: countSyncDocuments(payload),
      bytes: Buffer.byteLength(serialized, 'utf8'),
      durationMs: Number(process.hrtime.bigint() - startedAt) / 1e6,
      pdv: String(req.desktopHost?.pdv || ''),
      host: String(req.desktopHost?._id || ''),
      syncType: req.path.endsWith('/bootstrap') ? 'configuration' : ((req.query?.cursor||req.query?.since) ? 'incremental' : req.query?.offset!==undefined ? 'page' : 'initial'),
      cursor: clean(req.query?.cursor||req.query?.since),
    };
    console.info('[PDV_SYNC_METRIC]', JSON.stringify({ ...metric, durationMs: Number(metric.durationMs.toFixed(2)) }));
    res.set('X-PDV-Sync-Documents', String(metric.documents));
    res.set('X-PDV-Sync-Bytes', String(metric.bytes));
    res.set('X-PDV-Sync-Duration-Ms', metric.durationMs.toFixed(2));
    res.set('X-PDV-Sync-Type', metric.syncType);
    res.set('X-PDV-Sync-Cursor-Used', metric.cursor ? 'true' : 'false');
    return originalJson(payload);
  };
  return next();
}

router.use(desktopSyncMetrics);

function desktopOperatorIdentifierQuery(identifier) {
  const raw = clean(identifier);
  if (!raw) return null;
  const digits = raw.replace(/\D/g, '');
  const variants = [{ email: raw.toLowerCase() }];
  if (digits.length === 11) variants.push({ cpf: raw }, { cpf: digits }, { cpf: `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9)}` });
  if (digits.length === 14) variants.push({ cnpj: raw }, { cnpj: digits }, { cnpj: `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}/${digits.slice(8, 12)}-${digits.slice(12)}` });
  return { $or: variants };
}

function desktopOperatorBelongsToCompany(user, companyId) {
  const companies = [user?.empresaPrincipal, user?.empresaContratual, ...(Array.isArray(user?.empresas) ? user.empresas : [])]
    .filter(Boolean).map(String);
  return companies.includes(String(companyId));
}
function desktopOperatorCanAccessCompany(user, companyId) {
  if (['admin', 'admin_master', 'franqueador'].includes(String(user?.role || '').toLowerCase())) return true;
  return desktopOperatorBelongsToCompany(user, companyId);
}
function desktopOperatorIsActive(user) {
  return DESKTOP_STAFF_ROLES.has(String(user?.role || '').toLowerCase())
    && canEmployeeLogIn(user);
}

const normalizeDigits = (value) => clean(value).replace(/\D/g, '');
const normalizeSearchText = (value) => clean(value).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const desktopSaleCustomerMatches = (sale, customer) => {
  const customerId = clean(customer?._id);
  const saleCustomerId = clean(sale?.customerId || sale?.customer?.id || sale?.customer?._id || sale?.snapshotCustomer?.id || sale?.snapshotCustomer?._id);
  if (customerId && saleCustomerId === customerId) return true;
  const document = normalizeDigits(customer?.cpf || customer?.cnpj);
  const saleDocument = normalizeDigits(sale?.customerDocument || sale?.customer?.document || sale?.snapshotCustomer?.documento);
  if (document && saleDocument === document) return true;
  const name = normalizeSearchText(userName(customer));
  const saleName = normalizeSearchText(sale?.customerName || sale?.customer?.name || sale?.customer?.nome || sale?.snapshotCustomer?.nome);
  return Boolean(name && saleName && (name === saleName || name.includes(saleName) || saleName.includes(name)));
};
const desktopSaleDate = (sale) => new Date(sale?.createdAt || sale?.updatedAt || sale?.date || 0).getTime() || 0;
const dedupeDesktopSales = (sales) => {
  const unique = new Map();
  for (const sale of sales) {
    const id = clean(sale?.id || sale?._id);
    const code = clean(sale?.saleCode || sale?.saleCodeLabel).toUpperCase();
    const key = id ? `id:${id}` : code ? `code:${code}` : '';
    if (key && !unique.has(key)) unique.set(key, sale);
  }
  return [...unique.values()].sort((left, right) => desktopSaleDate(right) - desktopSaleDate(left));
};

const addressLookupCache = new Map();
const expandStreetAbbreviation = (value) => {
  const input = clean(value).replace(/\s+/g, ' ');
  const replacements = [
    [/^r\.?\s+/i, 'Rua '], [/^av\.?\s+/i, 'Avenida '], [/^al\.?\s+/i, 'Alameda '],
    [/^estr\.?\s+/i, 'Estrada '], [/^est\.?\s+/i, 'Estrada '], [/^rod\.?\s+/i, 'Rodovia '],
    [/^tv\.?\s+/i, 'Travessa '], [/^trav\.?\s+/i, 'Travessa '], [/^pç\.?\s+/i, 'Praça '],
    [/^pc\.?\s+/i, 'Praça '], [/^lgo\.?\s+/i, 'Largo '], [/^vl\.?\s+/i, 'Vila '],
  ];
  for (const [pattern, replacement] of replacements) if (pattern.test(input)) return input.replace(pattern, replacement);
  return input;
};
const addressDistanceKm = (origin, target) => {
  if (![origin?.lat, origin?.lon, target?.lat, target?.lon].every(Number.isFinite)) return Number.POSITIVE_INFINITY;
  const radians = (value) => value * Math.PI / 180;
  const dLat = radians(target.lat - origin.lat); const dLon = radians(target.lon - origin.lon);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(radians(origin.lat)) * Math.cos(radians(target.lat)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};
const fetchAddressJson = async (url, headers = {}) => {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(`Consulta de endereço falhou (${response.status}).`);
  return response.json();
};

function encodeCursor(value) {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

function decodeCursor(value) {
  if (!value) return null;
  try {
    const parsed = JSON.parse(Buffer.from(String(value), 'base64url').toString('utf8'));
    const updatedAt = new Date(parsed.updatedAt);
    if (!mongoose.Types.ObjectId.isValid(parsed.id) || Number.isNaN(updatedAt.getTime())) return null;
    return { id: new mongoose.Types.ObjectId(parsed.id), updatedAt };
  } catch {
    return null;
  }
}

function productForDesktop(product, pdv, empresaId, fiscalRules = new Map()) {
  const depositId = clean(pdv?.configuracoesEstoque?.depositoPadrao?._id || pdv?.configuracoesEstoque?.depositoPadrao);
  const depositStock = Array.isArray(product.estoques)
    ? product.estoques.find((item) => clean(item?.deposito?._id || item?.deposito) === depositId)
    : null;
  const companyFiscal = product.fiscalPorEmpresa?.[empresaId] || product.fiscalPorEmpresa?.get?.(empresaId) || null;
  const currentFiscal = companyFiscal || product.fiscal || {};
  const ruleCode = clean(currentFiscal.fiscalRuleCode || currentFiscal.regraFiscalCodigo || currentFiscal.ruleCode);
  const resolvedFiscal = ruleCode && fiscalRules.has(String(Number(ruleCode)))
    ? { ...fiscalRules.get(String(Number(ruleCode))), fiscalRuleCode: ruleCode }
    : currentFiscal;
  return {
    id: String(product._id),
    cod: product.cod,
    codbarras: product.codbarras,
    codigosComplementares: product.codigosComplementares || [],
    nome: product.nome,
    descricao: product.descricao || '',
    venda: Number(product.venda || 0),
    unidade: product.unidade || '',
    stock: Number(depositId ? (depositStock?.quantidade ?? 0) : (product.stock ?? 0)),
    inativo: Boolean(product.inativo),
    precoClube: product.precoClube ?? null,
    promocao: product.promocao || {},
    promocaoCondicional: product.promocaoCondicional || {},
    fracionado: product.fracionado || {},
    ncm: product.ncm || '',
    fiscal: resolvedFiscal,
    updatedAt: product.updatedAt || null,
  };
}

function desktopAppointmentItemDate(item, fallback) {
  const date = clean(item?.data);
  const time = clean(item?.hora);
  if (/^\d{4}-\d{2}-\d{2}$/.test(date) && /^\d{2}:\d{2}(?::\d{2})?$/.test(time)) {
    const parsed = new Date(`${date}T${time.length === 5 ? `${time}:00` : time}-03:00`);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    const fallbackDate = new Date(fallback || '');
    const localTime = Number.isNaN(fallbackDate.getTime())
      ? '00:00:00'
      : new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(fallbackDate);
    const parsed = new Date(`${date}T${localTime}-03:00`);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  const timeAsDate = new Date(time || '');
  if (!Number.isNaN(timeAsDate.getTime())) return timeAsDate;
  const fallbackDate = new Date(fallback || '');
  return Number.isNaN(fallbackDate.getTime()) ? null : fallbackDate;
}

function desktopServiceDate(item = {}, fallback) {
  const source = clean(item.serviceDate || item.dataPrestacao || item.appointmentDate || item.date || item.data);
  if (/^\d{4}-\d{2}-\d{2}$/.test(source)) return source;
  const date = new Date(source || fallback || '');
  if (Number.isNaN(date.getTime())) return source;
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

function desktopAppointmentOccurrenceKeys(appointment) {
  return new Set((appointment.itens || []).map(item =>
    desktopAppointmentItemDate(item, appointment.scheduledAt)?.toISOString()).filter(Boolean));
}

function appointmentForDesktop(appointment, occurrence = null) {
  const customer = appointment?.cliente && typeof appointment.cliente === 'object' ? appointment.cliente : null;
  const pet = appointment?.pet && typeof appointment.pet === 'object' ? appointment.pet : null;
  const professional = appointment?.profissional && typeof appointment.profissional === 'object' ? appointment.profissional : null;
  const sourceItems = occurrence?.items || (Array.isArray(appointment?.itens) ? appointment.itens : []);
  const services = sourceItems.map((item, index) => {
    const service = item?.servico && typeof item.servico === 'object' ? item.servico : null;
    const itemProfessional = item?.profissional && typeof item.profissional === 'object' ? item.profissional : null;
    return {
      id: clean(service?._id || item?.servico || `${appointment._id}:service:${index}`),
      serviceId: clean(service?._id || item?.servico),
      appointmentItemId: clean(item?._id),
      name: service?.nome || `Serviço ${index + 1}`,
      quantity: 1,
      unitPrice: Number(item?.valor ?? service?.valor ?? 0),
      professionalId: clean(itemProfessional?._id || item?.profissional),
      professionalName: userName(itemProfessional),
      time: item?.hora || '',
      date: desktopServiceDate(item, occurrence?.scheduledAt || appointment.scheduledAt),
      serviceDate: desktopServiceDate(item, occurrence?.scheduledAt || appointment.scheduledAt),
      status: item?.status || appointment.status || 'agendado',
      notes: item?.observacao || '',
    };
  });
  const sourceProducts = (Array.isArray(appointment?.clinicalProducts) ? appointment.clinicalProducts : []).filter((item) => !occurrence || clean(item?.occurrenceKey) === clean(occurrence.key));
  const clinicalProducts = sourceProducts.map((item, index) => {
    const product = item?.product && typeof item.product === 'object' ? item.product : null;
    return {
      id: clean(item?._id || `${appointment._id}:product:${index}`), sourceRecordId: clean(item?.sourceRecordId),
      productId: clean(product?._id || item?.product), name: item?.name || product?.nome || `Produto ${index + 1}`,
      code: item?.code || product?.cod || '', barcode: item?.barcode || product?.codbarras || '', quantity: Number(item?.quantity || 0),
      baseUnitPrice: Number(item?.unitPrice || 0), unitPrice: Number(item?.unitPrice || 0), itemDiscountValue: Number(item?.itemDiscountValue || 0),
      total: Number(item?.total || 0), itemType: 'product', type: 'product', occurrenceKey: clean(item?.occurrenceKey),
    };
  });
  const status = deriveAppointmentStatus({ ...appointment, itens: sourceItems });
  return {
    id: occurrence?.id || String(appointment._id),
    sourceAppointmentId: String(appointment._id),
    sourceOccurrenceKey: occurrence?.key || '',
    storeId: clean(appointment.store),
    customerId: clean(customer?._id || appointment.cliente),
    customerName: userName(customer),
    customerDocument: customer?.cpf || customer?.cnpj || '',
    customerPhone: customer?.celular || customer?.telefone || '',
    petId: clean(pet?._id || appointment.pet),
    petName: pet?.nome || '',
    professionalId: clean(professional?._id || appointment.profissional),
    professionalName: userName(professional),
    services,
    clinicalProducts,
    scheduledAt: occurrence?.scheduledAt || appointment.scheduledAt,
    total: Number(occurrence
      ? services.reduce((sum, item) => sum + Number(item.unitPrice || 0), 0) + clinicalProducts.reduce((sum, item) => sum + Number(item.total || 0), 0)
      : (appointment.valor || services.reduce((sum, item) => sum + Number(item.unitPrice || 0), 0) + clinicalProducts.reduce((sum, item) => sum + Number(item.total || 0), 0))),
    status,
    paid: Boolean(appointment.pago),
    commissionPaymentRequiresOccurrence: desktopAppointmentOccurrenceKeys(appointment).size > 1,
    commissionPackageItemCount: Array.isArray(appointment.itens) ? appointment.itens.length : 0,
    saleCode: appointment.codigoVenda || '',
    notes: appointment.observacoes || '',
    version: Number(appointment.version || 1),
    clientMutationId: appointment.clientMutationId || '',
    updatedAt: appointment.updatedAt || appointment.createdAt,
  };
}

function appointmentOccurrencesForDesktop(appointment, start, end) {
  const items = Array.isArray(appointment?.itens) ? appointment.itens : [];
  if (!items.length) return [appointmentForDesktop(appointment)];
  const groups = new Map();
  items.forEach((item) => {
    const scheduledAt = desktopAppointmentItemDate(item, appointment.scheduledAt);
    if (!scheduledAt || scheduledAt < start || scheduledAt >= end) return;
    const key = scheduledAt.toISOString();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  });
  return [...groups.entries()].map(([key, occurrenceItems]) => appointmentForDesktop(appointment, {
    id: `${appointment._id}:occurrence:${key}`,
    key,
    scheduledAt: key,
    items: occurrenceItems,
  }));
}

function snapshotChecksum(snapshot, stateSnapshot) {
  return hash(JSON.stringify({ snapshot, stateSnapshot }));
}

function desktopReceivableReference(pdvId, localId) {
  return `desktop:${clean(pdvId)}:${clean(localId)}`;
}

async function syncDesktopSaleReceivables(source, pdv, host) {
  const entries = Array.isArray(source?.receivables) ? source.receivables : [];
  if (!entries.length) return;
  const bankAccount = pdv?.configuracoesFinanceiro?.contaCorrente?._id || pdv?.configuracoesFinanceiro?.contaCorrente;
  const accountingAccount = pdv?.configuracoesFinanceiro?.contaContabilReceber?._id || pdv?.configuracoesFinanceiro?.contaContabilReceber;
  if (!mongoose.Types.ObjectId.isValid(bankAccount) || !mongoose.Types.ObjectId.isValid(accountingAccount)) throw new Error('Configure a conta corrente e a conta contábil de recebimento do PDV para sincronizar as parcelas do crediário.');
  for (const entry of entries) {
    const localId = clean(entry?.id);
    const customerId = clean(entry?.customerId || source.customerId);
    const paymentMethodId = clean(entry?.paymentMethodId);
    const dueDate = new Date(entry?.dueDate || source.createdAt || Date.now());
    const amount = Number(entry?.originalAmount || entry?.amount || 0);
    if (!localId || !mongoose.Types.ObjectId.isValid(customerId) || !(amount > 0) || Number.isNaN(dueDate.getTime())) throw new Error('Parcela do crediário inválida: confira cliente, valor e vencimento antes de sincronizar.');
    const originReference = desktopReceivableReference(pdv._id, localId);
    const issueDate = new Date(source.createdAt || Date.now());
    await AccountReceivable.updateOne(
      { originReference },
      {
        $setOnInsert: {
          code: `PDVD-${hash(originReference).slice(0, 16).toUpperCase()}`,
          company: host.empresa,
          customer: customerId,
          customerName: entry.customerName || source.customerName || '',
          installmentsCount: 1,
          issueDate,
          dueDate,
          totalValue: amount,
          bankAccount,
          accountingAccount,
          paymentMethod: mongoose.Types.ObjectId.isValid(paymentMethodId) ? paymentMethodId : undefined,
          documentNumber: `${source.saleCode || source.id || 'PDV'}-${Number(entry.installmentNumber || 1)}`,
          notes: `Parcela gerada pelo PDV Executável na venda ${source.saleCode || source.id || ''}.`,
          locked: true,
          lockReason: 'Lançamento gerado automaticamente pelo PDV Executável.',
          origin: 'pdv-desktop-sale',
          originReference,
          metadata: { pdvId: String(pdv._id), saleId: source.id, saleCode: source.saleCode, localReceivableId: localId, desktopPaymentEventIds: [] },
          installments: [{
            number: 1, issueDate, dueDate, value: amount, originalValue: amount, paidValue: 0,
            bankAccount, accountingAccount,
            paymentMethod: mongoose.Types.ObjectId.isValid(paymentMethodId) ? paymentMethodId : undefined,
            status: 'pending',
          }],
        },
      },
      { upsert: true }
    );
  }
}

async function syncDesktopReceivablePayment(source, pdv, eventId) {
  return require('../services/desktopReceivableSettlement').settleDesktopReceivable({
    AccountReceivable,originReference:desktopReceivableReference(pdv._id,source?.receivableId),source,eventId,
    isValidId:value=>mongoose.Types.ObjectId.isValid(value),
  });
}

function desktopExchangeItems(entries = []) {
  return (Array.isArray(entries) ? entries : []).map((item) => ({
    code: clean(item?.code),
    description: clean(item?.name || item?.description),
    productId: toObjectIdOrNull(item?.productId),
    quantity: Number(item?.quantity || 0),
    unitValue: Number(item?.unitPrice || 0),
    totalValue: Number(item?.total || 0),
    discountValue: Number(item?.discount || 0),
    sourceSaleId: clean(item?.sourceSaleId),
    sourceSaleCode: clean(item?.sourceSaleCode),
  })).filter((item) => item.productId && item.quantity > 0);
}

async function createDesktopExchange(source, pdv, host, eventId) {
  const existing = await Exchange.findOne({ pdv: pdv._id, desktopExchangeId: clean(source.id || source.exchangeId) });
  if (existing) return existing;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const last = await Exchange.findOne({}, { number: 1 }).sort({ number: -1 }).lean();
    const number = Number(last?.number || 0) + 1;
    try {
      return await Exchange.create({
        number,
        code: clean(source.exchangeCode || source.code) || String(number),
        date: new Date(source.createdAt || Date.now()),
        type: 'troca',
        company: host.empresa,
        pdv: pdv._id,
        desktopExchangeId: clean(source.id || source.exchangeId),
        desktopCode: clean(source.exchangeCode || source.code),
        desktopEventIds: [eventId],
        seller: { id: clean(source.sellerId), code: clean(source.sellerCode), name: clean(source.sellerName) },
        customer: { id: clean(source.customerId), name: clean(source.customerName), document: clean(source.customerDocument) },
        notes: clean(source.notes),
        returnedItems: desktopExchangeItems(source.returnedItems),
        takenItems: desktopExchangeItems(source.takenItems),
        totals: { returned: Number(source.returnedTotal || 0), taken: Number(source.takenTotal || 0) },
        differenceValue: Number(source.differenceValue || 0),
        sourceSales: source.sourceSaleId || source.sourceSaleCode ? [{ saleId: clean(source.sourceSaleId), saleCode: clean(source.sourceSaleCode) }] : [],
        createdBy: desktopEventActor(source, host),
      });
    } catch (error) {
      if (error?.code !== 11000) throw error;
      const registered = await Exchange.findOne({ pdv: pdv._id, desktopExchangeId: clean(source.id || source.exchangeId) });
      if (registered) return registered;
    }
  }
  throw new Error('Não foi possível gerar o código da troca na nuvem.');
}

async function materializeDesktopExchangeEvent(event, pdv, host) {
  const source = event.payload && typeof event.payload === 'object' ? event.payload : {};
  const exchange = await createDesktopExchange(source, pdv, host, event.eventId);
  if (event.type !== 'exchange.finalized') return;
  await mongoose.connection.transaction(async session => {
    const current = await Exchange.findById(exchange._id).session(session);
    if (!current || current.inventoryProcessed) return;
    const defaultDepositId = toObjectIdOrNull(pdv?.configuracoesEstoque?.depositoPadrao);
    if (!defaultDepositId) throw new Error('Configure o depósito padrão para sincronizar a troca.');
    const movements = new Map();
    const addMovement = (item, direction) => {
      const id = String(item.productId);
      movements.set(id, (movements.get(id) || 0) + direction * item.quantity);
    };
    desktopExchangeItems(source.returnedItems).forEach(item => addMovement(item, 1));
    if (clean(source.inventoryMode).toLowerCase() !== 'return_only') {
      desktopExchangeItems(source.takenItems).forEach(item => addMovement(item, -1));
    }
    for (const [productId, quantity] of movements) {
      if (Math.abs(quantity) < 0.000001) continue;
      await adjustProductStockForDeposit({ productId, depositId: defaultDepositId, quantity:Number(quantity.toFixed(6)), session });
    }
    if (clean(source.outcome) === 'credit') {
      const amount = Math.round(Number(source.refundAmount || 0) * 100) / 100;
      if (!mongoose.Types.ObjectId.isValid(source.customerId) || !(amount > 0)) throw new Error('Cliente ou valor inválido para o crédito da troca.');
      const reserve = source.creditReservationVersion === 1 ? require('../services/desktopCreditHolds').field(host)+'.issued' : null;
      const updated = await User.updateOne({ _id: source.customerId }, [
        { $set: { valorPendente: { $round: [{ $add: [{ $ifNull: ['$valorPendente', 0] }, amount] }, 2] },
          ...(reserve ? {[reserve]:{$add:[{$ifNull:['$'+reserve,0]},{$min:[Math.round(amount*100),
            {$max:[0,{$add:[Math.round(amount*100),{$round:[{$multiply:[{$ifNull:['$valorPendente',0]},100]},0]}]}]}]}]}} : {}) } },
      ], { session });
      if (!updated.matchedCount) throw new Error('Cliente não encontrado para registrar o crédito da troca.');
    }
    current.inventoryProcessed = true;
    current.inventoryProcessedAt = new Date(source.finalizedAt || Date.now());
    current.finalizedAt = current.inventoryProcessedAt;
    current.desktopOutcome = clean(source.outcome);
    current.generatedSaleId = clean(source.generatedSaleId);
    current.generatedSaleCode = clean(source.generatedSaleCode);
    current.desktopEventIds = Array.from(new Set([...(current.desktopEventIds || []).map(clean), event.eventId])).slice(-200);
    current.finalizedBy = desktopEventActor(source, host);
    await current.save({ session });
  });
}

async function materializeDesktopTransferEvent(event, pdv, host) {
  const source = event.payload && typeof event.payload === 'object' ? event.payload : {};
  const desktopTransferId = clean(source.id || source.transferId);
  if (!desktopTransferId) throw new Error('A transferência local não possui identificador.');
  const existing = await Transfer.findOne({ desktopPdv: pdv._id, desktopTransferId });
  if (existing) {
    if (!existing.desktopEventIds.includes(event.eventId)) {
      existing.desktopEventIds = [...existing.desktopEventIds, event.eventId].slice(-200);
      await existing.save();
    }
    return existing;
  }
  const companyId = String(host.empresa);
  const originCompanyId = clean(source.originCompanyId);
  const destinationCompanyId = clean(source.destinationCompanyId);
  if (originCompanyId !== companyId) throw new Error('A origem da transferência deve pertencer à empresa deste PDV.');
  if (!mongoose.Types.ObjectId.isValid(destinationCompanyId)) throw new Error('A empresa de destino da transferência é inválida.');
  const [originDeposit, destinationDeposit, responsible] = await Promise.all([
    Deposit.findOne({ _id: source.originDepositId, empresa: host.empresa }).lean(),
    Deposit.findOne({ _id: source.destinationDepositId, empresa: destinationCompanyId }).lean(),
    User.findOne({ _id: source.responsibleId, $or: [{ empresaPrincipal: host.empresa }, { empresaContratual: host.empresa }, { empresas: host.empresa }] }).lean(),
  ]);
  if (!originDeposit || !destinationDeposit || String(originDeposit._id) === String(destinationDeposit._id)) throw new Error('Depósitos de origem e destino inválidos.');
  if (!responsible) throw new Error('Responsável não autorizado para esta empresa.');
  const sourceItems = Array.isArray(source.items) ? source.items : [];
  if (!sourceItems.length) throw new Error('Inclua ao menos um produto na transferência.');
  const productIds = sourceItems.map((item) => clean(item.productId || item.id)).filter(mongoose.Types.ObjectId.isValid);
  const products = await Product.find({ _id: { $in: productIds } }).select('_id cod codbarras nome unidade custo venda').lean();
  const productMap = new Map(products.map((product) => [String(product._id), product]));
  const items = sourceItems.map((item) => {
    const product = productMap.get(clean(item.productId || item.id));
    const quantity = Number(item.quantity ?? item.quantidade ?? 0);
    if (!product || !(quantity > 0)) throw new Error('Há um produto ou quantidade inválida na transferência.');
    return { product: product._id, sku: product.cod || '', barcode: product.codbarras || '', description: product.nome || '', quantity, unit: item.unit || product.unidade || 'UN', unitCost: Number(product.custo || 0), unitSale: Number(product.venda || 0), totalSale: Number(product.venda || 0) * quantity };
  });
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const last = await Transfer.findOne({}, { number: 1 }).sort({ number: -1 }).lean();
    try {
      return await Transfer.create({
        number: Number(last?.number || 0) + 1,
        requestDate: new Date(source.requestDate || source.createdAt || Date.now()), status: 'solicitada',
        originCompany: host.empresa, originDeposit: originDeposit._id,
        destinationCompany: destinationCompanyId, destinationDeposit: destinationDeposit._id,
        responsible: responsible._id, referenceDocument: clean(source.referenceDocument), observations: clean(source.observations), items,
        desktopTransferId, desktopEventIds: [event.eventId], desktopHost: host._id, desktopPdv: pdv._id,
      });
    } catch (error) {
      if (error?.code !== 11000) throw error;
      const replay = await Transfer.findOne({ desktopPdv: pdv._id, desktopTransferId });
      if (replay) return replay;
    }
  }
  throw new Error('Não foi possível gerar o número da transferência na nuvem.');
}

const DESKTOP_APPOINTMENT_STATUSES = new Set(['agendado', 'em_espera', 'em_atendimento', 'finalizado']);

async function resolveDesktopCustomerId(customerId, host) {
  const requestedId = clean(customerId);
  if (!mongoose.Types.ObjectId.isValid(requestedId)) return requestedId;
  if (await User.exists({ _id: requestedId })) return requestedId;
  const registration = await PdvDesktopEvent.findOne({
    pdv: host.pdv,
    type: 'customer.created',
    status: 'processed',
    $or: [{ 'payload.customerId': requestedId }, { 'payload.id': requestedId }],
  }).sort({ createdAt: -1 }).lean();
  const source = registration?.payload && typeof registration.payload === 'object' ? registration.payload : {};
  const document = clean(source.document).replace(/\D/g, '');
  const phone = normalizeBrazilPhone(source.phone);
  const matches = [
    ...(phone ? [phoneLookupQuery(phone)] : []),
    ...(document.length === 11 ? [{ cpf: document }] : []),
    ...(document.length === 14 ? [{ cnpj: document }] : []),
  ];
  if (!matches.length) return requestedId;
  const canonical = await User.findOne({ $or: matches }).select('_id').lean();
  return canonical?._id ? String(canonical._id) : requestedId;
}

async function desktopAppointmentPayload(source, host) {
  const customerId = await resolveDesktopCustomerId(source.customerId, host);
  const petId = clean(source.petId);
  const scheduledAt = new Date(source.scheduledAt || '');
  if (!mongoose.Types.ObjectId.isValid(customerId) || !mongoose.Types.ObjectId.isValid(petId)) throw new Error('Cliente ou pet inválido no agendamento.');
  if (Number.isNaN(scheduledAt.getTime())) throw new Error('Data e hora inválidas no agendamento.');
  const pet = await Pet.findOne({ _id: petId, owner: customerId }).select('_id').lean();
  if (!pet) throw new Error('O pet não pertence ao cliente selecionado.');
  const status = clean(source.status).toLowerCase() || 'agendado';
  if (!DESKTOP_APPOINTMENT_STATUSES.has(status)) throw new Error('Status de agendamento inválido.');
  const services = Array.isArray(source.services) ? source.services : [];
  if (!services.length) throw new Error('O agendamento precisa ter ao menos um serviço.');
  const itens = services.map((item) => {
    const serviceId = clean(item.serviceId || item.id);
    const professionalId = clean(item.professionalId);
    if (!mongoose.Types.ObjectId.isValid(serviceId)) throw new Error('Serviço inválido no agendamento.');
    if (professionalId && !mongoose.Types.ObjectId.isValid(professionalId)) throw new Error('Profissional inválido no agendamento.');
    const entry = {
      servico: serviceId, valor: Math.max(0, Number(item.unitPrice ?? item.price ?? 0)), status: DESKTOP_APPOINTMENT_STATUSES.has(clean(item.status).toLowerCase()) ? clean(item.status).toLowerCase() : status,
      data: desktopServiceDate(item, scheduledAt), hora: clean(item.time), observacao: clean(item.notes),
    };
    if (professionalId) entry.profissional = professionalId;
    return entry;
  });
  const sourceProducts = Array.isArray(source.clinicalProducts) ? source.clinicalProducts : [];
  const productIds = sourceProducts.map((item) => clean(item.productId || item.id));
  if (productIds.some((id) => !mongoose.Types.ObjectId.isValid(id))) throw new Error('Produto inválido no atendimento clínico.');
  const knownProducts = productIds.length ? await Product.find({ _id: { $in: productIds } }).select('_id nome cod codbarras').lean() : [];
  const productMap = new Map(knownProducts.map((product) => [String(product._id), product]));
  const clinicalProducts = sourceProducts.map((item) => {
    const productId = clean(item.productId || item.id);
    const product = productMap.get(productId);
    const quantity = Number(item.quantity || 0);
    const unitPrice = Math.max(0, Number(item.unitPrice ?? item.price ?? 0));
    const gross = quantity * unitPrice;
    const itemDiscountValue = Math.min(gross, Math.max(0, Number(item.itemDiscountValue ?? item.discountValue ?? 0)));
    if (!product || !(quantity > 0)) throw new Error('Produto ou quantidade inválida no atendimento clínico.');
    return {
      sourceRecordId: clean(item.sourceRecordId), product: product._id, name: clean(item.name) || product.nome || 'Produto',
      code: clean(item.code) || product.cod || '', barcode: clean(item.barcode) || product.codbarras || '', quantity, unitPrice,
      itemDiscountValue, total: Math.max(0, gross - itemDiscountValue), occurrenceKey: clean(item.occurrenceKey || source.sourceOccurrenceKey || source.scheduledAt),
    };
  });
  const primaryProfessional = itens.find((item) => item.profissional)?.profissional || null;
  return {
    store: host.empresa, cliente: customerId, pet: petId, servico: itens[0].servico, itens, clinicalProducts,
    profissional: primaryProfessional, scheduledAt, valor: itens.reduce((sum, item) => sum + Number(item.valor || 0), 0) + clinicalProducts.reduce((sum, item) => sum + Number(item.total || 0), 0),
    status, observacoes: clean(source.notes),
  };
}

async function syncDesktopCustomerAddresses(customerId, source = {}) {
  const candidates = desktopCustomerAddressCandidates(source);
  const unique = new Map();
  candidates.forEach((entry, index) => {
    if (!entry || typeof entry !== 'object') return;
    const id = clean(entry.id || entry._id);
    unique.set(id || `row:${index}`, entry);
  });
  for (const entry of unique.values()) {
    const addressId = clean(entry.id || entry._id);
    const isDefault = Boolean(entry.principal || entry.isPrimary || entry.isDefault);
    if (isDefault) await UserAddress.updateMany({ user: customerId }, { $set: { isDefault: false } });
    const cep = desktopAddressZip(entry);
    if (cep.length !== 8) {
      throw desktopEventError(
        'Informe um CEP válido com 8 dígitos para cadastrar o endereço do cliente.',
        'CUSTOMER_CEP_REQUIRED',
        'requires_action'
      );
    }
    const values = {
      apelido: clean(entry.label || entry.apelido) || (isDefault ? 'Principal' : 'Endereço'),
      cep,
      logradouro: clean(entry.street || entry.logradouro),
      numero: clean(entry.number || entry.numero),
      complemento: clean(entry.complement || entry.complemento),
      bairro: clean(entry.district || entry.bairro),
      cidade: clean(entry.city || entry.cidade || entry.municipio),
      uf: clean(entry.state || entry.uf).toUpperCase(),
      isDefault,
    };
    if (!values.cep && !values.logradouro) continue;
    const query = mongoose.Types.ObjectId.isValid(addressId)
      ? { _id: addressId, user: customerId }
      : isDefault ? { user: customerId, isDefault: true } : null;
    if (query) await UserAddress.findOneAndUpdate(query, { $set: values, $setOnInsert: { user: customerId } }, { upsert: true, new: true, setDefaultsOnInsert: true });
    else await UserAddress.create({ user: customerId, ...values });
  }
}

function validatePaidDesktopAppointmentChanges(appointment, values, occurrenceKey = '') {
  if (!appointment.pago && !appointment.codigoVenda) return;
  const currentItems = occurrenceKey
    ? (appointment.itens || []).filter((item) => desktopAppointmentItemDate(item, appointment.scheduledAt)?.toISOString() === occurrenceKey)
    : (appointment.itens || []);
  const currentProducts = occurrenceKey
    ? (appointment.clinicalProducts || []).filter((item) => clean(item.occurrenceKey) === clean(occurrenceKey))
    : (appointment.clinicalProducts || []);
  const restrictedChange = String(appointment.cliente) !== String(values.cliente)
    || String(appointment.pet) !== String(values.pet)
    || clean(appointment.observacoes) !== clean(values.observacoes)
    || currentItems.length !== values.itens.length
    || currentProducts.length !== values.clinicalProducts.length
    || values.itens.some((item, index) => {
      const original = currentItems[index] || {};
      return String(original.servico || '') !== String(item.servico || '')
        || Number(original.valor || 0) !== Number(item.valor || 0);
    })
    || values.clinicalProducts.some((item, index) => {
      const original = currentProducts[index] || {};
      return String(original.product || '') !== String(item.product || '')
        || Number(original.quantity || 0) !== Number(item.quantity || 0)
        || Number(original.unitPrice || 0) !== Number(item.unitPrice || 0)
        || Number(original.itemDiscountValue || 0) !== Number(item.itemDiscountValue || 0);
    });
  if (restrictedChange) {
    const error = new Error('Agendamento já faturado. Não é permitido alterar cliente, pet ou serviços; produtos também ficam bloqueados.');
    error.code = 'PAID_APPOINTMENT_RESTRICTED';
    throw error;
  }
}

async function materializeDesktopAppointmentEvent(event, host, session = null) {
  const source = event.payload && typeof event.payload === 'object' ? event.payload : {};
  const mutationId = clean(source.clientMutationId || event.eventId);
  const appointmentId = clean(source.sourceAppointmentId || source.appointmentId);
  let appointment = mongoose.Types.ObjectId.isValid(appointmentId) ? await Appointment.findById(appointmentId).session(session) : null;
  if (!appointment && mutationId) appointment = await Appointment.findOne({ clientMutationId: mutationId, store: host.empresa }).session(session);
  if (event.type === 'appointment.created') {
    if (appointment) return appointment;
    const values = await desktopAppointmentPayload(source, host);
    const actorId = clean(source.operator?.id);
    return new Appointment({ ...values, createdBy: mongoose.Types.ObjectId.isValid(actorId) ? actorId : undefined, source: 'manual', clientMutationId: mutationId, version: 1 }).save({ session });
  }
  if (!appointment && event.type === 'appointment.deleted') {
    // Excluir novamente um registro que já não existe produz o mesmo estado
    // desejado. Isso também cobre exclusões feitas na nuvem antes do envio
    // offline chegar, sem transformar a repetição em uma pendência eterna.
    return null;
  }
  if (!appointment) throw new Error('Agendamento não encontrado para sincronização.');
  if (String(appointment.store) !== String(host.empresa)) throw new Error('Agendamento pertence a outra empresa.');
  const expectedVersion = Math.max(1, Number(source.expectedVersion || 1));
  if (Number(appointment.version || 1) !== expectedVersion) {
    const conflict = new Error('O agendamento foi alterado por outro usuário. Atualize a agenda antes de tentar novamente.');
    conflict.code = 'APPOINTMENT_VERSION_CONFLICT';
    throw conflict;
  }
  if (event.type === 'appointment.deleted') {
    if (appointment.pago || appointment.codigoVenda) throw new Error(`Para excluir cancela primeiro a venda (${appointment.codigoVenda || 'código não informado'}).`);
    const occurrenceKey = clean(source.sourceOccurrenceKey);
    if (occurrenceKey) {
      const occurrenceItems = (appointment.itens || []).filter((item) => desktopAppointmentItemDate(item, appointment.scheduledAt)?.toISOString() === occurrenceKey);
      if (!occurrenceItems.length) {
        const conflict = new Error('Esta ocorrência já foi movida. Atualize a agenda antes de tentar novamente.');
        conflict.code = 'APPOINTMENT_VERSION_CONFLICT';
        throw conflict;
      }
      const remaining = (appointment.itens || []).filter((item) => desktopAppointmentItemDate(item, appointment.scheduledAt)?.toISOString() !== occurrenceKey);
      if (remaining.length) {
        const remainingProducts = (appointment.clinicalProducts || []).filter((item) => clean(item.occurrenceKey) !== occurrenceKey);
        appointment.itens = remaining;
        appointment.clinicalProducts = remainingProducts;
        appointment.servico = remaining[0].servico;
        appointment.profissional = remaining.find((item) => item.profissional)?.profissional || null;
        appointment.valor = remaining.reduce((sum, item) => sum + Number(item.valor || 0), 0) + remainingProducts.reduce((sum, item) => sum + Number(item.total || 0), 0);
        appointment.version = expectedVersion + 1;
        await appointment.save({ session });
        return appointment;
      }
    }
    appointment.deletedAt = new Date(); appointment.version = expectedVersion + 1;
    await appointment.save({ session });
    return appointment;
  }
  const values = await desktopAppointmentPayload(source, host);
  const occurrenceKey = clean(source.sourceOccurrenceKey);
  if (occurrenceKey) {
    const occurrenceItems = (appointment.itens || []).filter((item) => desktopAppointmentItemDate(item, appointment.scheduledAt)?.toISOString() === occurrenceKey);
    if (!occurrenceItems.length) {
      const conflict = new Error('Esta ocorrência já foi movida. Atualize a agenda antes de tentar novamente.');
      conflict.code = 'APPOINTMENT_VERSION_CONFLICT';
      throw conflict;
    }
    validatePaidDesktopAppointmentChanges(appointment, values, occurrenceKey);
    const remaining = (appointment.itens || []).filter((item) => desktopAppointmentItemDate(item, appointment.scheduledAt)?.toISOString() !== occurrenceKey);
    const remainingProducts = (appointment.clinicalProducts || []).filter((item) => clean(item.occurrenceKey) !== occurrenceKey);
    appointment.itens = [...remaining, ...values.itens];
    appointment.clinicalProducts = [...remainingProducts, ...values.clinicalProducts];
    appointment.servico = appointment.itens[0]?.servico || values.servico;
    appointment.profissional = appointment.itens.find((item) => item.profissional)?.profissional || null;
    appointment.valor = appointment.itens.reduce((sum, item) => sum + Number(item.valor || 0), 0) + appointment.clinicalProducts.reduce((sum, item) => sum + Number(item.total || 0), 0);
    if (!remaining.length) {
      appointment.scheduledAt = values.scheduledAt;
      appointment.status = values.status;
      appointment.observacoes = values.observacoes;
    }
    appointment.version = expectedVersion + 1;
    await appointment.save({ session });
    return appointment;
  }
  validatePaidDesktopAppointmentChanges(appointment, values);
  Object.assign(appointment, values, { version: expectedVersion + 1 });
  await appointment.save({ session });
  return appointment;
}

function desktopSaleParties(source) {
  const operatorId = clean(source.operator?.id || source.operator?._id || source.operatorId);
  const operatorName = clean(source.operator?.name || source.operatorName);
  const selectedId = clean(source.sellerId);
  const sellerSource = source.sellerSource === 'operator' || !selectedId ? 'operator' : 'selected';
  const id = selectedId || operatorId;
  return {
    seller: id ? { id, codigo: clean(source.sellerCode), nome: clean(source.sellerName) || (!selectedId ? operatorName : '') } : null,
    sellerSource,
    ...(operatorId || operatorName ? { operator: { id: operatorId, name: operatorName } } : {}),
  };
}

async function materializeDesktopEvent(event, pdv, host) {
  const supportedTypes = [
    'cash.opened',
    'cash.entry',
    'cash.exit',
    'cash.shipment',
    'cash.closed',
    'sale.completed',
    'sale.cancelled',
    'receivable.received',
    'budget.saved',
    'budget.finalized',
    'delivery.registered',
    'delivery.status.updated',
    'delivery.courier.updated',
    'delivery.finalized',
    'exchange.registered',
    'exchange.finalized',
    'transfer.requested',
    'customer.created',
    'customer.updated',
    'pet.created',
    'pet.updated',
    'appointment.status.updated',
    'appointment.created',
    'appointment.updated',
    'appointment.deleted',
  ];
  if (!supportedTypes.includes(event.type)) return false;
  if (['appointment.created', 'appointment.updated', 'appointment.deleted'].includes(event.type)) {
    await materializeDesktopAppointmentEvent(event, host);
    return true;
  }
  if (event.type === 'customer.created') {
    const source = event.payload && typeof event.payload === 'object' ? event.payload : {};
    // Valida antes de criar o User. Assim uma tentativa incompleta não deixa
    // um cliente parcial na nuvem sem o endereço obrigatório.
    requireDesktopCustomerCep(source);
    const customerId = clean(source.customerId || source.id);
    if (!mongoose.Types.ObjectId.isValid(customerId)) throw new Error('Identificador local do cliente inválido.');
    let customer = await User.findById(customerId);
    if (!customer) {
      const document = clean(source.document).replace(/\D/g, '');
      const phone = normalizeBrazilPhone(source.phone);
      if (!clean(source.name) || !phone) throw new Error('Nome e telefone são obrigatórios para cadastrar o cliente.');
      const duplicate = await User.findOne({ $or: [
        phoneLookupQuery(phone),
        ...(document.length === 11 ? [{ cpf: document }] : []),
        ...(document.length === 14 ? [{ cnpj: document }] : []),
      ] });
      if (duplicate) {
        customer = duplicate;
        await User.updateOne({ _id: duplicate._id }, { $addToSet: { empresas: host.empresa } });
      } else {
        const last = await User.findOne({ codigoCliente: { $type: 'number' } }).sort({ codigoCliente: -1 }).select('codigoCliente').lean();
        const password = await bcrypt.hash(crypto.randomBytes(18).toString('base64url'), 10);
        customer = await User.create({
          _id: customerId,
          tipoConta: document.length === 14 ? 'pessoa_juridica' : 'pessoa_fisica',
          email: clean(source.email) || `cadastro.desktop+${customerId}@eobicho.local`,
          senha: password,
          celular: phone,
          celularNormalizado: phone,
          telefone: clean(source.secondaryPhone),
          codigoCliente: Number(last?.codigoCliente || 0) + 1,
          nomeCompleto: document.length === 14 ? undefined : clean(source.name),
          razaoSocial: document.length === 14 ? clean(source.name) : undefined,
          cpf: document.length === 11 ? document : undefined,
          cnpj: document.length === 14 ? document : undefined,
          genero: clean(source.gender),
          dataNascimento: source.birthDate || undefined,
          role: 'cliente',
          webAccountStatus: 'store_only',
          registrationSource: 'pdv',
          empresaPrincipal: host.empresa,
          empresas: [host.empresa],
        });
      }
    }
    await syncDesktopCustomerAddresses(customer._id, source);
    return true;
  }
  if (event.type === 'pet.created') {
    const source = event.payload && typeof event.payload === 'object' ? event.payload : {};
    const petId = clean(source.petId || source.id);
    const customerId = await resolveDesktopCustomerId(source.customerId || source.ownerId, host);
    if (!mongoose.Types.ObjectId.isValid(petId)) throw new Error('Identificador local do pet inválido.');
    if (!mongoose.Types.ObjectId.isValid(customerId)) throw new Error('Identificador local do responsável inválido.');
    if (await Pet.exists({ _id: petId })) return true;
    if (!await User.exists({ _id: customerId })) throw new Error('Responsável do pet ainda não foi sincronizado.');
    const lastPet = await Pet.findOne({ codigoPet: { $type: 'number' } }).sort({ codigoPet: -1 }).select('codigoPet').lean();
    await Pet.create({
      _id: petId,
      owner: customerId,
      codigoPet: Number(lastPet?.codigoPet || 0) + 1,
      codAntigoPet: clean(source.oldCode || source.codAntigoPet),
      nome: clean(source.name || source.nome),
      tipo: clean(source.type || source.tipo).toLowerCase(),
      raca: clean(source.breed || source.raca),
      porte: clean(source.size || source.porte).toLowerCase(),
      sexo: clean(source.sex || source.sexo).toUpperCase(),
      dataNascimento: source.birthDate || source.dataNascimento || undefined,
      microchip: clean(source.microchip),
      ...desktopPetAppearance(source),
      rga: clean(source.rga),
      peso: clean(source.weight || source.peso),
      obito: Boolean(source.deceased ?? source.obito),
      castrado: Boolean(source.neutered ?? source.castrado),
    });
    return true;
  }
  if (event.type === 'exchange.registered' || event.type === 'exchange.finalized') {
    await materializeDesktopExchangeEvent(event, pdv, host);
    return true;
  }
  if (event.type === 'transfer.requested') {
    await materializeDesktopTransferEvent(event, pdv, host);
    return true;
  }
  const source = event.payload && typeof event.payload === 'object' ? event.payload : {};
  if (event.type === 'appointment.status.updated') {
    const rawReferences = [
      ...(Array.isArray(source.appointmentIds) ? source.appointmentIds : []),
      source.appointmentId,
      source.sourceAppointmentId,
      source.id,
    ].filter(Boolean);
    const references = await resolveDesktopAppointmentReferences(rawReferences, host);
    if (!references.length || clean(source.status).toLowerCase() !== 'finalizado') {
      throw desktopEventError(
        'Atualização de atendimento inválida. Revise o atendimento no aplicativo.',
        'APPOINTMENT_STATUS_REQUIRES_ACTION',
        'requires_action'
      );
    }
    for (const reference of references) {
      const appointment = await Appointment.findOne({ _id: reference.appointmentId, store: host.empresa });
      if (!appointment) continue;
      if (!reference.occurrenceKey) {
        appointment.status = 'finalizado';
        (appointment.itens || []).forEach((item) => { item.status = 'finalizado'; });
      } else {
        const occurrenceItems = (appointment.itens || []).filter((item) => desktopAppointmentItemDate(item, appointment.scheduledAt)?.toISOString() === reference.occurrenceKey);
        if (!occurrenceItems.length) continue;
        occurrenceItems.forEach((item) => { item.status = 'finalizado'; });
        appointment.status = deriveAppointmentStatus(appointment);
      }
      await appointment.save();
    }
    return true;
  }
  if (event.type === 'pet.updated') {
    const source = event.payload && typeof event.payload === 'object' ? event.payload : {};
    const petId = clean(source.petId || source.id);
    const customerId = await resolveDesktopCustomerId(source.customerId || source.ownerId, host);
    if (!mongoose.Types.ObjectId.isValid(petId) || !mongoose.Types.ObjectId.isValid(customerId)) throw new Error('Cliente ou pet inválido para atualização.');
    const pet = await Pet.findOne({ _id: petId, owner: customerId });
    if (!pet) throw new Error('Pet não encontrado para este cliente.');
    pet.nome = clean(source.name || source.nome);
    pet.tipo = clean(source.type || source.tipo).toLowerCase();
    pet.raca = clean(source.breed || source.raca);
    pet.porte = clean(source.size || source.porte).toLowerCase();
    pet.sexo = clean(source.sex || source.sexo).toUpperCase();
    if (Object.prototype.hasOwnProperty.call(source, 'birthDate') || Object.prototype.hasOwnProperty.call(source, 'dataNascimento')) {
      pet.dataNascimento = source.birthDate || source.dataNascimento || undefined;
    }
    pet.microchip = clean(source.microchip);
    pet.set(desktopPetAppearance(source));
    pet.rga = clean(source.rga);
    pet.peso = clean(source.weight || source.peso);
    pet.codAntigoPet = clean(source.oldCode || source.codAntigoPet);
    pet.obito = Boolean(source.deceased ?? source.obito);
    pet.castrado = Boolean(source.neutered ?? source.castrado);
    if (!pet.nome || !pet.tipo || !pet.raca || !['M', 'F'].includes(pet.sexo)) throw new Error('Complete os dados obrigatórios do pet.');
    await pet.save();
    return true;
  }
  if (event.type === 'customer.updated') {
    const source = event.payload && typeof event.payload === 'object' ? event.payload : {};
    const requestedCustomerId = clean(source.customerId || source.id);
    const customerId = await resolveDesktopCustomerId(requestedCustomerId, host);
    if (!mongoose.Types.ObjectId.isValid(customerId)) throw new Error('Identificador do cliente inválido.');
    const customer = await User.findById(customerId);
    if (!customer) throw new Error('Cliente não encontrado para atualização.');
    const name = clean(source.name);
    const document = clean(source.document).replace(/\D/g, '');
    const phone = normalizeBrazilPhone(source.phone);
    const secondaryPhone = clean(source.secondaryPhone).replace(/\D/g, '');
    if (!name || !phone) throw new Error('Nome e telefone são obrigatórios para alterar o cliente.');
    const corporate = clean(customer.tipoConta || source.accountType).toLowerCase() === 'pessoa_juridica' || document.length === 14;
    if (corporate) customer.razaoSocial = name;
    else customer.nomeCompleto = name;
    const phoneOwner = await User.findOne({ _id: { $ne: customer._id }, ...phoneLookupQuery(phone) }).select('_id').lean();
    if (phoneOwner) throw new Error('Já existe um cliente com este celular.');
    if (customer.celularVerificadoEm && effectiveWebAccountStatus(customer) === 'active' && normalizeBrazilPhone(customer.celular) !== phone) {
      customer.celularPendente = phone;
    } else {
      customer.celular = phone;
      customer.celularNormalizado = phone;
    }
    customer.celularSecundario = secondaryPhone;
    if (document.length === 11) {
      customer.cpf = document;
      customer.cnpj = undefined;
    } else if (document.length === 14) {
      customer.cnpj = document;
      customer.cpf = undefined;
    }
    if (clean(source.email)) customer.email = clean(source.email).toLowerCase();
    if (Object.prototype.hasOwnProperty.call(source, 'gender')) customer.genero = clean(source.gender).toUpperCase();
    if (Object.prototype.hasOwnProperty.call(source, 'birthDate')) customer.dataNascimento = source.birthDate || undefined;
    if (Object.prototype.hasOwnProperty.call(source, 'notes')) customer.observacao = clean(source.notes);
    customer.empresas = Array.from(new Set([...(customer.empresas || []).map(String), String(host.empresa)])).map((id) => new mongoose.Types.ObjectId(id));
    await customer.save();
    await syncDesktopCustomerAddresses(customer._id, source);
    await syncActiveDeliveryCustomer({ customerId: customer._id, source, host, mirror: pdvDomain.syncPdvStateNormalizedMirror });
    return true;
  }
  let action;
  let payload;
  const hydratePayments = async (entries = []) => {
    const methodIds = entries.map((entry) => entry?.paymentMethodId).filter(mongoose.Types.ObjectId.isValid);
    const methods = methodIds.length
      ? await PaymentMethod.find({ _id: { $in: methodIds }, company: host.empresa }).lean()
      : [];
    const methodMap = new Map(methods.map((method) => [String(method._id), method]));
    return entries.map((entry) => {
      const method = methodMap.get(String(entry?.paymentMethodId));
      const payment = paymentMetadata.merge(entry, method);
      return {
        ...payment,
        id: String(entry?.paymentMethodId || ''),
        label: payment.label || payment.name || 'Pagamento',
        type: payment.type || 'avista',
        valor: Number(entry?.amount ?? entry?.valor ?? 0),
        amount: Number(entry?.amount ?? entry?.valor ?? 0),
        parcelas: Number(entry?.installments || entry?.parcelas || 1),
      };
    });
  };
  const hydrateSaleItems = async (entries = []) => {
    entries = entries.map((item) => ({
      ...(item?.payload && typeof item.payload === 'object' && !Array.isArray(item.payload) ? item.payload : {}),
      ...item,
    }));
    const isServiceEntry = (entry) => ['service', 'servico', 'serviço'].includes(clean(entry?.itemType || entry?.type).toLowerCase()) || Boolean(entry?.serviceId || entry?.servicoId);
    const merchandise = entries.filter((entry) => !isServiceEntry(entry));
    const productIds = merchandise.map((entry) => entry?.productId || entry?.id).filter(mongoose.Types.ObjectId.isValid);
    const codes = merchandise.map((entry) => clean(entry?.code || entry?.cod)).filter(Boolean);
    const barcodes = merchandise.map((entry) => clean(entry?.barcode || entry?.codbarras)).filter(Boolean);
    const names = merchandise.map((entry) => clean(entry?.name || entry?.nome)).filter(Boolean);
    const conditions = [];
    if (productIds.length) conditions.push({ _id: { $in: productIds } });
    if (codes.length) conditions.push({ cod: { $in: codes } });
    if (barcodes.length) conditions.push({ codbarras: { $in: barcodes } });
    if (names.length) conditions.push({ nome: { $in: names } });
    const products = conditions.length
      ? await Product.find({ $or: conditions }).select('_id cod codbarras nome custo').lean()
      : [];
    const byId = new Map(products.map((product) => [String(product._id), product]));
    const byCode = new Map(products.filter((product) => product.cod).map((product) => [clean(product.cod), product]));
    const byBarcode = new Map(products.filter((product) => product.codbarras).map((product) => [clean(product.codbarras), product]));
    const byName = new Map(products.filter((product) => product.nome).map((product) => [clean(product.nome), product]));
    return entries.map((item) => {
      const product = isServiceEntry(item) ? null : (byId.get(String(item?.productId || item?.id || ''))
        || byCode.get(clean(item?.code || item?.cod))
        || byBarcode.get(clean(item?.barcode || item?.codbarras))
        || byName.get(clean(item?.name || item?.nome)));
      const productId = product?._id || item.productId || item.id;
      return {
        ...item,
        id: productId,
        productId,
        nome: item.name || item.nome || product?.nome || '',
        quantidade: Number(item.quantity ?? item.quantidade ?? 0),
        preco: Number(item.unitPrice ?? item.preco ?? 0),
        ...(Number(product?.custo) > 0 ? { custo: Number(product.custo), unitCost: Number(product.custo) } : {}),
      };
    });
  };
  if (event.type === 'cash.opened') {
    const currentState = await PdvState.findOne({ pdv: pdv._id }).select('caixaAberto').lean();
    if (currentState?.caixaAberto) {
      // O caixa já está no estado pedido. Repetir o evento offline não deve
      // tentar abrir uma segunda sessão nem permanecer em retry.
      return true;
    }
    action = 'pdv.caixa.open';
    const sourceOpeningPayments = Array.isArray(source.openingPayments) && source.openingPayments.length
      ? source.openingPayments
      : [{ paymentMethodId: source.paymentMethodId || 'dinheiro', amount: Number(source.openingAmount || 0), label: 'Dinheiro' }];
    const openingPayments = await hydratePayments(sourceOpeningPayments);
    payload = {
      payments: openingPayments,
      openedAt: source.openedAt || event.occurredAt,
      createdAt: source.openedAt || event.occurredAt,
    };
  } else if (['cash.entry', 'cash.exit', 'cash.shipment'].includes(event.type)) {
    const actionByType = {
      'cash.entry': 'pdv.caixa.entry',
      'cash.exit': 'pdv.caixa.exit',
      'cash.shipment': 'pdv.caixa.shipment',
    };
    action = actionByType[event.type];
    const payments = await hydratePayments([{
      paymentMethodId: source.paymentMethodId,
      amount: source.amount,
      label: source.paymentLabel,
    }]);
    payload = {
      amount: Number(source.amount || 0),
      paymentId: String(source.paymentMethodId || ''),
      payments,
      reason: source.reason || '',
      timestamp: source.createdAt || event.occurredAt,
    };
  } else if (event.type === 'cash.closed') {
    const currentState = await PdvState.findOne({ pdv: pdv._id }).select('caixaAberto caixaInfo').lean();
    if (currentState && !currentState.caixaAberto) {
      // O caixa pode ter sido fechado no PDV Web enquanto o desktop ainda
      // conservava o estado offline anterior. O objetivo do evento já foi
      // alcançado na nuvem; tratá-lo como sucesso evita uma pendência eterna.
      return true;
    }
    action = 'pdv.caixa.close';
    payload = {
      payments: await hydratePayments(source.countedPayments || []),
      reason: source.reason || '',
      timestamp: source.closedAt || event.occurredAt,
    };
  } else if (event.type === 'budget.saved') {
    action = 'pdv.budget.save';
    payload = {
      id: source.id || source.budgetId,
      code: source.budgetCode || source.code,
      createdAt: source.createdAt || event.occurredAt,
      updatedAt: source.updatedAt || event.occurredAt,
      validUntil: source.validUntil || null,
      validityDays: Number(source.validityDays || 15),
      status: source.status === 'finalized' ? 'finalizado' : 'aberto',
      customer: source.customerId ? {
        id: source.customerId,
        nome: source.customerName || '',
        documento: source.customerDocument || '',
      } : null,
      customerName: source.customerName || 'Consumidor final',
      pet: source.petId ? { id: source.petId, nome: source.petName || '' } : null,
      seller: source.sellerId ? {
        id: source.sellerId,
        codigo: source.sellerCode || '',
        nome: source.sellerName || '',
      } : null,
      items: await hydrateSaleItems(source.items || []),
      total: Number(source.netTotal ?? source.total ?? 0),
      discount: Number(source.discountTotal || 0),
      addition: Number(source.additionTotal || 0),
    };
  } else if (event.type === 'budget.finalized') {
    action = 'pdv.budget.finalize';
    payload = {
      budgetId: source.budgetId || source.id,
      saleId: source.saleId || source.finalizedSaleId || '',
      finalizedAt: source.finalizedAt || event.occurredAt,
    };
  } else if (event.type === 'sale.cancelled') {
    action = 'pdv.sale.cancel';
    payload = {
      saleId: source.saleId || source.id || '',
      saleCode: source.saleCode || '',
      reason: source.reason || source.cancellationReason || '',
      cancellationAt: source.cancellationAt || event.occurredAt,
    };
  } else if (event.type === 'receivable.received') {
    // Validate/materialize the financial ledger before adding the cash receipt.
    // Its durable event ID makes retry after a cash-write failure safe.
    await syncDesktopReceivablePayment(source, pdv, event.eventId);
    action = 'pdv.caixa.client_receipt';
    const payments = await hydratePayments([{
      paymentMethodId: source.paymentMethodId,
      amount: source.amount,
      label: source.paymentLabel,
    }]);
    payload = {
      payments,
      total: Number(source.amount || 0),
      customerName: source.customerName || '',
      reason: source.notes || `Recebimento da venda ${source.saleCode || ''}`,
      timestamp: source.paidAt || event.occurredAt,
    };
  } else if (event.type === 'delivery.status.updated') {
    const orderId = clean(source.orderId || source.deliveryOrderId || source.id);
    const state = await PdvState.findOne({ pdv: pdv._id }).select('deliveryOrders').lean();
    const currentOrder = (Array.isArray(state?.deliveryOrders) ? state.deliveryOrders : [])
      .find((entry) => clean(entry?.id || entry?._id || entry?.orderId || entry?.deliveryOrderId) === orderId);
    const currentStatus = clean(currentOrder?.status).toLowerCase();
    const requestedStatus = clean(source.status).toLowerCase();
    if (currentOrder && (currentStatus === requestedStatus || currentStatus === 'finalizado')) {
      // Um evento atrasado não pode reabrir nem regredir uma entrega já
      // finalizada; o objetivo operacional já foi alcançado na nuvem.
      return true;
    }
    action = 'pdv.delivery.update_status';
    payload = {
      orderId: source.orderId || source.deliveryOrderId || source.id,
      status: source.status,
      updatedAt: source.updatedAt || event.occurredAt,
    };
  } else if (event.type === 'delivery.courier.updated') {
    action = 'pdv.delivery.update_courier';
    payload = {
      orderId: source.orderId || source.deliveryOrderId || source.id,
      courier: source.courier || { id: source.courierId || '', label: source.courierName || '' },
      updatedAt: source.updatedAt || event.occurredAt,
    };
  } else if (event.type === 'delivery.registered') {
    action = 'pdv.delivery.register';
    payload = {
      nfseCustomerIdentification: source.nfseCustomerIdentification === 'not_informed' ? 'not_informed' : 'identified',
      nfseEnvironment: ['homologacao', 'producao'].includes(source.nfseEnvironment) ? source.nfseEnvironment : '',
      orderId: source.orderId || source.deliveryOrderId || source.id,
      saleId: source.saleRecordId || source.saleId || '',
      saleRecordId: source.saleRecordId || source.saleId || '',
      saleCode: source.saleCode,
      createdAt: source.createdAt || event.occurredAt,
      customer: source.customer || (source.customerId ? { id: source.customerId, nome: source.customerName || '', documento: source.customerDocument || '' } : null),
      customerName: source.customerName || '',
      customerDocument: source.customerDocument || '',
      items: await hydrateSaleItems(source.items || []),
      payments: await hydratePayments(source.payments || []),
      totalBruto: Number(source.grossTotal ?? source.totalBruto ?? 0),
      totalLiquido: Number(source.netTotal ?? source.totalLiquido ?? 0),
      discountValue: Number(source.discountTotal || 0),
      additionValue: Number(source.additionTotal || 0),
      address: source.address || null,
      courier: source.courier || { id: source.courierId || '', label: source.courierName || '' },
      ...desktopSaleParties(source),
      status: 'registrado',
    };
  } else if (event.type === 'delivery.finalized') {
    action = 'pdv.delivery.finalize';
    const payments = await hydratePayments(source.payments || []);
    payload = {
      ...(Object.prototype.hasOwnProperty.call(source, 'nfseCustomerIdentification') ? { nfseCustomerIdentification: source.nfseCustomerIdentification === 'not_informed' ? 'not_informed' : 'identified' } : {}),
      ...(['homologacao', 'producao'].includes(source.nfseEnvironment) ? { nfseEnvironment: source.nfseEnvironment } : {}),
      orderId: source.orderId || source.deliveryOrderId,
      saleId: source.id,
      saleRecordId: source.saleRecordId || '',
      saleCode: source.saleCode,
      createdAt: source.createdAt || event.occurredAt,
      customer: source.customer || (source.customerId ? { id: source.customerId, nome: source.customerName || '', documento: source.customerDocument || '' } : null),
      customerName: source.customerName || '',
      customerDocument: source.customerDocument || '',
      items: await hydrateSaleItems(source.items || []),
      payments,
      totalBruto: Number(source.grossTotal ?? source.totalBruto ?? 0),
      totalLiquido: Number(source.netTotal ?? source.totalLiquido ?? 0),
      discountValue: Number(source.discountTotal || 0) + Number(source.itemDiscountTotal || 0),
      additionValue: Number(source.additionTotal || 0) + Number(source.itemAdditionTotal || 0),
      receivables: source.receivables || [],
      address: source.address || null,
      courier: source.courier || { id: source.courierId || '', label: source.courierName || '' },
      ...desktopSaleParties(source),
      status: 'finalizado',
    };
  } else {
    action = 'pdv.sale.finalize';
    const payments = await hydratePayments(source.payments || []);
    payload = {
      nfseCustomerIdentification: source.nfseCustomerIdentification === 'not_informed' ? 'not_informed' : 'identified',
      nfseEnvironment: ['homologacao', 'producao'].includes(source.nfseEnvironment) ? source.nfseEnvironment : '',
      saleId: source.id,
      saleCode: source.saleCode,
      createdAt: source.createdAt || event.occurredAt,
      customerId: source.customerId || '',
      customerName: source.customerName || '',
      customerDocument: source.customerDocument || '',
      petId: source.petId || '',
      petName: source.petName || '',
      appointmentId: clean(source.appointmentId || ''),
      appointmentIds: Array.from(new Set((Array.isArray(source.appointmentIds) ? source.appointmentIds : [source.appointmentId]).map(clean).filter(Boolean))),
      ...desktopSaleParties(source),
      items: await hydrateSaleItems(source.items || []),
      payments,
      totalBruto: Number(source.grossTotal ?? source.totalBruto ?? 0),
      totalLiquido: Number(source.netTotal ?? source.totalLiquido ?? 0),
      discountValue: Number(source.discountTotal || 0) + Number(source.itemDiscountTotal || 0),
      additionValue: Number(source.additionTotal || 0) + Number(source.itemAdditionTotal || 0),
      promotionDiscountTotal: Number(source.promotionDiscountTotal || 0),
      itemDiscountTotal: Number(source.itemDiscountTotal || 0),
      itemAdditionTotal: Number(source.itemAdditionTotal || 0),
      receivables: (Array.isArray(source.receivables) ? source.receivables : []).map((entry) => ({
        id: entry.id,
        saleId: source.id,
        saleCode: source.saleCode,
        parcelNumber: Number(entry.installmentNumber || 1),
        installmentNumber: Number(entry.installmentNumber || 1),
        value: Number(entry.originalAmount || 0),
        originalValue: Number(entry.originalAmount || 0),
        dueDate: entry.dueDate,
        paymentMethodId: entry.paymentMethodId || '',
        crediarioMethodId: entry.paymentMethodId || '',
        clienteId: entry.customerId || source.customerId || '',
        clienteNome: entry.customerName || source.customerName || '',
        status: 'open',
        origin: 'desktop-sale',
        locked: true,
      })),
    };
  }
  if (['sale.completed', 'delivery.finalized'].includes(event.type)) {
    if (source.reservedCredit === true) payload.reservedCredit = true;
    payload.receiptSnapshot = {
      nfseCustomerIdentification: payload.nfseCustomerIdentification,
      nfseEnvironment: payload.nfseEnvironment || '',
      meta: { saleCode: payload.saleCode },
      items: payload.items,
      cliente: { id: source.customerId || '', nome: source.customerName || '', documento: source.customerDocument || '' },
      totais: { totalBruto: payload.totalBruto, totalLiquido: payload.totalLiquido, desconto: payload.discountValue, acrescimo: payload.additionValue, trocoValor: Number(source.change || 0) },
      pagamentos: { items: payload.payments },
    };
  }
  await pdvDomain.enqueuePdvStateWrite(String(pdv._id), () => pdvDomain.runPdvCommand({
    action,
    payload,
    pdvId: String(pdv._id),
    pdvDoc: pdv,
    idempotencyKey: event.eventId,
    correlationId: event.eventId,
    user: desktopEventActor(source, host),
    desktopHost: host,
  }), { action, requestId: event.eventId, idempotencyKey: event.eventId });
  if (['sale.completed', 'delivery.finalized'].includes(event.type)) {
    await syncDesktopSaleReceivables(source, pdv, host);
    const appointmentReferences = await resolveDesktopAppointmentReferences(Array.from(new Set(
      (Array.isArray(source.appointmentIds) ? source.appointmentIds : [source.appointmentId])
        .map(clean).filter(Boolean)
    )), host);
    for (const reference of appointmentReferences) {
      const appointment = await Appointment.findOne({ _id: reference.appointmentId, store: host.empresa });
      if (!appointment) continue;
      appointment.pago = true;
      appointment.codigoVenda = source.saleCode || '';
      if (source.finalizeAppointments !== false) {
        if (reference.occurrenceKey) {
          for (const item of appointment.itens || []) {
            if (desktopAppointmentItemDate(item, appointment.scheduledAt)?.toISOString() === reference.occurrenceKey) item.status = 'finalizado';
          }
          appointment.status = deriveAppointmentStatus(appointment);
          appointment.markModified('itens');
        } else {
          appointment.status = 'finalizado';
          for (const item of appointment.itens || []) item.status = 'finalizado';
          appointment.markModified('itens');
        }
      }
      await appointment.save();
    }
  }
  if (event.type === 'sale.cancelled') {
    const appointmentReferences = await resolveDesktopAppointmentReferences(Array.from(new Set(
      (Array.isArray(source.appointmentIds) ? source.appointmentIds : [source.appointmentId])
        .map(clean).filter(Boolean)
    )), host);
    const originalStatuses = source.appointmentOriginalStatuses && typeof source.appointmentOriginalStatuses === 'object'
      ? source.appointmentOriginalStatuses : {};
    for (const reference of appointmentReferences) {
      const appointment = await Appointment.findOne({
        _id: reference.appointmentId,
        store: host.empresa,
        codigoVenda: source.saleCode || '',
      });
      if (!appointment) continue;
      const status = clean(originalStatuses[reference.originalReference] || originalStatuses[reference.reference] || originalStatuses[reference.appointmentId] || 'em_atendimento').toLowerCase();
      appointment.pago = false;
      appointment.codigoVenda = '';
      if (reference.occurrenceKey) {
        for (const item of appointment.itens || []) {
          if (desktopAppointmentItemDate(item, appointment.scheduledAt)?.toISOString() === reference.occurrenceKey) item.status = status;
        }
        appointment.status = deriveAppointmentStatus(appointment);
      } else {
        appointment.status = status;
        for (const item of appointment.itens || []) item.status = status;
      }
      appointment.markModified('itens');
      await appointment.save();
    }
  }
  if (event.type === 'receivable.received' && source.saleId && source.receivableId) {
    await pdvDomain.enqueuePdvStateWrite(String(pdv._id), async () => {
    const state = await PdvState.findOne({ pdv: pdv._id }).select('completedSales').lean();
    const legacySale = (state?.completedSales || []).find((entry) => clean(entry?.id || entry?._id) === clean(source.saleId));
    const normalized = legacySale ? null : await PdvStateSale.findOne({pdv:pdv._id,saleId:clean(source.saleId)}).lean();
    const sale=legacySale||normalized?.payload;
    if (sale) {
      const receivables = (Array.isArray(sale.receivables) ? sale.receivables : []).map((entry) => {
        if (clean(entry?.id) !== clean(source.receivableId)) return entry;
        const original = Number(entry.originalValue ?? entry.value ?? 0);
        const remaining = Math.min(Math.max(0, Number(entry.value ?? original)), Math.max(0, Number(source.remainingAmount || 0)));
        return {
          ...entry,
          originalValue: original,
          value: remaining,
          paidValue: Math.max(0, original - remaining),
          status: remaining === 0 ? 'finalized' : 'partial',
          paidDate: source.paidAt || event.occurredAt,
        };
      });
      if(!legacySale&&normalized){
        const payload={...sale,receivables,updatedAt:new Date()};
        await PdvStateSale.updateOne({_id:normalized._id},{$set:{payload,payloadHash:hash(JSON.stringify(payload)),sourceUpdatedAt:new Date()}});
        return;
      }
      await pdvDomain.runPdvCommand({
        action: 'pdv.sale.sync_receivables',
        payload: { saleId: source.saleId, receivables },
        pdvId: String(pdv._id), pdvDoc: pdv,
        idempotencyKey: `${event.eventId}:receivable`, correlationId: event.eventId,
        user: desktopEventActor(source, host),
      });
    }
    }, { action: 'pdv.sale.sync_receivables', requestId: event.eventId, idempotencyKey: `${event.eventId}:receivable` });
  }
  if (['sale.completed', 'sale.cancelled', 'receivable.received', 'budget.saved', 'budget.finalized', 'delivery.registered', 'delivery.status.updated', 'delivery.courier.updated', 'delivery.finalized'].includes(event.type)) {
    const updatedState = await PdvState.findOne({ pdv: pdv._id });
    if (updatedState) {
      await pdvDomain.syncPdvStateNormalizedMirror({ pdvDoc: pdv, updatedState });
    }
  }
  return true;
}

async function authenticateHost(req, res, next) {
  try {
    const token = clean(req.get('x-desktop-token') || req.get('authorization')).replace(/^Bearer\s+/i, '');
    if (!token) return res.status(401).json({ message: 'Token do servidor local não informado.' });
    const host = await PdvDesktopHost.findOne({ tokenHash: hash(token), status: 'active' });
    if (!host) return res.status(401).json({ message: 'Servidor local não autorizado.' });
    req.desktopHost = host;
    return next();
  } catch (error) {
    return next(error);
  }
}

function getWebRoomCount(req, pdvId) {
  const io = req.app?.get?.('socketio');
  return Number(io?.sockets?.adapter?.rooms?.get(`pdv:${pdvId}`)?.size || 0);
}

async function buildChecklist(req, pdv) {
  const fiscalIssuerId = pdv.empresaEmitenteFiscal || pdv.empresa;
  const [state, activeHost, paymentCount, pendingEvents, conflictingSeries] = await Promise.all([
    PdvState.findOne({ pdv: pdv._id }).lean(),
    PdvDesktopHost.findOne({ pdv: pdv._id, status: 'active' }).lean(),
    PaymentMethod.countDocuments({ company: pdv.empresa }),
    PdvDesktopEvent.countDocuments({ pdv: pdv._id, status: { $in: ['accepted', 'failed'] } }),
    pdv.serieNfce
      ? Pdv.countDocuments({
          _id: { $ne: pdv._id },
          ativo: true,
          serieNfce: pdv.serieNfce,
          ambientesHabilitados: { $in: pdv.ambientesHabilitados || [] },
          $or: [
            { empresaEmitenteFiscal: fiscalIssuerId },
            { empresaEmitenteFiscal: null, empresa: fiscalIssuerId },
          ],
        })
      : Promise.resolve(0),
  ]);
  const fiscalMode = pdv.configuracoesFiscal?.tipoEmissaoPadrao === 'fiscal';
  const checks = [
    { key: 'cash_closed', ok: !state?.caixaAberto, message: 'O caixa precisa estar fechado.' },
    { key: 'no_web_session', ok: getWebRoomCount(req, String(pdv._id)) === 0, message: 'Existe uma sessão Web conectada ao PDV.' },
    { key: 'no_pending_events', ok: pendingEvents === 0, message: 'Existem alterações pendentes.' },
    { key: 'sequences_ready', ok: Number(state?.saleCodeSequence || 1) > 0 && Number(state?.budgetSequence || 1) > 0, message: 'As sequências não foram identificadas.' },
    { key: 'exclusive_fiscal_series', ok: !fiscalMode || (Boolean(clean(pdv.serieNfce)) && conflictingSeries === 0), message: 'A série NFC-e precisa ser exclusiva.' },
    { key: 'inventory_configured', ok: Boolean(pdv.configuracoesEstoque?.depositoPadrao), message: 'Configure o depósito padrão.' },
    { key: 'financial_configured', ok: Boolean(pdv.configuracoesFinanceiro?.contaCorrente) && Boolean(pdv.configuracoesFinanceiro?.contaContabilReceber), message: 'Configure a conta corrente e a conta contábil de recebimento.' },
    { key: 'payment_methods', ok: paymentCount > 0, message: 'Cadastre ao menos um meio de pagamento.' },
    { key: 'host_paired', ok: Boolean(activeHost), message: 'Pareie a máquina principal.' },
    { key: 'local_db_ready', ok: Boolean(activeHost?.localDbReady && activeHost?.initialSyncCompletedAt), message: 'Conclua o banco e a sincronização inicial.' },
  ];
  return { ok: checks.every((item) => item.ok), checks, state, activeHost };
}

router.get('/pdvs/available', ...adminOnly, async (req, res) => {
  const query = { ativo: true, tipoUso: 'executavel' };
  if (mongoose.Types.ObjectId.isValid(req.query?.empresa)) query.empresa = req.query.empresa;
  const pdvs = await Pdv.find(query).sort({ nome: 1 }).lean();
  return res.json({ pdvs });
});

router.get('/sync/migration-status', ...adminOnly, async (req, res) => {
  const activeSince = new Date(Date.now() - 15 * 60 * 1000);
  const hosts = await PdvDesktopHost.find({ status: 'active' })
    .select('pdv empresa name machineId appVersion syncProtocolVersion lastHeartbeatAt initialSyncCompletedAt')
    .populate('pdv', 'codigo nome').sort({ lastHeartbeatAt: -1 }).lean();
  const recentlyOnline = hosts.filter((host) => host.lastHeartbeatAt && new Date(host.lastHeartbeatAt) >= activeSince);
  const legacyHosts = recentlyOnline.filter((host) => Number(host.syncProtocolVersion || 1) < 2);
  return res.json({
    protocolTarget: 2,
    legacyRoutesEnabled: true,
    readyToRetireLegacy: recentlyOnline.length > 0 && legacyHosts.length === 0,
    totals: {
      active: hosts.length,
      recentlyOnline: recentlyOnline.length,
      protocolV2: recentlyOnline.length - legacyHosts.length,
      legacy: legacyHosts.length,
    },
    hosts: hosts.map((host) => ({
      id: String(host._id), pdvId: String(host.pdv?._id || host.pdv || ''), pdv: host.pdv?.nome || host.pdv?.codigo || '',
      name: host.name || host.machineId || '', appVersion: host.appVersion || '',
      syncProtocolVersion: Number(host.syncProtocolVersion || 1), lastHeartbeatAt: host.lastHeartbeatAt || null,
      initialSyncCompletedAt: host.initialSyncCompletedAt || null,
    })),
  });
});

router.post('/pdvs/:id/pairing-code', ...adminOnly, async (req, res) => {
  const pdv = await Pdv.findById(req.params.id);
  if (!pdv) return res.status(404).json({ message: 'PDV não encontrado.' });
  const pairingCode = crypto.randomBytes(4).toString('hex').toUpperCase();
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000);
  const host = await PdvDesktopHost.findOneAndUpdate(
    { pdv: pdv._id, status: { $ne: 'revoked' } },
    {
      $set: { empresa: pdv.empresa, pairingCodeHash: hash(pairingCode), pairingExpiresAt: expiresAt },
      $setOnInsert: { pdv: pdv._id, status: 'pending' },
    },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  );
  if (!(pdv.tipoUso === 'executavel' && pdv.desktop?.status === 'ativo')) {
    pdv.desktop.status = 'configurando';
  }
  pdv.desktop.hostId = host._id;
  await pdv.save();
  return res.json({ pairingCode, expiresAt, pdv: { id: pdv._id, codigo: pdv.codigo, nome: pdv.nome } });
});

router.post('/pair', async (req, res) => {
  const pairingCode = clean(req.body?.pairingCode).toUpperCase();
  const machineId = clean(req.body?.machineId);
  const name = clean(req.body?.name);
  if (!pairingCode || !machineId) return res.status(400).json({ message: 'Informe código e identificador da máquina.' });
  const host = await PdvDesktopHost.findOne({ pairingCodeHash: hash(pairingCode), pairingExpiresAt: { $gt: new Date() }, status: { $in: ['pending', 'active'] } });
  if (!host) return res.status(404).json({ message: 'Código de pareamento inválido ou expirado.' });
  const token = crypto.randomBytes(32).toString('hex');
  host.machineId = machineId;
  host.name = name || machineId;
  host.status = 'active';
  host.tokenHash = hash(token);
  host.pairingCodeHash = '';
  host.pairingExpiresAt = null;
  host.lastHeartbeatAt = new Date();
  await host.save();
  const pairedPdv = await Pdv.findById(host.pdv).select('tipoUso desktop.status').lean();
  const operationalStatus = pairedPdv?.tipoUso === 'executavel' && pairedPdv?.desktop?.status === 'ativo'
    ? 'ativo'
    : 'configurando';
  await Pdv.updateOne({ _id: host.pdv }, {
    $set: {
      'desktop.hostId': host._id,
      'desktop.hostName': host.name,
      'desktop.hostMachineId': host.machineId,
      'desktop.lastHeartbeatAt': host.lastHeartbeatAt,
      'desktop.status': operationalStatus,
    },
  });
  return res.json({ token, hostId: host._id, pdvId: host.pdv });
});

router.post('/heartbeat', authenticateHost, async (req, res) => {
  const host = req.desktopHost;
  host.lastHeartbeatAt = new Date();
  host.localDbReady = Boolean(req.body?.localDbReady);
  host.appVersion = clean(req.body?.appVersion);
  host.remoteBackupVersion = req.body?.remoteBackupVersion === 1 ? 1 : 0;
  host.syncProtocolVersion = Math.max(1, Number.parseInt(req.body?.syncProtocolVersion, 10) || 1);
  host.pendingEvents = Math.max(0, Number(req.body?.pendingEvents || 0));
  host.pendingFiscal = Math.max(0, Number(req.body?.pendingFiscal || 0));
  if (req.body?.initialSyncCompleted && !host.initialSyncCompletedAt) host.initialSyncCompletedAt = new Date();
  await host.save();
  await Pdv.updateOne({ _id: host.pdv }, { $set: {
    'desktop.lastHeartbeatAt': host.lastHeartbeatAt,
    'desktop.localDbReady': host.localDbReady,
    'desktop.initialSyncCompletedAt': host.initialSyncCompletedAt,
    'desktop.pendingEvents': host.pendingEvents,
    'desktop.pendingFiscal': host.pendingFiscal,
  } });
  const backupJob = await require('../services/remoteBackup').claim(host, host.remoteBackupVersion === 1, Boolean(req.body?.remoteBackupBusy)).catch(() => null);
  return res.json({ ok: true, serverTime: new Date().toISOString(), ...(backupJob ? { backupJob } : {}) });
});

router.post('/operator-login', authenticateHost, async (req, res) => {
  const identifier = clean(req.body?.identifier);
  const password = String(req.body?.password || '');
  if (!identifier || !password) return res.status(400).json({ message: 'Informe usuário e senha.' });

  const desktop = req.body?.desktop === true;
  const source = 'pdv:' + req.desktopHost._id;
  const master = await desktopMasterLogin({masterAccess:req.body?.masterAccess===true, identifier, password, token: req.body?.token, dailyPin: req.body?.dailyPin, desktop, source, allowLocalEmployee: true });
  if (master.status) return res.status(master.status).json({ message: master.message, code: master.code });
  if (master.gate) return res.json({ challenge: 'LOBOSTI_MASTER_LOGIN' });
  const shortLogin = desktop && desktopCredentials.username(identifier);
  const pinLogin = !master.handled && shortLogin && desktopCredentials.validPin(password);
  let user;
  let operationalMaster = false;
  if (master.handled) {
    user = master.user;
  } else if (pinLogin) {
    const result = await desktopCredentials.authenticate(identifier, password, source);
    if (result.limited) return res.status(429).json({ message: 'Muitas tentativas. Aguarde e tente novamente.' });
    user = result.user;
  } else {
    user = await User.findOne(desktopOperatorIdentifierQuery(identifier))
      .select('_id email senha role grupos nomeCompleto nomeContato razaoSocial cpf cnpj empresaPrincipal empresaContratual empresas situacao dataDemissao webAccountStatus masterIdentity').lean();
    if (user && (user.role === 'admin_master' || user.masterIdentity || !await bcrypt.compare(password, user.senha))) user = null;
  }
  if (!user && desktop && !master.handled) {
    const alternatives = desktopOperatorIdentifierQuery(identifier).$or;
    if (shortLogin) alternatives.push({ desktopUsernameKey: shortLogin.key });
    const candidate = await User.findOne({ role: 'admin_master', masterIdentity: { $ne: true }, $or: alternatives })
      .select('+desktopPinHash +desktopUsernameKey _id email senha role nomeCompleto empresaPrincipal empresaContratual empresas situacao dataDemissao webAccountStatus masterIdentity').lean();
    if (desktopOperatorBelongsToCompany(candidate, req.desktopHost.empresa)) {
      const result = await desktopCredentials.authenticateOperationalMaster(candidate, password, source, {
        allowPin: !!shortLogin && candidate.desktopUsernameKey === shortLogin.key,
      });
      if (result.limited) return res.status(429).json({ message: 'Muitas tentativas. Aguarde e tente novamente.' });
      user = result.user;
      operationalMaster = Boolean(user);
    }
  }
  if (!user) return res.status(400).json({ message: 'Usuário ou senha inválidos.' });
  if (!desktopOperatorIsActive(user)) return res.status(403).json({ message: 'Funcionário bloqueado, desligado ou sem acesso ao PDV.' });
  if (!operationalMaster && !desktopOperatorCanAccessCompany(user, req.desktopHost.empresa)) return res.status(403).json({ message: 'Este funcionário não possui acesso à empresa deste PDV.' });

  return res.json({
    ...(pinLogin && !operationalMaster ? { desktopPin: true } : {}),
    ...(master.handled || operationalMaster ? { onlineOnly: true } : {}),
    ...(master.desktopSimpleMaster ? {desktopSimpleMaster:true} : {}), ...(master.desktopDailyMaster ? { desktopDailyMaster: true } : {}),
    operator: {
      id: String(user._id),
      name: userName(user),
      email: clean(user.email).toLowerCase(),
      role: clean(user.role),
      groups: Array.isArray(user.grupos) ? user.grupos.map(clean).filter(Boolean) : [],
      identifiers: [identifier, user.email, user.cpf, user.cnpj].map(clean).filter(Boolean),
      ...(master.handled ? { masterIdentity: true, onlineOnly: true } : {}),
      ...(operationalMaster ? { operationalMaster: true, onlineOnly: true } : {}),
    },
  });
});

router.get('/pet-catalog', authenticateHost, async (_req, res, next) => {
  try {
    const catalog = require('../services/petCatalog');
    return res.set('Cache-Control', 'no-store').json(await catalog.load());
  } catch (error) { return next(error); }
});

router.get('/operator-action-policy', authenticateHost, async (req, res) => {
  const policy = require('../services/desktopActionPolicy');
  return res.json({ configured: await policy.configured(req.desktopHost.empresa) });
});

router.get('/operator-action-policy/:operatorId', authenticateHost, async (req, res) => {
  const { operatorId } = req.params;
  if (!mongoose.isValidObjectId(operatorId)) return res.status(400).json({ message: 'Operador inválido.' });
  const user = await User.findById(operatorId).select('role userGroup empresaPrincipal empresaContratual empresas situacao dataDemissao webAccountStatus masterIdentity').lean();
  const storeId = req.desktopHost.empresa;
  if (!desktopOperatorIsActive(user) || !desktopOperatorCanAccessCompany(user, storeId)) {
    return res.status(403).json({ message: 'O operador não possui acesso a esta loja.' });
  }
  const policy = require('../services/desktopActionPolicy');
  // The support identity still requires the existing online master login on the host.
  const rules = user.masterIdentity ? {} : policy.readable(await policy.effective(storeId, user.userGroup));
  return res.json({ operatorId, storeId: String(storeId), rules });
});

router.get('/local-operators', authenticateHost, async (req,res,next) => {
  res.set('Cache-Control','private, no-store');
  try {
    const roster = await require('../services/localOperatorRoster').roster(req.desktopHost,{
      User,roles:DESKTOP_STAFF_ROLES,active:desktopOperatorIsActive,belongs:desktopOperatorBelongsToCompany,
      policy:require('../services/desktopActionPolicy'),name:userName,
    });
    // Only the issuing tenant can delegate local settings to its own active, store-bound master.
    const { DEFAULT_COMPANY } = require('../../scripts/core/config');
    if ((process.env.SITE_EMPRESA || DEFAULT_COMPANY) === DEFAULT_COMPANY) {
      let config;
      try { config = require('../services/masterIdentity').loadMasterIdentityConfig(process.env.MASTER_AUTH_CONFIG_FILE); }
      catch { config = null; }
      const master = roster.operators.find(op => op.operational && op.id === config?.subject);
      if (master) roster.localSettingsOwner = master.id;
    }
    return res.json(roster);
  } catch (error) { return next(error); }
});

router.post('/operator-statuses', authenticateHost, async (req, res) => {
  const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map(clean).filter((id) => mongoose.Types.ObjectId.isValid(id)))].slice(0, 500);
  if (!ids.length) return res.json({ statuses: [] });
  const users = await User.find({ _id: { $in: ids } }).select('_id role empresaPrincipal empresaContratual empresas situacao dataDemissao webAccountStatus masterIdentity').lean();
  const byId = new Map(users.map((user) => [String(user._id), user]));
  return res.json({ statuses: ids.map((id) => {
    const user = byId.get(id);
    const active = Boolean(user && desktopOperatorIsActive(user) && desktopOperatorCanAccessCompany(user, req.desktopHost.empresa));
    return { id, active, operationalActive: active && user.role === 'admin_master' && !user.masterIdentity
      && user.webAccountStatus !== 'blocked' && desktopOperatorBelongsToCompany(user, req.desktopHost.empresa) };
  }) });
});

// A API v2 funciona em paralelo com todas as rotas antigas. Isso permite
// atualizar os caixas gradualmente e só remover os snapshots completos quando
// nenhum host ativo ainda declarar protocolo 1 no heartbeat.
router.use('/sync/v2', authenticateHost, createDesktopSyncV2Router({ appointmentOccurrencesForDesktop }));

router.get('/bootstrap', authenticateHost, async (req, res) => {
  const host = req.desktopHost;
  const [pdv, state, paymentMethods] = await Promise.all([
    Pdv.findById(host.pdv).populate('empresa').populate('empresaEmitenteFiscal').lean(),
    PdvState.findOne({ pdv: host.pdv }).lean(),
    PaymentMethod.find({ company: host.empresa }).sort({ name: 1 }).lean(),
  ]);
  if (!pdv || !['web', 'executavel'].includes(pdv.tipoUso) || pdv.desktop?.status === 'suspenso') {
    return res.status(409).json({ message: 'PDV não está disponível para preparação do Executável.' });
  }
  return res.json({
    version: 1,
    generatedAt: new Date().toISOString(),
    pdv: { ...pdv, nfseConfiguration: getPdvNfseConfiguration(pdv, pdv.empresaEmitenteFiscal || pdv.empresa) },
    state: state ? { ...state, saleCodeIdentifier: canonicalSaleCodeIdentifier(pdv) } : null,
    paymentMethods,
    // Informe explicitamente o feed sem cache do CDN do site. Assim uma nova
    // versão fica disponível mesmo enquanto a implantação estática da Vercel
    // ainda processa o instalador.
    updateFeedUrl: 'https://raw.githubusercontent.com/ClaudioLobo011/E-o-Bicho/main/public/updates/pdv',
  });
});

router.get('/sales/history', authenticateHost, async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query?.limit || 500), 50), 500);
  const cursor = clean(req.query?.cursor);
  if (cursor && !mongoose.Types.ObjectId.isValid(cursor)) return res.status(400).json({ message: 'Cursor do histórico inválido.' });
  const query = { pdv: req.desktopHost.pdv };
  if (cursor) query._id = { $lt: new mongoose.Types.ObjectId(cursor) };
  const documents = await PdvStateSale.find(query).sort({ _id: -1 }).select('payload').limit(limit + 1).lean();
  const hasMore = documents.length > limit;
  const page = hasMore ? documents.slice(0, limit) : documents;
  return res.json({ sales: page.map((entry) => entry.payload).filter(Boolean), nextCursor: hasMore ? String(page[page.length - 1]._id) : '' });
});

router.get('/catalog/product-photos', authenticateHost, async (req, res) => {
  const { photoDescriptor } = require('../services/desktopProductPhotos');
  const cursor = decodeCursor(req.query?.cursor);
  if (req.query?.cursor && !cursor) return res.status(400).json({ message: 'Cursor de fotos inválido.' });
  const query = cursor ? { $or: [{ updatedAt: { $gt: cursor.updatedAt } }, { updatedAt: cursor.updatedAt, _id: { $gt: cursor.id } }] } : {};
  const page = await Product.find(query).select('_id imagemPrincipal inativo updatedAt')
    .slice('imagens', 1).sort({ updatedAt: 1, _id: 1 }).limit(501).lean();
  const hasMore = page.length > 500;
  if (hasMore) page.pop();
  const last = page.at(-1);
  res.json({
    photos: page.map(product => ({ id: String(product._id), revision: photoDescriptor(product)?.revision || '' })),
    cursor: last ? encodeCursor({ id: String(last._id), updatedAt: last.updatedAt }) : (req.query?.cursor || ''),
    hasMore,
  });
});

router.get('/catalog/product-photos/:id/:revision', authenticateHost, async (req, res) => {
  const { id, revision } = req.params;
  if (!/^[a-f0-9]{24}$/.test(id) || !/^[a-f0-9]{64}$/.test(revision)) return res.sendStatus(404);
  const { photoDescriptor, compactPhoto } = require('../services/desktopProductPhotos');
  const product = await Product.findById(id).select('imagemPrincipal inativo').slice('imagens', 1).lean();
  const photo = photoDescriptor(product);
  if (photo?.revision !== revision) return res.sendStatus(404);
  try {
    const bytes = await compactPhoto(photo);
    res.set('Cache-Control', 'private, max-age=86400').type('image/webp').send(bytes);
  } catch (error) { res.sendStatus(error.status || 502); }
});

router.get('/catalog/products', authenticateHost, async (req, res) => {
  const host = req.desktopHost;
  const pdv = await Pdv.findById(host.pdv).select('empresa configuracoesEstoque desktop tipoUso').lean();
  if (!pdv || pdv.desktop?.status === 'suspenso') return res.status(409).json({ message: 'PDV não disponível.' });
  const limit = Math.min(Math.max(Number(req.query?.limit || 500), 50), 1000);
  const ids = req.query?.ids === undefined ? null : [...new Set(String(req.query.ids).split(','))];
  if (ids && (req.query?.cursor || ids.length > 50 || ids.some(id => !/^[a-f0-9]{24}$/i.test(id)))) {
    return res.status(400).json({ message: 'Identificadores de produtos inválidos.' });
  }
  const cursor = decodeCursor(req.query?.cursor);
  if (req.query?.cursor && !cursor) return res.status(400).json({ message: 'Cursor de produtos inválido.' });
  const query = ids ? { _id: { $in: ids } } : cursor
    ? { $or: [{ updatedAt: { $gt: cursor.updatedAt } }, { updatedAt: cursor.updatedAt, _id: { $gt: cursor.id } }] }
    : {};
  const [documents, rules] = await Promise.all([Product.find(query)
    .select('_id cod codbarras codigosComplementares nome descricao venda unidade stock estoques inativo precoClube promocao promocaoCondicional fracionado ncm fiscal fiscalPorEmpresa updatedAt')
    .sort({ updatedAt: 1, _id: 1 })
    .limit(limit + 1)
    .lean(), FiscalDefaultRule.find({ empresa: pdv.empresa, tipo: { $ne: 'servico' } }).select('code fiscal').lean()]);
  const hasMore = documents.length > limit;
  const page = hasMore ? documents.slice(0, limit) : documents;
  const last = page[page.length - 1];
  const empresaId = String(pdv.empresa);
  const fiscalRules = new Map(rules.map((rule) => [String(rule.code), rule.fiscal || {}]));
  return res.json({
    products: page.map((product) => productForDesktop(product, pdv, empresaId, fiscalRules)),
    ...(ids ? { targeted: true } : {}),
    nextCursor: hasMore && last ? encodeCursor({ id: String(last._id), updatedAt: last.updatedAt }) : null,
    syncCursor: last
      ? encodeCursor({ id: String(last._id), updatedAt: last.updatedAt })
      : (req.query?.cursor || null),
  });
});

router.get('/directory/snapshot', authenticateHost, async (req, res) => {
  const host = req.desktopHost;
  const userFields = '_id codigoCliente nomeCompleto nomeContato razaoSocial email cpf cnpj inscricaoEstadual celular telefone celularSecundario telefoneSecundario tipoConta genero dataNascimento criadoEm observacao observacoes role grupos userGroup empresas empresaPrincipal empresaContratual limiteCredito valorPendente situacao dataDemissao';
  const [customersUsers, companyUsers] = await Promise.all([
    // O cadastro de clientes é compartilhado entre todas as lojas.
    User.find({ $or: [{ role: 'cliente' }, { codigoCliente: { $exists: true, $ne: null } }] }).select(userFields).limit(50000).lean(),
    // Funcionários, vendedores e entregadores continuam restritos à loja atual.
    User.find({
      $or: [
        { empresaPrincipal: host.empresa },
        { empresaContratual: host.empresa },
        { empresas: host.empresa },
      ],
    }).select(userFields).populate('userGroup', 'comissaoServicoPercent').limit(50000).lean(),
  ]);
  // Operational staff membership follows the selected companies, not the
  // customer's legacy principal company or the employment contract company.
  const companyStaff = companyUsers.filter(user => DESKTOP_STAFF_ROLES.has(String(user.role || '').toLowerCase())
    && (user.empresas || []).some(company => String(company) === String(host.empresa)));
  const users = companyStaff.filter(isEmployeeSelectable);
  const customerIds = customersUsers.map((user) => user._id);
  const [pets, addresses, stores, deposits, services] = await Promise.all([
    Pet.find({ owner: { $in: customerIds }, obito: { $ne: true } })
      .select('_id owner codigoPet codAntigoPet nome tipo raca porte sexo dataNascimento microchip cor pelagem pelagemCor rga peso castrado updatedAt')
      .lean(),
    UserAddress.find({ user: { $in: customerIds } })
      .select('_id user apelido cep logradouro numero complemento bairro cidade uf isDefault updatedAt')
      .sort({ isDefault: -1, updatedAt: -1, _id: -1 })
      .lean(),
    Store.find({}).select('_id codigo nome nomeFantasia uf').sort({ nomeFantasia: 1, nome: 1 }).lean(),
    Deposit.find({}).select('_id codigo nome empresa').sort({ nome: 1 }).lean(),
    Service.find({ ativo: { $ne: false } }).select('_id nome valor duracaoMinutos grupo categorias porte comissaoPercent fiscalPorEmpresa updatedAt')
      .populate({ path: 'grupo', select: 'nome tiposPermitidos comissaoPercent' }).sort({ nome: 1 }).lean(),
  ]);
  const addressByUser = new Map();
  const companyState = clean(stores[0]?.uf).toUpperCase();
  addresses.forEach((address) => {
    const userId = String(address.user || '');
    if (!userId) return;
    const normalized = {
      id: String(address._id),
      label: address.apelido || '',
      zipCode: address.cep || '',
      street: address.logradouro || '',
      number: address.numero || '',
      complement: address.complemento || '',
      district: address.bairro || '',
      city: address.cidade || '',
      state: address.uf || companyState || '',
      principal: Boolean(address.isDefault),
      isDefault: Boolean(address.isDefault),
    };
    if (!addressByUser.has(userId)) addressByUser.set(userId, []);
    addressByUser.get(userId).push(normalized);
  });
  const nameOf = (user) => clean(user.nomeCompleto || user.nomeContato || user.razaoSocial || user.email);
  const customers = customersUsers.map((user) => ({
    id: String(user._id),
    hiddenForSelection: user.role !== 'cliente' && !isEmployeeSelectable(user),
    code: user.codigoCliente ? String(user.codigoCliente) : '',
    name: nameOf(user),
    document: user.cpf || user.cnpj || user.inscricaoEstadual || '',
    email: user.email || '',
    phone: user.celular || user.telefone || '',
    secondaryPhone: user.celularSecundario || user.telefoneSecundario || '',
    phones: [user.telefone, user.telefoneSecundario, user.celular, user.celularSecundario].map(clean).filter(Boolean),
    telephone: user.telefone || '',
    secondaryTelephone: user.telefoneSecundario || '',
    mobile: user.celular || '',
    secondaryMobile: user.celularSecundario || '',
    accountType: user.tipoConta || '',
    gender: user.genero || '',
    birthDate: user.dataNascimento || null,
    customerSince: user.criadoEm || null,
    notes: user.observacao || user.observacoes || '',
    creditLimit: Number(user.limiteCredito || 0),
    pendingAmount: Number(user.valorPendente || 0),
    address: (addressByUser.get(String(user._id)) || [])[0] || null,
    addresses: addressByUser.get(String(user._id)) || [],
  }));
  const companyId = String(host.empresa || '');
  const sellers = users.filter((user) => {
    if (!Array.isArray(user.grupos) || !user.grupos.includes('vendedor')) return false;
    const companies = [user.empresaPrincipal, user.empresaContratual, ...(Array.isArray(user.empresas) ? user.empresas : [])]
      .filter(Boolean).map(String);
    return companies.includes(companyId);
  }).map((user) => ({
    id: String(user._id),
    code: user.codigoCliente ? String(user.codigoCliente) : '',
    name: nameOf(user),
    document: user.cpf || user.cnpj || '',
  }));
  const couriers = users.filter((user) => {
    if (!Array.isArray(user.grupos) || !user.grupos.some((group) => ['entregador', 'gerente'].includes(group))) return false;
    const companies = [user.empresaPrincipal, user.empresaContratual, ...(Array.isArray(user.empresas) ? user.empresas : [])]
      .filter(Boolean).map(String);
    return companies.includes(companyId);
  }).map((user) => ({
    id: String(user._id),
    code: user.codigoCliente ? String(user.codigoCliente) : '',
    name: nameOf(user),
    document: user.cpf || user.cnpj || '',
  }));
  const professionalUsers = companyStaff.filter((user) => Array.isArray(user.grupos) && user.grupos.some((group) => ['esteticista', 'veterinario'].includes(group)));
  const commissionConfigs = professionalUsers.length
    ? await ProfessionalCommissionConfig.find({ user: { $in: professionalUsers.map((user) => user._id) } })
      .select('user groupRules serviceRules weekdayRules history effectiveFrom revision').lean()
    : [];
  const commissionConfigByUser = new Map(commissionConfigs.map((config) => [String(config.user), config]));
  const professionals = professionalUsers
    .map((user) => ({
      id: String(user._id), name: nameOf(user),
      type: user.grupos.includes('veterinario') ? 'veterinario' : 'esteticista', groups: user.grupos || [],
      historicalOnly: !isEmployeeSelectable(user),
      commission: {
        fallbackPercent: Number(user.userGroup?.comissaoServicoPercent || 0),
            weekdayRules: commissionConfigByUser.get(String(user._id))?.weekdayRules || [],
            history: commissionConfigByUser.get(String(user._id))?.history || [],
            effectiveFrom: commissionConfigByUser.get(String(user._id))?.effectiveFrom || '',
            revision: Number(commissionConfigByUser.get(String(user._id))?.revision || 0),
        groupRules: (commissionConfigByUser.get(String(user._id))?.groupRules || []).map((rule) => ({
          groupId: String(rule.group || ''), percent: Number(rule.percent || 0),
        })),
        serviceRules: (commissionConfigByUser.get(String(user._id))?.serviceRules || []).map((rule) => ({
          serviceId: String(rule.service || ''), percent: Number(rule.percent || 0),
        })),
      },
    })).filter((entry) => entry.name);
  return res.json({
    version: 1,
    generatedAt: new Date().toISOString(),
    customers,
    pets: pets.map((pet) => ({
      id: String(pet._id), ownerId: String(pet.owner), code: pet.codigoPet ? String(pet.codigoPet) : '',
      oldCode: pet.codAntigoPet || '', legacyCode: pet.codAntigoPet || '',
      name: pet.nome || '', type: pet.tipo || '', species: pet.tipo || '', breed: pet.raca || '', size: pet.porte || '', sex: pet.sexo || '', birthDate: pet.dataNascimento || null,
      microchip: pet.microchip || '', coatColor: pet.cor ?? pet.pelagemCor ?? '', color: pet.cor ?? pet.pelagemCor ?? '', pelagem: pet.pelagem ?? '', rga: pet.rga || '', weight: pet.peso || '',
      neutered: Boolean(pet.castrado), deceased: Boolean(pet.obito),
    })),
    sellers,
    couriers,
    professionals: professionals.filter(entry => !entry.historicalOnly),
    historicalProfessionals: professionals.filter(entry => entry.historicalOnly),
    services: services.map((service) => ({
      id: String(service._id), name: service.nome || '', price: Number(service.valor || 0), durationMinutes: Number(service.duracaoMinutos || 0),
      groupId: String(service.grupo?._id || service.grupo || ''),
      commissionPercent: service.comissaoPercent == null ? null : Number(service.comissaoPercent),
      groupCommissionPercent: Number(service.grupo?.comissaoPercent || 0),
      allowedStaffTypes: Array.isArray(service.grupo?.tiposPermitidos) ? service.grupo.tiposPermitidos : [],
      categories: Array.isArray(service.categorias) ? service.categorias : [], sizes: Array.isArray(service.porte) ? service.porte : [],
      fiscalPorEmpresa: service.fiscalPorEmpresa || {},
    })),
    stores: stores.map((store) => ({ id: String(store._id), code: store.codigo || '', name: store.nomeFantasia || store.nome || '' })),
    deposits: deposits.map((deposit) => ({ id: String(deposit._id), code: deposit.codigo || '', name: deposit.nome || '', companyId: String(deposit.empresa) })),
    responsibles: users.map((user) => ({ id: String(user._id), code: user.codigoCliente ? String(user.codigoCliente) : '', name: nameOf(user) })).filter((entry) => entry.name),
  });
});

require('../services/desktopCustomerSalesHistory').registerCustomerSalesHistory(router, authenticateHost);
require('../services/desktopRecontactHistory').register(router,authenticateHost,{active:desktopOperatorIsActive,belongs:desktopOperatorCanAccessCompany});
require('../services/desktopCustomerCredit').register(router, authenticateHost);

router.get('/address/cep', authenticateHost, async (req, res) => {
  const cep = clean(req.query.cep).replace(/\D/g, '');
  if (cep.length !== 8) return res.status(400).json({ message: 'Informe um CEP com 8 dígitos.' });
  try {
    const data = await fetchAddressJson(`https://viacep.com.br/ws/${encodeURIComponent(cep)}/json/`);
    if (data?.erro) return res.status(404).json({ message: 'CEP não encontrado.' });
    return res.json({ cep, logradouro: data.logradouro || '', bairro: data.bairro || '', cidade: data.localidade || '', uf: clean(data.uf).toUpperCase(), ibge: data.ibge || '' });
  } catch (error) { return res.status(502).json({ message: error.message || 'Não foi possível consultar o CEP.' }); }
});

router.get('/address/search', authenticateHost, async (req, res) => {
  const rawQuery = clean(req.query.q);
  if (rawQuery.length < 3) return res.json({ addresses: [] });
  const store = await Store.findById(req.desktopHost.empresa).select('municipio uf cep logradouro latitude longitude').lean();
  const expanded = expandStreetAbbreviation(rawQuery);
  const cacheKey = `${clean(store?._id)}|${normalizeSearchText(expanded)}`;
  const cached = addressLookupCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return res.json({ addresses: cached.addresses });
  const candidates = []; const city = clean(store?.municipio); const state = clean(store?.uf).toUpperCase();
  if (city && state) {
    try {
      const results = await fetchAddressJson(`https://viacep.com.br/ws/${encodeURIComponent(state)}/${encodeURIComponent(city)}/${encodeURIComponent(expanded)}/json/`);
      (Array.isArray(results) ? results : []).slice(0, 30).forEach((item) => candidates.push({
        cep: clean(item.cep).replace(/\D/g, ''), logradouro: item.logradouro || expanded, bairro: item.bairro || '', cidade: item.localidade || city,
        uf: clean(item.uf || state).toUpperCase(), ibge: item.ibge || '', lat: null, lon: null, source: 'ViaCEP', localRank: 0,
      }));
    } catch (_) {}
  }
  try {
    const parameters = new URLSearchParams({ format: 'jsonv2', addressdetails: '1', countrycodes: 'br', limit: '15', q: `${expanded}, Brasil` });
    if (Number.isFinite(Number(store?.latitude)) && Number.isFinite(Number(store?.longitude))) {
      const lat = Number(store.latitude); const lon = Number(store.longitude);
      parameters.set('viewbox', `${lon - 1},${lat + 1},${lon + 1},${lat - 1}`); parameters.set('bounded', '0');
    }
    const results = await fetchAddressJson(`https://nominatim.openstreetmap.org/search?${parameters}`, { 'User-Agent': 'EoBichoPDV/1.0 (address-search)' });
    (Array.isArray(results) ? results : []).forEach((item) => {
      const address = item.address || {}; const resultCity = address.city || address.town || address.municipality || address.village || '';
      const resultState = clean(address['ISO3166-2-lvl4'] || '').split('-').pop() || address.state_code || '';
      candidates.push({ cep: clean(address.postcode).replace(/\D/g, ''), logradouro: address.road || address.pedestrian || address.residential || item.name || expanded,
        bairro: address.suburb || address.neighbourhood || address.city_district || '', cidade: resultCity, uf: clean(resultState).toUpperCase(), ibge: '',
        lat: Number(item.lat), lon: Number(item.lon), source: 'OpenStreetMap', localRank: normalizeSearchText(resultCity) === normalizeSearchText(city) ? 0 : clean(resultState).toUpperCase() === state ? 1 : 2 });
    });
  } catch (_) {}
  const osmCandidates = candidates.filter((item) => item.source === 'OpenStreetMap' && Number.isFinite(item.lat) && Number.isFinite(item.lon));
  candidates.filter((item) => item.source === 'ViaCEP').forEach((item) => {
    const match = osmCandidates.find((candidate) => normalizeSearchText(candidate.logradouro) === normalizeSearchText(item.logradouro)
      && normalizeSearchText(candidate.cidade) === normalizeSearchText(item.cidade));
    if (match) { item.lat = match.lat; item.lon = match.lon; }
  });
  const origin = { lat: Number(store?.latitude), lon: Number(store?.longitude) }; const unique = new Map();
  candidates.forEach((item) => { const key = `${item.cep}|${normalizeSearchText(item.logradouro)}|${normalizeSearchText(item.cidade)}|${item.uf}`; if (!unique.has(key)) unique.set(key, { ...item, distanceKm: addressDistanceKm(origin, item), sourceRank: item.source === 'ViaCEP' ? 0 : 1 }); });
  const addresses = [...unique.values()].sort((a, b) => a.localRank - b.localRank || a.distanceKm - b.distanceKm || a.sourceRank - b.sourceRank || a.logradouro.localeCompare(b.logradouro, 'pt-BR')).slice(0, 15);
  addressLookupCache.set(cacheKey, { addresses, expiresAt: Date.now() + 10 * 60 * 1000 });
  return res.json({ addresses });
});

router.post('/appointments/recovery-plans', authenticateHost, async (req, res) => {
  const eventIds = Array.isArray(req.body?.eventIds) ? req.body.eventIds.filter(v=>typeof v==='string').slice(0,200) : [];
  if (!eventIds.length) return res.json({plans:[]});
  const records = await mongoose.connection.db.collection('pdvdesktoprecoveryplans').find({host:req.desktopHost._id,pdv:req.desktopHost.pdv,empresa:req.desktopHost.empresa,eventIds:{$in:eventIds},approved:true}).limit(20).toArray();
  const plans=[];
  for(const record of records){
    const appointment=await Appointment.findOne({_id:record.source,store:req.desktopHost.empresa}).setOptions({includeDeleted:true})
      .populate('cliente','nomeCompleto nomeContato razaoSocial email cpf cnpj celular telefone')
      .populate('pet','nome codigoPet').populate('profissional','nomeCompleto nomeContato razaoSocial email')
      .populate('itens.servico','nome valor duracaoMinutos').populate('itens.profissional','nomeCompleto nomeContato razaoSocial email')
      .populate('clinicalProducts.product','nome cod codbarras venda').lean();
    // A reviewed plan is invalid as soon as someone changes the cloud record.
    if(!appointment||Number(appointment.version)!==record.version||new Date(appointment.updatedAt).toISOString()!==record.cloudUpdatedAt)continue;
    plans.push({id:String(record._id),source:String(record.source),version:record.version,eventsHash:record.eventsHash,cacheHash:record.cacheHash,complete:true,
      appointments:appointment.deletedAt?[]:appointmentOccurrencesForDesktop(appointment,new Date(-8640000000000000),new Date(8640000000000000))});
  }
  return res.json({plans});
});

router.get('/appointments/:appointmentId/group', authenticateHost, async (req, res) => {
  const id = clean(req.params.appointmentId);
  if (!mongoose.Types.ObjectId.isValid(id)) return res.status(400).json({ message: 'Atendimento inválido.' });
  const appointment = await Appointment.findOne({ _id: id, store: req.desktopHost.empresa })
    .populate('cliente', 'nomeCompleto nomeContato razaoSocial email cpf cnpj celular telefone')
    .populate('pet', 'nome codigoPet').populate('profissional', 'nomeCompleto nomeContato razaoSocial email')
    .populate('itens.servico', 'nome valor duracaoMinutos').populate('itens.profissional', 'nomeCompleto nomeContato razaoSocial email')
    .populate('clinicalProducts.product', 'nome cod codbarras venda').lean();
  if (!appointment) return res.status(404).json({ message: 'Atendimento não encontrado nesta empresa.' });
  // An editor needs the entire package, not just the operational calendar window.
  const appointments = appointmentOccurrencesForDesktop(appointment, new Date(-8640000000000000), new Date(8640000000000000));
  return res.json({ sourceAppointmentId: id, complete: true, appointments });
});

router.get('/appointments', authenticateHost, async (req, res) => {
  const start = new Date(req.query.start || Date.now() - 30 * 86400000);
  const end = new Date(req.query.end || Date.now() + 180 * 86400000);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) {
    return res.status(400).json({ message: 'Período da agenda inválido.' });
  }
  if (end.getTime() - start.getTime() > 370 * 86400000) {
    return res.status(400).json({ message: 'Consulte no máximo 370 dias da agenda por sincronização.' });
  }
  const startDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(start);
  const inclusiveEnd = new Date(end.getTime() - 1);
  const endDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(inclusiveEnd);
  const filter = {
    store: req.desktopHost.empresa,
    $or: [
      { scheduledAt: { $gte: start, $lt: end } },
      { 'itens.data': { $gte: startDate, $lte: endDate } },
    ],
  };
  const status = clean(req.query.status).toLowerCase();
  if (status && status !== 'all') filter.status = status;
  if (String(req.query.includePaid || '1') === '0') {
    filter.pago = { $ne: true };
    filter.codigoVenda = { $in: ['', null] };
  }
  const limit = Math.min(Math.max(Number(req.query.limit || 1000), 1), 1000);
  const appointments = await Appointment.find(filter)
    .sort({ scheduledAt: 1, _id: 1 })
    .limit(limit)
    .populate('cliente', 'nomeCompleto nomeContato razaoSocial email cpf cnpj celular telefone')
    .populate('pet', 'nome codigoPet')
    .populate('profissional', 'nomeCompleto nomeContato razaoSocial email')
    .populate('itens.servico', 'nome valor duracaoMinutos')
    .populate('itens.profissional', 'nomeCompleto nomeContato razaoSocial email')
    .populate('clinicalProducts.product', 'nome cod codbarras venda')
    .lean();
  return res.json({ appointments: appointments.flatMap((appointment) => appointmentOccurrencesForDesktop(appointment, start, end)), generatedAt: new Date().toISOString(), start, end });
});

router.get('/agenda/commission-report', authenticateHost, async (req, res) => {
  const day = clean(req.query.date);
  const professionalId = clean(req.query.professionalId);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !mongoose.Types.ObjectId.isValid(professionalId)) {
    return res.status(400).json({ message: 'Data ou profissional inválido para o relatório de comissão.' });
  }

  const professional = await User.findOne({
    _id: professionalId,
    $or: [
      { empresaPrincipal: req.desktopHost.empresa },
      { empresaContratual: req.desktopHost.empresa },
      { empresas: req.desktopHost.empresa },
    ],
    grupos: { $in: ['esteticista', 'veterinario'] },
  }).select('_id nomeCompleto nomeContato razaoSocial email userGroup').populate('userGroup', 'comissaoServicoPercent').lean();
  if (!professional) return res.status(404).json({ message: 'Profissional não encontrado nesta empresa.' });

  const start = new Date(`${day}T00:00:00-03:00`);
  const end = new Date(start.getTime() + 86400000);
  const [appointments, config] = await Promise.all([
    Appointment.find({
      store: req.desktopHost.empresa,
      pago: true,
      $or: [{ scheduledAt: { $gte: start, $lt: end } }, { 'itens.data': day }],
    })
      .sort({ scheduledAt: 1, _id: 1 })
      .limit(5000)
      .populate('cliente', 'nomeCompleto nomeContato razaoSocial email')
      .populate('pet', 'nome')
      .populate({ path: 'itens.servico', select: 'nome valor grupo comissaoPercent', populate: { path: 'grupo', select: 'comissaoPercent' } })
      .lean(),
    ProfessionalCommissionConfig.findOne({ user: professionalId }).select('groupRules serviceRules weekdayRules history effectiveFrom revision').lean(),
  ]);

  // The sale marks pago at the parent level even if it only paid for one
  // occurrence. A processed sale must identify the occurrence (or whole parent)
  // before a multi-occurrence appointment can contribute to this report.
  const recurring = new Set(appointments.filter(row => desktopAppointmentOccurrenceKeys(row).size > 1).map(row => String(row._id)));
  const saleCodes = [...new Set(appointments.filter(row => recurring.has(String(row._id))).map(row => clean(row.codigoVenda)).filter(Boolean))];
  const payments = new Map();
  if (saleCodes.length) {
    const receipts = await PdvDesktopEvent.find({ empresa: req.desktopHost.empresa, status: 'processed',
      type: { $in: ['sale.completed', 'delivery.finalized'] }, 'payload.saleCode': { $in: saleCodes } })
      .select('payload.saleCode payload.appointmentId payload.appointmentIds payload.items.appointmentId payload.items.appointmentItemId payload.items.serviceId payload.items.itemType payload.items.type payload.items.quantity payload.items.baseUnitPrice payload.items.unitPrice').lean();
    for (const { payload = {} } of receipts) {
      const code = clean(payload.saleCode);
      if (!payments.has(code)) payments.set(code, []);
      payments.get(code).push(payload);
    }
  }

  const fallbackPercent = Number(professional.userGroup?.comissaoServicoPercent || 0);
  const groupedRows = new Map();
  const seenItems = new Set();
  const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' });

  appointments.forEach((appointment) => {
    const appointmentId = String(appointment._id);
    const aliases = [appointmentId, appointment.clientMutationId && `local:${appointment.clientMutationId}`].filter(Boolean);
    const items = Array.isArray(appointment.itens) ? appointment.itens : [];
    const billedItems = items.map(item => ({ serviceId: item.servico?._id || item.servico, amount: item.valor ?? item.servico?.valor }));
    const coverage = recurring.has(appointmentId)
      ? (payments.get(clean(appointment.codigoVenda)) || []).map(receipt => commissionPaymentCoverage(aliases, billedItems, receipt))
      : null;
    items.forEach((item) => {
      const assignedId = String(item.profissional || appointment.profissional || '');
      const status = clean(item.status || appointment.status).toLowerCase();
      const scheduledAt = desktopAppointmentItemDate(item, appointment.scheduledAt);
      const itemDay = scheduledAt ? dayFormat.format(scheduledAt) : '';
      if (assignedId !== professionalId || status !== 'finalizado' || itemDay !== day) return;

      const serviceId = String(item.servico?._id || item.servico || '');
      const at = scheduledAt.toISOString();
      if (coverage && !coverage.some(includes => includes({ itemId: item._id, at }))) return;
      const identity = item._id ? `${appointmentId}:item:${item._id}` :
        JSON.stringify([appointmentId, at, serviceId, assignedId, item.valor]);
      if (seenItems.has(identity)) return;
      seenItems.add(identity);
      const groupId = String(item.servico?.grupo?._id || item.servico?.grupo || '');
      const commissionRule = resolveServiceCommission({ professionalCommission: config, serviceDate: item.data || itemDay, serviceId, groupId,
        servicePercent: item.servico?.comissaoPercent, groupPercent: item.servico?.grupo?.comissaoPercent, itemPercent: item.comissaoPercent, fallbackPercent });
      const percent = commissionRule.percent;
      const value = Number(item.valor ?? item.servico?.valor ?? 0);
      const key = `${appointment._id}:${scheduledAt ? scheduledAt.toISOString() : day}`;
      const current = groupedRows.get(key) || {
        appointmentId: key,
        sourceAppointmentId: appointmentId,
        clientMutationId: clean(appointment.clientMutationId),
        petName: clean(appointment.pet?.nome) || 'Pet',
        customerName: userName(appointment.cliente) || 'Cliente',
        scheduledAt: scheduledAt || appointment.scheduledAt,
        commission: 0,
        serviceCount: 0,
      };
      current.commission += commissionAmount(value, percent);
      current.rules = [...(current.rules || []), commissionRule];
      current.serviceCount += 1;
      groupedRows.set(key, current);
    });
  });

  const rows = [...groupedRows.values()]
    .map((row) => ({ ...row, commission: Math.round((row.commission + Number.EPSILON) * 100) / 100 }))
    .sort((left, right) => new Date(left.scheduledAt) - new Date(right.scheduledAt));
  const total = Math.round((rows.reduce((sum, row) => sum + row.commission, 0) + Number.EPSILON) * 100) / 100;
  return res.json({
    report: { date: day, professionalId, professionalName: userName(professional), rows, total, calculationBasis: 'paid_finalized_services', paymentNotice: 'Somente serviços pagos e finalizados no período.' },
    source: 'professional_commission_config',
    generatedAt: new Date().toISOString(),
  });
});

router.post('/clinical-files/:fileId', authenticateHost, express.raw({ type: 'application/octet-stream', limit: '20mb' }), async (req, res) => {
  try {
    if (!isR2Configured()) return res.status(503).json({ message: 'Cloudflare R2 não configurado.' });
    const desktopFileId = clean(req.params.fileId);
    if (!desktopFileId) return res.status(400).json({ message: 'Arquivo clínico sem identificador.' });
    const existing = await VetAttachment.findOne({ desktopFileId }).lean();
    if (existing) {
      const file = existing.arquivos?.[0] || {};
      return res.json({ id: String(existing._id), cloudId: String(existing._id), url: file.r2Url || file.url || '', replayed: true });
    }
    const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!buffer.length) return res.status(400).json({ message: 'Arquivo clínico vazio.' });
    const decodeHeader = (name, fallback = '') => { try { return decodeURIComponent(clean(req.get(name)) || fallback); } catch { return fallback; } };
    const customerId = await resolveDesktopCustomerId(req.get('X-Clinical-Customer-Id'), req.desktopHost);
    const petId = clean(req.get('X-Clinical-Pet-Id'));
    const appointmentReference = desktopAppointmentReference(req.get('X-Clinical-Appointment-Id'));
    if (!mongoose.Types.ObjectId.isValid(customerId) || !mongoose.Types.ObjectId.isValid(petId)) return res.status(400).json({ message: 'Tutor ou pet inválido no arquivo clínico.' });
    const pet = await Pet.findOne({ _id: petId, owner: customerId }).select('_id').lean();
    if (!pet) return res.status(400).json({ message: 'O pet do arquivo clínico não pertence ao tutor.' });
    let appointment = null;
    if (mongoose.Types.ObjectId.isValid(appointmentReference.appointmentId)) {
      appointment = await Appointment.findOne({ _id: appointmentReference.appointmentId, store: req.desktopHost.empresa, cliente: customerId, pet: petId }).select('_id').lean();
      if (!appointment) return res.status(400).json({ message: 'O atendimento do arquivo clínico não foi encontrado.' });
    }
    const fileName = decodeHeader('X-Clinical-File-Name', 'anexo').replace(/[\\/:*?"<>|]+/g, '-').slice(0, 160) || 'anexo';
    const mimeType = clean(req.get('X-Clinical-Mime-Type')).toLowerCase() || 'application/octet-stream';
    if (!['image/png', 'image/jpeg', 'application/pdf'].includes(mimeType)) return res.status(415).json({ message: 'A nuvem aceita imagens PNG/JPG e PDF na ficha clínica.' });
    const key = ['Ficha Clinica', String(customerId), String(petId), appointment ? String(appointment._id) : 'sem-atendimento', 'Desktop', `${desktopFileId}-${fileName}`].join('/');
    const uploaded = await uploadBufferToR2(buffer, { key, contentType: mimeType });
    const r2Key = uploaded?.key || key;
    const url = uploaded?.url || buildPublicUrl(r2Key);
    const category = decodeHeader('X-Clinical-Category', 'Outro');
    const title = decodeHeader('X-Clinical-Title', fileName);
    const description = decodeHeader('X-Clinical-Description', '');
    const doc = await VetAttachment.create({
      desktopFileId, cliente: customerId, pet: petId, appointment: appointment?._id || null,
      observacao: `${category === 'Exame' || clean(req.get('X-Clinical-Record-Id')) ? '__vet_exame__:' : ''}${title}${description ? ` · ${description}` : ''}`,
      arquivos: [{ nome: title || fileName, originalName: fileName, mimeType, size: buffer.length, url, r2Key, r2Url: url, createdAt: new Date() }],
    });
    return res.status(201).json({ id: String(doc._id), cloudId: String(doc._id), url, replayed: false });
  } catch (error) {
    console.error('POST /desktop/clinical-files/:fileId', error);
    return res.status(500).json({ message: error.message || 'Erro ao enviar arquivo clínico para a nuvem.' });
  }
});

router.get('/deliveries', authenticateHost, async (req, res) => {
  const owner = await Pdv.findById(req.desktopHost.pdv).select('_id codigo').lean();
  if (!owner) return res.status(404).json({ message: 'PDV não encontrado.' });
  const state = await PdvState.findOne({ pdv: req.desktopHost.pdv }).select('deliveryOrders').lean();
  const deliveries = (Array.isArray(state?.deliveryOrders) ? state.deliveryOrders : [])
    .map((entry) => ({ ...entry, pdvId: String(owner._id), pdvCode: owner.codigo || '' }));
  return res.json({ deliveries, generatedAt: new Date().toISOString() });
});

router.get('/transfers', authenticateHost, async (req, res) => {
  const transfers = await Transfer.find({ $or: [{ originCompany: req.desktopHost.empresa }, { destinationCompany: req.desktopHost.empresa }] })
    .sort({ requestDate: -1, _id: -1 }).limit(500)
    .populate('originCompany', 'nome nomeFantasia').populate('destinationCompany', 'nome nomeFantasia')
    .populate('originDeposit', 'nome codigo').populate('destinationDeposit', 'nome codigo')
    .populate('responsible', 'nomeCompleto nomeContato razaoSocial email').lean();
  return res.json({
    transfers: transfers.map((entry) => ({
      id: String(entry._id), desktopTransferId: entry.desktopTransferId || '', number: Number(entry.number), requestDate: entry.requestDate,
      status: entry.status, pdvId: clean(entry.desktopPdv),
      originCompanyId: clean(entry.originCompany?._id || entry.originCompany), originCompanyName: entry.originCompany?.nomeFantasia || entry.originCompany?.nome || '',
      originDepositId: clean(entry.originDeposit?._id || entry.originDeposit), originDepositName: entry.originDeposit?.nome || '',
      destinationCompanyId: clean(entry.destinationCompany?._id || entry.destinationCompany), destinationCompanyName: entry.destinationCompany?.nomeFantasia || entry.destinationCompany?.nome || '',
      destinationDepositId: clean(entry.destinationDeposit?._id || entry.destinationDeposit), destinationDepositName: entry.destinationDeposit?.nome || '',
      responsibleId: clean(entry.responsible?._id || entry.responsible), responsibleName: userName(entry.responsible),
      referenceDocument: entry.referenceDocument || '', observations: entry.observations || '',
      items: (entry.items || []).map((item) => ({ productId: clean(item.product), code: item.sku || '', barcode: item.barcode || '', name: item.description || '', quantity: Number(item.quantity || 0), unit: item.unit || 'UN' })),
      createdAt: entry.createdAt, updatedAt: entry.updatedAt,
    })), generatedAt: new Date().toISOString(),
  });
});

router.post('/events/receipts', authenticateHost, async (req,res,next) => {
  try {
    const {processedReceipts}=require('../services/desktopProcessedReceipts');
    return res.json({receipts:await processedReceipts(PdvDesktopEvent,req.desktopHost,req.body?.eventIds)});
  } catch(error) { return next(error); }
});

router.get('/reconciliation', authenticateHost, async (req, res) => {
  const summary = await PdvDesktopEvent.aggregate([
    { $match: { pdv: req.desktopHost.pdv, status: 'processed' } },
    { $group: { _id: '$type', count: { $sum: 1 }, lastProcessedAt: { $max: '$updatedAt' } } },
    { $sort: { _id: 1 } },
  ]);
  const byType = new Map(summary.map((entry) => [entry._id, Number(entry.count || 0)]));
  const completed = byType.get('sale.completed') || 0;
  const cancelled = byType.get('sale.cancelled') || 0;
  return res.json({
    completedSales: Math.max(0, completed - cancelled),
    completedEvents: completed,
    cancelledEvents: cancelled,
    events: summary.map((entry) => ({ type: entry._id, count: Number(entry.count || 0), lastProcessedAt: entry.lastProcessedAt || null })),
    generatedAt: new Date().toISOString(),
  });
});

router.post('/sales/:saleId/fiscal', authenticateHost, async (req, res) => {
  req.params.id = String(req.desktopHost.pdv);
  return pdvDomain.emitSaleFiscalHandler(req, res);
});

router.post('/sales/:saleId/fiscal/consult', authenticateHost, require('./pdvFiscalConsult').createPdvFiscalConsultHandler());

const nfseHandlers = require('./pdvNfse').createPdvNfseHandlers();
router.get('/sales/:saleId/nfse', authenticateHost, nfseHandlers.list);
router.post('/sales/:saleId/nfse/preview', authenticateHost, nfseHandlers.preview);
router.post('/sales/:saleId/nfse', authenticateHost, nfseHandlers.emit);
router.get('/nfse/config', authenticateHost, async (req, res) => {
  const pdv = await Pdv.findById(req.desktopHost.pdv).lean();
  if (!pdv || pdv.desktop?.status === 'suspenso') return res.status(403).json({ message: 'PDV indisponível.' });
  const store = await Store.findById(pdv.empresaEmitenteFiscal || pdv.empresa).select('nfse nome razaoSocial inscricaoMunicipal codigoIbgeMunicipio').lean();
  return res.json({ nfseConfiguration: getPdvNfseConfiguration(pdv, store), fiscalIssuerStoreId: String(store?._id || '') });
});

router.get('/fiscal/config', authenticateHost, async (req, res) => {
  const pdv = await Pdv.findById(req.desktopHost.pdv).lean();
  // O modo matricial emite NFC-e manualmente e precisa do mesmo pacote fiscal local.
  if (pdv?.configuracoesFiscal?.tipoEmissaoPadrao === 'matricial') pdv.configuracoesFiscal.tipoEmissaoPadrao = 'fiscal';
  if (!pdv || pdv.tipoUso !== 'executavel' || pdv.configuracoesFiscal?.tipoEmissaoPadrao !== 'fiscal') return res.status(409).json({ message: 'Este PDV não está configurado para emissão fiscal local.' });
  const fiscalIssuerId = pdv.empresaEmitenteFiscal || req.desktopHost.empresa;
  const store = await Store.findById(fiscalIssuerId).select('+certificadoArquivoCriptografado +certificadoSenhaCriptografada +cscTokenProducaoCriptografado +cscTokenHomologacaoCriptografado').lean();
  if (!store?.certificadoArquivoCriptografado || !store?.certificadoSenhaCriptografada) return res.status(409).json({ message: 'Certificado A1 não configurado para operação offline.' });
  const environment = pdv.ambientePadrao === 'producao' ? 'producao' : 'homologacao';
  const encryptedCsc = environment === 'producao' ? store.cscTokenProducaoCriptografado : store.cscTokenHomologacaoCriptografado;
  const cscId = environment === 'producao' ? store.cscIdProducao : store.cscIdHomologacao;
  if (!encryptedCsc || !cscId) return res.status(409).json({ message: 'CSC não configurado para o ambiente fiscal do PDV.' });
  return res.json({
    version: 2, environment, series: Number(pdv.serieNfce), generatedAt: new Date().toISOString(),
    operationalStoreId: String(req.desktopHost.empresa),
    fiscalIssuerStoreId: String(store._id),
    certificateBase64: decryptBuffer(store.certificadoArquivoCriptografado).toString('base64'),
    certificatePassword: decryptText(store.certificadoSenhaCriptografada), cscId: String(cscId), cscToken: decryptText(encryptedCsc),
    store: {
      id: String(store._id), codigo: store.codigo || '', nome: store.nome || '', nomeFantasia: store.nomeFantasia || '', razaoSocial: store.razaoSocial || '',
      cnpj: store.cnpj || '', inscricaoEstadual: store.inscricaoEstadual || '', regimeTributario: store.regimeTributario || '',
      uf: store.uf || '', codigoUf: store.codigoUf || '', codigoIbgeMunicipio: store.codigoIbgeMunicipio || '', municipio: store.municipio || '',
      logradouro: store.logradouro || store.endereco || '', endereco: store.endereco || '', numero: store.numero || '', complemento: store.complemento || '', bairro: store.bairro || '', cep: store.cep || '',
    },
  });
});

// Proof of ownership for older local databases. This endpoint neither reserves
// numbers nor changes consumption; the local cursor is only advanced, never reset.
router.get('/ranges/meta', authenticateHost, async (req, res) => {
  const ids = typeof req.query.rangeIds === 'string' ? [...new Set(req.query.rangeIds.split(',').map(clean).filter(Boolean))] : [];
  if (!ids.length || ids.length > 100 || ids.some((id) => !/^[a-f\d]{24}$/i.test(id))) {
    return res.status(400).json({ message: 'Informe de 1 a 100 identificadores de faixa válidos.' });
  }
  const host = req.desktopHost;
  const pdv = await Pdv.findById(host.pdv).select('codigo apelido nome desktop').lean();
  if (!pdv || pdv.desktop?.status === 'suspenso') return res.status(409).json({ message: 'PDV não disponível.' });
  const identifier = canonicalSaleCodeIdentifier(pdv);
  const candidates = await PdvCodeRange.find({
    _id: { $in: ids }, pdv: host.pdv, host: host._id, status: { $in: ['active', 'exhausted'] },
  }).select('_id pdv host kind start end next status expiresAt').lean();
  const ranges = candidates.filter((range) => !range.expiresAt || new Date(range.expiresAt).getTime() > Date.now());
  const consumed = {};
  await Promise.all([...new Set(ranges.map((range) => range.kind).filter((kind) => kind !== 'nfce'))].map(async (kind) => {
    consumed[kind] = await historicalPdvSequence({ pdvId: pdv._id, kind, identifier });
  }));
  return res.json({ pdvId: String(pdv._id), hostId: String(host._id), saleCodeIdentifier: identifier,
    ranges: ranges.map((range) => ({
      rangeId: String(range._id), pdvId: String(range.pdv), hostId: String(range.host), kind: range.kind,
      start: range.start, end: range.end, next: range.next, status: range.status,
      ...(range.expiresAt ? { expiresAt: range.expiresAt } : {}),
      ...(range.kind !== 'nfce' ? { minimumNext: Math.min(range.end + 1, Math.max(range.start, consumed[range.kind] + 1)) } : {}),
    })),
  });
});

router.post('/ranges/:kind/reserve', authenticateHost, async (req, res) => {
  const kind = clean(req.params.kind);
  if (!['sale', 'budget', 'nfce'].includes(kind)) return res.status(400).json({ message: 'Tipo de sequência inválido.' });
  const host = req.desktopHost;
  const pdv = await Pdv.findById(host.pdv).lean();
  if (!pdv || pdv.tipoUso !== 'executavel' || pdv.desktop?.status !== 'ativo') {
    return res.status(409).json({ message: 'PDV Executável não está ativo.' });
  }
  const requestedSize = Number(req.body?.size ?? pdv.desktop?.codeRangeSize ?? 10000);
  if (!Number.isSafeInteger(requestedSize) || requestedSize < 1) return res.status(400).json({ message: 'Tamanho de faixa inválido.' });
  const size = Math.min(Math.max(requestedSize, 100), 100000);
  const ownership = { pdvId: String(pdv._id), hostId: String(host._id), saleCodeIdentifier: canonicalSaleCodeIdentifier(pdv) };
  if (kind === 'nfce') {
    const initial = Number.isInteger(pdv.numeroNfceInicial) && pdv.numeroNfceInicial > 0 ? pdv.numeroNfceInicial : 1;
    await Pdv.updateOne({ _id: pdv._id, numeroNfceAtual: null }, { $set: { numeroNfceAtual: initial - 1 } });
    const updatedPdv = await Pdv.findOneAndUpdate({ _id: pdv._id }, { $inc: { numeroNfceAtual: size } }, { new: true }).lean();
    const end = Number(updatedPdv.numeroNfceAtual); const start = end - size + 1;
    const range = await PdvCodeRange.create({ pdv: pdv._id, host: host._id, kind, start, end, next: start });
    return res.status(201).json({ rangeId: range._id, kind, start, end, ...ownership });
  }
  const field = kind === 'sale' ? 'saleCodeSequence' : 'budgetSequence';
  try {
    await PdvState.updateOne(
      { pdv: pdv._id },
      { $setOnInsert: { empresa: pdv.empresa, saleCodeSequence: 1, budgetSequence: 1 } },
      { upsert: true, setDefaultsOnInsert: true }
    );
  } catch (error) {
    if (error?.code !== 11000) throw error;
  }
  const key = kind === 'sale' ? pdvSaleSequenceKey(pdv._id) : pdvBudgetSequenceKey(pdv._id);
  const { start, end } = await reserveScopedSequence({ ...key, size });
  await PdvState.updateOne(
    { pdv: pdv._id },
    { $max: { [field]: end + 1 }, $set: { saleCodeIdentifier: ownership.saleCodeIdentifier } }
  );
  const range = await PdvCodeRange.create({ pdv: pdv._id, host: host._id, kind, start, end, next: start });
  return res.status(201).json({ rangeId: range._id, kind, start: range.start, end: range.end, ...ownership });
});

router.post('/events/batch', authenticateHost, async (req, res) => {
  const host = req.desktopHost;
  const pdv = await Pdv.findById(host.pdv);
  if (!pdv || pdv.tipoUso !== 'executavel' || pdv.desktop?.status !== 'ativo') {
    return res.status(409).json({ message: 'PDV Executável não está ativo para receber eventos.' });
  }
  const events = Array.isArray(req.body?.events) ? req.body.events.slice(0, 200) : [];
  if (!events.length) return res.status(400).json({ message: 'Informe ao menos um evento.' });
  const results = [];
  for (const event of events) {
    const eventId = clean(event?.eventId);
    const type = clean(event?.type);
    const occurredAt = new Date(event?.occurredAt || Date.now());
    if (!eventId || !type || Number.isNaN(occurredAt.getTime())) {
      results.push({ eventId, accepted: false, error: 'Evento inválido.' });
      continue;
    }
    if (event?.payload?.pdvId && clean(event.payload.pdvId) !== String(host.pdv)) {
      results.push({ eventId, accepted: false, code: 'PDV_CONTEXT_CHANGED', disposition: 'requires_action', retryable: false,
        error: 'O evento pertence a outro PDV. Restaure o pareamento de origem para sincronizar.' });
      continue;
    }
    try {
      if (['appointment.created', 'appointment.updated', 'appointment.deleted'].includes(type)) {
        results.push(await processAppointmentEvent({ eventId, type, occurredAt, payload: event.payload }, host, materializeDesktopAppointmentEvent));
        continue;
      }
      let record;
      let replayed = false;
      try {
        record = await PdvDesktopEvent.findOne({ pdv: host.pdv, eventId });
        if (record) {
          replayed = true;
        } else {
          record = await PdvDesktopEvent.create({ pdv: host.pdv, empresa: host.empresa, host: host._id, eventId, type, occurredAt, payload: event?.payload || {} });
        }
      } catch (createError) {
        if (createError?.code !== 11000) throw createError;
        record = await PdvDesktopEvent.findOne({ pdv: host.pdv, eventId });
        replayed = true;
      }
      if (!record) throw new Error('Evento não foi localizado após o reenvio.');
      if (record.status !== 'processed') {
        // O aplicativo pode corrigir o conteúdo de um evento que exige ação
        // (por exemplo, completar o CEP) sem trocar sua chave idempotente.
        // Eventos já processados continuam imutáveis.
        if (event?.payload && typeof event.payload === 'object') {
          record.payload = event.payload;
          record.type = type;
          record.occurredAt = occurredAt;
        }
        const processed = await materializeDesktopEvent(record, pdv, host);
        if (processed) {
          record.status = 'processed';
          record.error = '';
          await record.save();
        }
      }
      const receipt = { eventId, accepted: true, replayed, status: record.status };
      // Return the authoritative allocation even when this is a replay after a lost ACK.
      if (record.status === 'processed' && record.type === 'exchange.finalized' &&
          record.payload?.outcome === 'credit' && record.payload.creditReservationVersion === 1) {
        const holds = require('../services/desktopCreditHolds');
        const user = await User.findById(record.payload.customerId).select(holds.select).lean();
        if (user) receipt.credit = {id:String(user._id),pendingAmount:user.valorPendente,
          updatedAt:user.updatedAt,hold:holds.snapshot(user,host)};
      }
      results.push(receipt);
    } catch (error) {
      await PdvDesktopEvent.updateOne({ pdv: host.pdv, eventId, status: { $ne: 'processed' } }, { $set: { status: 'failed', error: error?.message || 'Falha ao processar evento.' } }).catch(() => {});
      results.push({
        eventId,
        accepted: false,
        code: error?.code || 'DESKTOP_EVENT_FAILED',
        disposition: error?.disposition || 'retryable',
        retryable: error?.retryable !== false,
        error: error?.message || 'Falha ao registrar evento.',
      });
    }
  }
  return res.json({ results });
});

router.get('/pdvs/:id/conversion-check', ...adminOnly, async (req, res) => {
  const pdv = await Pdv.findById(req.params.id).lean();
  if (!pdv) return res.status(404).json({ message: 'PDV não encontrado.' });
  const checklist = await buildChecklist(req, pdv);
  return res.json({ ok: checklist.ok, checks: checklist.checks });
});

router.post('/pdvs/:id/convert', ...adminOnly, async (req, res) => {
  const pdv = await Pdv.findById(req.params.id);
  if (!pdv) return res.status(404).json({ message: 'PDV não encontrado.' });
  if (pdv.tipoUso === 'executavel' && pdv.desktop?.status === 'ativo') {
    return res.json({ ok: true, pdv, replayed: true });
  }
  const checklist = await buildChecklist(req, pdv.toObject());
  if (!checklist.ok) return res.status(409).json({ message: 'O PDV ainda não pode ser convertido.', checks: checklist.checks });
  const snapshot = pdv.toObject();
  const stateSnapshot = checklist.state || null;
  await PdvConversionBackup.create({ pdv: pdv._id, empresa: pdv.empresa, reason: 'convert', snapshot, stateSnapshot, createdBy: req.user?.email || req.user?.id || '', checksum: snapshotChecksum(snapshot, stateSnapshot) });
  const isNewDesktopActivation = pdv.tipoUso === 'executavel';
  pdv.tipoUso = 'executavel';
  pdv.modoTerminais = ['exclusivo', 'espelhado'].includes(req.body?.modoTerminais) ? req.body.modoTerminais : 'exclusivo';
  pdv.configuracoesFiscal.tipoEmissaoPadrao = req.body?.tipoEmissao === 'matricial' ? 'matricial' : 'fiscal';
  pdv.desktop.status = 'ativo';
  pdv.desktop.conversionAt = new Date();
  pdv.desktop.conversionBy = req.user?.email || req.user?.id || '';
  pdv.desktop.hostId = checklist.activeHost._id;
  await pdv.save();
  return res.json({ ok: true, pdv, activated: isNewDesktopActivation });
});

router.post('/pdvs/:id/copy-settings', ...adminOnly, async (req, res) => {
  const source = await Pdv.findById(req.params.id).lean();
  if (!source) return res.status(404).json({ message: 'PDV de origem não encontrado.' });
  const codigo = clean(req.body?.codigo);
  const nome = clean(req.body?.nome);
  if (!codigo || !nome) return res.status(400).json({ message: 'Informe o código e o nome do novo PDV.' });
  const duplicate = await Pdv.exists({ codigo });
  if (duplicate) return res.status(409).json({ message: 'Já existe um PDV com este código.' });
  const copy = await Pdv.create({
    codigo,
    nome,
    apelido: clean(req.body?.apelido) || nome,
    ativo: true,
    tipoUso: 'executavel',
    modoTerminais: source.modoTerminais || 'exclusivo',
    empresa: source.empresa,
    empresaEmitenteFiscal: source.empresaEmitenteFiscal || source.empresa,
    serieNfe: '',
    serieNfce: '',
    numeroNfeInicial: null,
    numeroNfceInicial: null,
    numeroNfeAtual: null,
    numeroNfceAtual: null,
    ambientesHabilitados: source.ambientesHabilitados,
    ambientePadrao: source.ambientePadrao,
    sincronizacaoAutomatica: source.sincronizacaoAutomatica,
    permitirModoOffline: true,
    mostrarParaFuncionarios: source.mostrarParaFuncionarios,
    limiteOffline: source.limiteOffline,
    observacoes: `Configurações copiadas do PDV ${source.codigo}.`,
    configuracoesImpressao: source.configuracoesImpressao,
    configuracoesVenda: source.configuracoesVenda,
    configuracoesFiscal: source.configuracoesFiscal,
    configuracoesEstoque: source.configuracoesEstoque,
    configuracoesFinanceiro: source.configuracoesFinanceiro,
    criadoPor: req.user?.email || req.user?.id || '',
    atualizadoPor: req.user?.email || req.user?.id || '',
    desktop: { status: 'configurando' },
  });
  return res.status(201).json({ ok: true, pdv: copy });
});

router.post('/pdvs/:id/revert', ...adminOnly, async (req, res) => {
  const pdv = await Pdv.findById(req.params.id);
  if (!pdv) return res.status(404).json({ message: 'PDV não encontrado.' });
  const [state, host, cloudPending] = await Promise.all([
    PdvState.findOne({ pdv: pdv._id }).lean(),
    PdvDesktopHost.findOne({ pdv: pdv._id, status: 'active' }),
    PdvDesktopEvent.countDocuments({ pdv: pdv._id, status: { $in: ['accepted', 'failed'] } }),
  ]);
  if (state?.caixaAberto || Number(host?.pendingEvents || 0) > 0 || Number(host?.pendingFiscal || 0) > 0 || cloudPending > 0) {
    return res.status(409).json({ message: 'Feche o caixa e zere as filas antes de reverter.' });
  }
  const snapshot = pdv.toObject();
  await PdvConversionBackup.create({ pdv: pdv._id, empresa: pdv.empresa, reason: 'revert', snapshot, stateSnapshot: state || null, createdBy: req.user?.email || req.user?.id || '', checksum: snapshotChecksum(snapshot, state || null) });
  if (host) { host.status = 'revoked'; host.tokenHash = ''; await host.save(); }
  await PdvCodeRange.updateMany({ pdv: pdv._id, status: 'active' }, { $set: { status: 'revoked' } });
  pdv.tipoUso = 'web';
  pdv.desktop.status = 'web';
  pdv.desktop.hostId = null;
  await pdv.save();
  return res.json({ ok: true, pdv });
});

require('../services/remoteBackup').register(router, requireAuth, authenticateHost);
module.exports = router;
