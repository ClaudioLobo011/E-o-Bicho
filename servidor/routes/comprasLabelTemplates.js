'use strict';

const express = require('express');
const mongoose = require('mongoose');
const Setting = require('../models/Setting');
const { effectiveDesktopRules } = require('./adminScreenSecurity');

const router = express.Router();
const editor = '/pages/admin/admin-compras-tipos-etiqueta.html';
const print = '/pages/admin/admin-compras-impressao-etiquetas.html';
const kinds = new Set(['nome','venda','barcode','codbarras','cod','marca','unidade','referencia','text']);
const range = (n, min, max) => Number.isFinite(n) && n >= min && n <= max;

// The database is selected by the validated Compras binding, never by the request body.
const Template = mongoose.model('ComprasLabelTemplate', new mongoose.Schema({
  _id: Number,
  key: { type: String, unique: true, required: true },
  version: { type: Number, required: true },
  layout: { type: mongoose.Schema.Types.Mixed, required: true },
}, { versionKey: false, timestamps: true }));
const present = record => ({ ...record.layout, code: String(record._id), version: record.version });

function parseLayout(data) {
  const { name, width, height, columns, rows, gapX, gapY, marginX, marginY, fields } = data || {};
  if (typeof name !== 'string' || !name.trim() || name.length > 80 ||
      ![width, height].every(n => range(n, 10, 300)) ||
      ![gapX, gapY, marginX, marginY].every(n => range(n, 0, 100)) ||
      ![columns, rows].every(n => Number.isInteger(n) && range(n, 1, 20)) ||
      2*marginX + columns*width + (columns-1)*gapX > 330 ||
      2*marginY + rows*height + (rows-1)*gapY > 500 ||
      !Array.isArray(fields) || !range(fields.length, 1, 24)) return null;
  const layout = { name: name.trim(), width, height, columns, rows, gapX, gapY, marginX, marginY, fields: [] };
  for (const field of fields) {
    const { kind, x, y, w, h, size, align, bold, text } = field || {};
    if (!kinds.has(kind) || !range(x, 0, width) || !range(y, 0, height) ||
        !range(w, 1, width-x+0.0001) || !range(h, 1, height-y+0.0001) ||
        !range(size, 4, 72) || !['left','center','right'].includes(align) ||
        typeof bold !== 'boolean' || (kind === 'text' &&
          (typeof text !== 'string' || !text.trim() || text.length > 100))) return null;
    layout.fields.push({ kind, x, y, w, h, size, align, bold, text: kind === 'text' ? text : '' });
  }
  return layout;
}

router.use(async (req, res, next) => {
  try {
    const rules = await effectiveDesktopRules(req);
    const available = page => !rules[page]?.hide && !rules[page]?.block;
    if (!available(editor) && !(req.method === 'GET' && available(print))) {
      return res.status(403).json({ message: 'Acesso indisponível para este usuário.' });
    }
    next();
  } catch (error) { next(error); }
});

router.get('/', async (_req, res, next) => {
  try {
    const records = await Template.find().sort({ _id: 1 }).lean();
    res.json({ items: records.map(present) });
  } catch (error) { next(error); }
});

async function save(req, res, next) {
  try {
    const create = req.method === 'POST';
    const remove = req.method === 'DELETE';
    const layout = !remove && parseLayout(req.body);
    if ((!remove && !layout) || (!create && (!/^[1-9]\d{0,11}$/.test(req.params.code) ||
        !Number.isSafeInteger(req.body?.version) || req.body.version < 1))) {
      return res.status(400).json({ message: 'Confira o modelo e os limites dos campos da etiqueta.' });
    }
    const key = !remove && layout.name.normalize('NFC').toLowerCase();
    if (create) {
      const counter = await Setting.findOneAndUpdate({ key: 'compras_label_sequence' },
        { $inc: { value: 1 } }, { upsert: true, new: true }).lean();
      const item = await Template.create({ _id: counter.value, layout, key, version: 1 });
      return res.status(201).json({ item: present(item) });
    }
    const match = { _id: Number(req.params.code), version: req.body.version };
    const item = remove ? await Template.findOneAndDelete(match).lean()
      : await Template.findOneAndUpdate(match, { $set: { key, layout }, $inc: { version: 1 } }, { new: true }).lean();
    if (!item) return res.status(409).json({ message: 'Modelo alterado ou excluído. Reabra a tela para atualizar.' });
    res.json(remove ? { ok: true } : { item: present(item) });
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ message: 'Já existe um modelo com este nome.' });
    next(error);
  }
}

router.post('/', save);
router.put('/:code', save);
router.delete('/:code', save);
module.exports = router;
