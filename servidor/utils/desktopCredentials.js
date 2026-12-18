'use strict';

const { createHmac, randomBytes, timingSafeEqual } = require('node:crypto');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const localRoster = require('../services/localOperatorRoster');
const User = require('../models/User');
const bcrypt = require('bcryptjs');
const { phoneLookupQuery } = require('./customerIdentity');
const { canEmployeeLogIn } = require('./employeeSituation');

const roles = new Set(['funcionario', 'franqueado', 'franqueador', 'admin']);
const windowMs = 15 * 60 * 1000;
const attempts = mongoose.model('DesktopLoginAttempt', new mongoose.Schema({
  _id: String,
  count: Number,
  expiresAt: { type: Date, expires: 0 },
}, { versionKey: false }));

function username(value) {
  const label = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  if (!/^[\p{L}][\p{L}\p{N} ._-]{1,59}$/u.test(label)) return null;
  const key = label.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  return { label, key };
}

function validPin(value) {
  return typeof value === 'string' && /^\d{6}$/.test(value);
}

function keyed(scope, value, secret = process.env.DESKTOP_CREDENTIAL_SECRET || process.env.JWT_SECRET) {
  return createHmac('sha256', secret)
    .update(scope + '\0' + value).digest('hex');
}

function credentialFields({ label, key }, pin) {
  const nonce = randomBytes(16).toString('hex');
  return { desktopUsername: label, desktopOfflinePin: localRoster.pinFields(pin), desktopUsernameKey: key, desktopPinHash: nonce + ':' + keyed('pin', nonce + ':' + pin) };
}

function isActive(user) {
  return Boolean(user && roles.has(user.role) && !user.masterIdentity && canEmployeeLogIn(user));
}

async function increment(bucket, maximum) {
  const start = Math.floor(Date.now() / windowMs) * windowMs;
  const id = start + ':' + bucket;
  const updates = { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date(start + 2 * windowMs) } };
  const options = { new: true, upsert: true, setDefaultsOnInsert: false };
  let row;
  try {
    row = await attempts.findByIdAndUpdate(id, updates, options).lean();
  } catch (error) {
    if (error.code !== 11000) throw error;
    row = await attempts.findByIdAndUpdate(id, updates, { ...options, upsert: false }).lean();
  }
  return row && row.count <= maximum;
}

function verifyPin(user,pin,secret) {
  if(!validPin(pin)||!user?.desktopPinHash)return false;
  const [nonce,hash]=user.desktopPinHash.split(':');
  if(!/^[a-f0-9]{32}$/.test(nonce||'')||!/^[a-f0-9]{64}$/.test(hash||''))return false;
  return timingSafeEqual(Buffer.from(hash,'hex'),Buffer.from(keyed('pin',nonce+':'+pin,secret),'hex'));
}
async function authenticate(identifier, pin, source) {
  const login = username(identifier);
  if (!login || !validPin(pin)) return { user: null };
  if (!await increment('source:' + keyed('limit', source || 'local'), 180)) return { limited: true };
  const user = await User.findOne({ desktopUsernameKey: login.key })
    .select('+desktopPinHash +desktopOfflinePin +desktopUsernameKey _id role grupos nomeCompleto nomeContato razaoSocial email cpf cnpj empresaPrincipal empresaContratual empresas situacao dataDemissao webAccountStatus masterIdentity').lean();
  if (!isActive(user) || !user.desktopPinHash) return { user: null };
  const accountBucket = 'account:' + user._id;
  if (!await increment(accountBucket, 6)) return { limited: true };
  const [nonce, hash] = user.desktopPinHash.split(':');
  if (!/^[a-f0-9]{64}$/.test(hash || '')) return { user: null };
  const correct = timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(keyed('pin', nonce + ':' + pin), 'hex'));
  if (correct) {
    const currentWindow = Math.floor(Date.now() / windowMs) * windowMs;
    await attempts.deleteOne({ _id: currentWindow + ':' + accountBucket });
  }
  if (correct) await localRoster.migratePin(User,user,pin);
  return { user: correct ? user : null };
}

async function authenticateOperationalMaster(user, password, source, { allowPin = false, pinSecret } = {}) {
  if (!isOperationalMaster(user)) return { user: null };
  if (!await increment('source:' + keyed('limit', source || 'local'), 180)) return { limited: true };
  if (!await increment('operational-master:' + user._id, 6)) return { limited: true };
  const matchedPin = allowPin && verifyPin(user, password, pinSecret);
  const verified = matchedPin
    || (typeof user.senha === 'string' && /^\$2[aby]\$/.test(user.senha) && await bcrypt.compare(password, user.senha));
  if (!verified) return { user: null };
  const currentWindow = Math.floor(Date.now() / windowMs) * windowMs;
  await attempts.deleteOne({ _id: currentWindow + ':operational-master:' + user._id });
  if (matchedPin) await localRoster.migratePin(User,user,password);
  // No company-admin groups or master identity may cross into this session.
  return { user: { _id: user._id, nomeCompleto: user.nomeCompleto, email: user.email, role: 'funcionario' } };
}

function isOperationalMaster(user) {
  return Boolean(user && user.role === 'admin_master' && !user.masterIdentity && canEmployeeLogIn(user));
}

