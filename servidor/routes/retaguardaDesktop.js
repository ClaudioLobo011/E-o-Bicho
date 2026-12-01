'use strict';

const express = require('express');
const mongoose = require('mongoose');
const path = require('node:path');
const fs = require('node:fs');
const Store = require('../models/Store');
const desktop = require('./comprasDesktop');

const router = express.Router();
const employeeApp = 'eobicho-funcionarios-v1.0.1.apk';
const installer = 'https://github.com/ClaudioLobo011/E-o-Bicho/releases/download/installer-1.0.3/E-o-Bicho-1.0.3-Instalador.exe';
const idFormat = /^[a-f0-9]{24}$/i;

router.use(desktop.router);
router.use(desktop.requireCompany);
router.use('/campaigns', require('./retaguardaCampaigns').router);

function supportItems(req) {
  const items = [
    { title: 'Aplicativo de funcionários', path: '/api/retaguarda-desktop/support/employees', filename: employeeApp },
    { title: 'Instalador Windows E o Bicho', url: installer },
  ];
  if (['admin', 'admin_master'].includes(req.user.originalRole)) {
    items.push({ title: 'Aspia · suporte remoto', path: '/api/admin/downloads/aspia', filename: 'Aspia-EoBicho-Host.zip' });
  }
  return items;
}

router.get('/support', (req, res) => res.json({ items: supportItems(req) }));
router.get('/support/employees', (req, res) => {
  const filename = path.resolve(__dirname, '../../public/downloads', employeeApp);
  if (!fs.existsSync(filename)) return res.status(404).json({ message: 'Aplicativo de funcionários indisponível neste servidor.' });
  return res.download(filename, employeeApp);
});

const boundedString = (value, size) => typeof value === 'string' ? value.slice(0, size) : '';
function normalizeDraft(draft) {
  if (draft === null) return null;
  if (!draft || typeof draft !== 'object' || !Array.isArray(draft.itens) || draft.itens.length > 1000) {
    throw new Error('Rascunho inválido ou com mais de 1.000 itens.');
  }
  const itens = draft.itens.map(item => {
    const quantidade = item?.quantidade;
    const valorUnitario = item?.valorUnitario;
    if (!Number.isFinite(quantidade) || quantidade < 1 || !Number.isFinite(valorUnitario) || valorUnitario < 0) {
      throw new Error('Cada item exige quantidade e valor unitário válidos.');
    }
    return {
      codbarras: boundedString(item.codbarras, 100), produto: boundedString(item.produto, 300),
      quantidade, valorUnitario,
    };
  });
  return {
    numero: boundedString(draft.numero, 80), cliente: boundedString(draft.cliente, 200),
    whatsapp: boundedString(draft.whatsapp, 80), data: boundedString(draft.data, 10),
    status: boundedString(draft.status, 40), desconto: Number.isFinite(draft.desconto) ? draft.desconto : 0,
    observacoes: boundedString(draft.observacoes, 4000), itens,
  };
}

const wrap = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
const openOrder = wrap(async (req, res, next) => {
  const storeId = req.params.storeId.toLowerCase();
  if (!idFormat.test(storeId)) return res.status(400).json({ message: 'Loja inválida.' });
  const globalAccess = req.user.originalRole === 'admin_master' && req.user.adminMasterModeActive;
  if (!globalAccess && !req.user.storeIds.includes(storeId)) {
    return res.status(403).json({ message: 'Sua conta não pode acessar o rascunho desta loja.' });
  }
  if (!await Store.exists({ _id: storeId })) return res.status(404).json({ message: 'Loja indisponível.' });
  req.orderDraftKey = `${req.user.id}:${storeId}`;
  next();
});
const collection = () => mongoose.connection.db.collection('retaguardaorderdrafts');

router.get('/orders/:storeId', openOrder, wrap(async (req, res) => {
  const stored = await collection().findOne({ _id: req.orderDraftKey });
  res.json({ revision: stored?.revision ?? 0, draft: stored?.draft ?? null });
}));

router.put('/orders/:storeId', openOrder, wrap(async (req, res) => {
  const { revision } = req.body || {};
  if (!Number.isSafeInteger(revision) || revision < 0) return res.status(400).json({ message: 'Versão do rascunho inválida.' });
  let draft;
  try { draft = normalizeDraft(req.body.draft); }
  catch (error) { return res.status(400).json({ message: error.message }); }
  const record = { revision: revision + 1, draft, updatedAt: new Date() };
  const conflict = () => res.status(409).json({ message: 'Este rascunho foi alterado em outra janela. Reabra o pedido antes de salvar.' });
  if (revision === 0) {
    try { await collection().insertOne({ _id: req.orderDraftKey, ...record }); }
    catch (error) {
      if (error.code === 11000) return conflict();
      throw error;
    }
  } else {
    const result = await collection().updateOne({ _id: req.orderDraftKey, revision }, { $set: record });
    if (!result.matchedCount) return conflict();
  }
  return res.json({ revision: record.revision, draft });
}));

function protectRetaguardaOperations(req, res, next) {
  if (req.get('X-EoBicho-Retaguarda-Client') !== '1') return next();
  return desktop.requireCompany(req, res, next);
}

module.exports = { router, protectRetaguardaOperations };
