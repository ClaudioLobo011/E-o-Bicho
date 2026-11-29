'use strict';

const { createHmac, randomBytes, timingSafeEqual } = require('node:crypto');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const User = require('../models/User');

const roles = new Set(['funcionario', 'franqueado', 'franqueador', 'admin', 'admin_master']);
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

function keyed(scope, value) {
  return createHmac('sha256', process.env.DESKTOP_CREDENTIAL_SECRET || process.env.JWT_SECRET)
    .update(scope + '\0' + value).digest('hex');
}

function credentialFields({ label, key }, pin) {
  const nonce = randomBytes(16).toString('hex');
  return { desktopUsername: label, desktopUsernameKey: key, desktopPinHash: nonce + ':' + keyed('pin', nonce + ':' + pin) };
}

function isActive(user) {
  return Boolean(user && roles.has(user.role) && !user.masterIdentity && !user.dataDemissao
    && user.webAccountStatus !== 'blocked'
    && !['inativo', 'bloqueado', 'demitido', 'desligado'].includes(String(user.situacao || '').toLowerCase()));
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

async function authenticate(identifier, pin, source) {
  const login = username(identifier);
  if (!login || !validPin(pin)) return { user: null };
  if (!await increment('source:' + keyed('limit', source || 'local'), 180)) return { limited: true };
  const user = await User.findOne({ desktopUsernameKey: login.key })
    .select('+desktopPinHash +desktopUsernameKey _id role grupos nomeCompleto nomeContato razaoSocial email cpf cnpj empresaPrincipal empresaContratual empresas situacao dataDemissao webAccountStatus masterIdentity').lean();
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
  return { user: correct ? user : null };
}

function sign(user, app, tenant) {
  return jwt.sign({
    id: String(user._id),
    version: keyed('session-version', user.desktopPinHash + ':' + user.desktopUsernameKey),
  }, keyed('authorization', 'desktop'), { algorithm: 'HS256', issuer: 'eobicho-desktop', audience: app + ':' + tenant, expiresIn: '12h' });
}

async function verify(token, app, tenant) {
  const claims = jwt.verify(token, keyed('authorization', 'desktop'), {
    algorithms: ['HS256'], issuer: 'eobicho-desktop', audience: app + ':' + tenant,
  });
  const user = await User.findById(claims.id)
    .select('+desktopPinHash +desktopUsernameKey role masterIdentity dataDemissao situacao webAccountStatus').lean();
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

module.exports = { username, validPin, credentialFields, authenticate, sign, verify, ensureIndexes };