async function desktopPasswordAccount(identifier) {
  const normalized = String(identifier || '').trim();
  const short = username(normalized);
  const fields = '+desktopPinHash +desktopUsernameKey _id role nomeCompleto nomeContato razaoSocial email senha empresaPrincipal empresaContratual empresas situacao dataDemissao webAccountStatus masterIdentity';
  if (short) return User.findOne({ desktopUsernameKey: short.key }).select(fields).lean();
  if (normalized.includes('@')) return User.findOne({ email: normalized.toLowerCase() }).select(fields).lean();
  if (!/^[+\d.()/\s-]+$/.test(normalized)) return null;
  const digits = normalized.replace(/\D/g, '');
  const alternatives = [];
  if (digits.length === 11) alternatives.push({ cpf: { $in: [digits, normalized, digits.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4')] } });
  if (digits.length === 14) alternatives.push({ cnpj: { $in: [digits, normalized, digits.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5')] } });
  alternatives.push(...(phoneLookupQuery(normalized)?.$or || []));
  if (!alternatives.length) return null;
  const matches = await User.find({ $or: alternatives }).select(fields).limit(2).lean();
  return matches.length === 1 ? matches[0] : null;
}

async function authenticateEmployeePassword(user, password, source) {
  if (!isActive(user) || !/^\$2[aby]\$/.test(user.senha || '')) return { user: null };
  if (!await increment('source:' + keyed('limit', source || 'local'), 180)) return { limited: true };
  const bucket = 'desktop-password:' + user._id;
  if (!await increment(bucket, 6)) return { limited: true };
  if (!await bcrypt.compare(password, user.senha)) return { user: null };
  await attempts.deleteOne({ _id: Math.floor(Date.now() / windowMs) * windowMs + ':' + bucket });
  return { user };
}

function passwordSessionVersion(user) {
  return keyed('desktop-password-session', JSON.stringify([user.senha || '', user.desktopPinHash || '', user.desktopUsernameKey || '', user.role]));
}

function signPassword(user, app, tenant, { operational = false } = {}) {
  if (operational ? !isOperationalMaster(user) : !isActive(user)) throw new Error('Cadastro de executável inválido.');
  return jwt.sign({ id: String(user._id), login: operational ? 'operational' : 'password', version: passwordSessionVersion(user) },
    keyed('authorization', 'desktop'), { algorithm: 'HS256', issuer: 'eobicho-desktop', audience: app + ':' + tenant });
}

function sign(user, app, tenant) {
  return jwt.sign({
    id: String(user._id),
    version: keyed('session-version', user.desktopPinHash + ':' + user.desktopUsernameKey),
  }, keyed('authorization', 'desktop'), { algorithm: 'HS256', issuer: 'eobicho-desktop', audience: app + ':' + tenant });
}

async function signMaster(user,app,tenant){
  if(user.role!=='admin_master')throw new Error('Conta administrativa inválida.');
  const current=await User.findById(user._id).select('+desktopPinHash +desktopUsernameKey senha role dataDemissao situacao webAccountStatus').lean();
  if(!current||current.role!=='admin_master'||!canEmployeeLogIn(current))throw new Error('Conta administrativa inválida.');
  return jwt.sign({id:String(user._id),master:true,version:passwordSessionVersion(current)},keyed('authorization','desktop'),{algorithm:'HS256',issuer:'eobicho-desktop',audience:app+':'+tenant});
}
async function verify(token, app, tenant) {
  const claims = jwt.verify(token, keyed('authorization', 'desktop'), {
    algorithms: ['HS256'], issuer: 'eobicho-desktop', audience: app + ':' + tenant,
  });
  const user = await User.findById(claims.id)
    .select('+desktopPinHash +desktopUsernameKey senha email role empresaPrincipal empresaContratual empresas masterIdentity dataDemissao situacao webAccountStatus').lean();
  if (claims.login === 'operational' || claims.login === 'password') {
    const operational = claims.login === 'operational';
    if ((operational ? !isOperationalMaster(user) : !isActive(user)) || claims.version !== passwordSessionVersion(user)) {
      throw new Error('Sessão de executável revogada.');
    }
    return {
      ...claims,
      ...(operational ? { email: user.email, storeIds: [user.empresaPrincipal, user.empresaContratual, ...(Array.isArray(user.empresas) ? user.empresas : [])].filter(Boolean).map(String) } : {}),
    };
  }
  if(claims.master===true){
    if(!user||user.role!=='admin_master'||!canEmployeeLogIn(user)||(claims.version!==undefined&&claims.version!==passwordSessionVersion(user)))throw new Error('Sessão administrativa revogada.');
    return claims;
  }
  if (!isActive(user) || !user.desktopPinHash || !user.desktopUsernameKey
      || claims.version !== keyed('session-version', user.desktopPinHash + ':' + user.desktopUsernameKey)) {
    throw new Error('Sessão de executável revogada.');
  }
  return claims;
}

async function ensureIndexes() {
  await Promise.all([
    User.collection.createIndex({ desktopUsernameKey: 1 }, { unique: true, sparse: true }),
    attempts.init(),
  ]);
}

module.exports = { username, validPin, credentialFields, verifyPin, authenticate, authenticateOperationalMaster,
  desktopPasswordAccount, authenticateEmployeePassword, sign, signPassword, signMaster, verify, ensureIndexes };
