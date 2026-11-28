'use strict';

const express = require('express');
const mongoose = require('mongoose');
const { randomUUID } = require('node:crypto');
const Store = require('../models/Store');
const authorizeRoles = require('../middlewares/authorizeRoles');

const router = express.Router();
const collection = () => mongoose.connection.db.collection('retaguardacampaigns');
const clip = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const digits = value => String(value || '').replace(/\D/g, '');

async function requireStore(req, res, next) {
  try {
    const store = req.params.storeId;
    const globalAccess = req.user.originalRole === 'admin_master' && req.user.adminMasterModeActive;
    if (!/^[a-f0-9]{24}$/.test(store) || (!globalAccess && !req.user.storeIds.includes(store))) {
      return res.status(403).json({ message: 'Sua conta não pode operar campanhas desta loja.' });
    }
    if (!await Store.exists({ _id: store })) return res.status(404).json({ message: 'Loja indisponível.' });
    return next();
  } catch (error) { return next(error); }
}

router.use('/:storeId', authorizeRoles('admin', 'admin_master'), requireStore);

router.get('/:storeId', async (req, res, next) => {
  try {
    const items = await collection().find({ store: req.params.storeId }).sort({ updatedAt: -1 }).limit(300).toArray();
    return res.json({ items });
  } catch (error) { return next(error); }
});

router.post('/:storeId', async (req, res, next) => {
  try {
    const title = clip(req.body?.title, 140);
    const message = clip(req.body?.message, 1800);
    const destination = digits(req.body?.destination);
    if (!title || !message || !/^[1-9]\d{9,14}$/.test(destination)) {
      return res.status(400).json({ message: 'Informe título, mensagem e telefone com código do país e DDD.' });
    }
    const item = {
      _id: randomUUID(), store: req.params.storeId, owner: req.user.id,
      title, message, destination, state: 'rascunho', updatedAt: new Date(),
    };
    await collection().insertOne(item);
    return res.status(201).json(item);
  } catch (error) { return next(error); }
});

router.delete('/:storeId/:id', async (req, res, next) => {
  try {
    const result = await collection().deleteOne({
      _id: req.params.id, store: req.params.storeId, owner: req.user.id, state: 'rascunho',
    });
    if (!result.deletedCount) return res.status(404).json({ message: 'Rascunho indisponível para exclusão.' });
    return res.json({ ok: true });
  } catch (error) { return next(error); }
});

async function claimForWhatsapp(req, res, next) {
  if (req.get('X-EoBicho-Retaguarda-Client') !== '1' || !req.body?.campaignId) return next();
  return requireStore(req, res, async () => {
    try {
      const filter = {
        _id: clip(req.body.campaignId, 36), store: req.params.storeId, owner: req.user.id, state: 'rascunho',
        destination: digits(req.body.destination), message: clip(req.body.message, 1800),
      };
      const result = await collection().updateOne(filter, { $set: { state: 'enviando', updatedAt: new Date() } });
      if (!result.matchedCount) return res.status(409).json({ message: 'Campanha já processada ou alterada. Atualize a lista.' });
      res.once('finish', () => {
        const state = res.statusCode < 300 ? 'aceito' : res.statusCode < 500 ? 'rejeitado' : 'revisar';
        void collection().updateOne({ _id: filter._id, state: 'enviando' }, { $set: { state, updatedAt: new Date() } })
          .catch(() => console.error('Retaguarda: não foi possível atualizar a situação da campanha.'));
      });
      return next();
    } catch (error) { return next(error); }
  });
}

module.exports = { router, claimForWhatsapp };
