'use strict';

const Setting = require('../models/Setting');
const legacy = require('../../data/racas.json');

const key = 'pet_catalog_v1';
const sizes = { mini: 'Mini', pequeno: 'Pequeno', medio: 'Médio', grande: 'Grande', gigante: 'Gigante' };
const labels = { cachorro: 'Cachorro', gato: 'Gato', passaro: 'Pássaro', peixe: 'Peixe', roedor: 'Roedor',
  lagarto: 'Lagarto', tartaruga: 'Tartaruga', exotico: 'Exótico' };
const normalize = value => String(value ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').trim().toLowerCase().replace(/\s+/g, ' ');

function initialCatalog(source = legacy) {
  const types = Object.entries(labels).map(([id, name], index) => ({ code: index + 1, id, name }));
  const breeds = [];
  const identifiers = new Set();
  function add(type, name, size = '') {
    const unique = JSON.stringify([type, normalize(name), size]);
    if (!name || identifiers.has(unique)) return;
    identifiers.add(unique);
    breeds.push({ code: breeds.length + 1, name, type, size });
  }
  for (const { id } of types) {
    const entries = source[id];
    if (Array.isArray(entries)) {
      for (const name of entries) add(id, name);
    } else if (entries) {
      const known = new Set();
      for (const size of Object.keys(sizes)) {
        for (const name of entries.portes?.[size] || []) {
          add(id, name, size);
          known.add(normalize(name));
        }
      }
      for (const name of entries.all || []) {
        if (!known.has(normalize(name))) add(id, name, entries.map?.[normalize(name)] || '');
      }
    }
  }
  return { revision: 1, types, breeds };
}

async function load() {
  const existing = await Setting.findOne({ key }).lean();
  if (existing) return existing.value;
  try {
    const created = await Setting.findOneAndUpdate({ key }, { $setOnInsert: { value: initialCatalog() } },
      { upsert: true, new: true }).lean();
    return created.value;
  } catch (error) {
    if (error.code !== 11000) throw error;
    return (await Setting.findOne({ key }).lean()).value;
  }
}

const invalid = (message, status = 400) => Object.assign(new Error(message), { status });

function edit(catalog, kind, input, code) {
  const name = typeof input.name === 'string' ? input.name.trim().replace(/\s+/g, ' ') : '';
  if (!name || name.length > 120) throw invalid('Informe um nome de até 120 caracteres.');
  const rows = catalog[kind];
  const current = code === undefined ? null : rows.find(row => row.code === code);
  if (code !== undefined && !current) throw invalid('Código não encontrado.', 404);
  const next = current?.code ?? (Math.max(0, ...rows.map(row => row.code)) + 1);
  let record;
  if (kind === 'types') {
    if (rows.some(row => row !== current && normalize(row.name) === normalize(name))) throw invalid('Já existe um tipo com esse nome.', 409);
    const slug = normalize(name).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);
    const id = !slug || slug === 'todos' || slug.startsWith('tipo-') || rows.some(row => row.id === slug) ? `tipo-${next}` : slug;
    record = { code: next, id: current?.id || id, name };
  } else {
    const { type, size = '' } = input;
    if (!catalog.types.some(row => row.id === type)) throw invalid('Selecione um tipo cadastrado.');
    if (size !== '' && !Object.hasOwn(sizes, size)) throw invalid('Selecione um porte válido.');
    if ((!current || current.size) && !size) throw invalid('Selecione o porte da raça.');
    if (rows.some(row => row !== current && row.type === type && row.size === size && normalize(row.name) === normalize(name))) {
      throw invalid('Já existe uma raça com esse nome, tipo e porte.', 409);
    }
    record = { code: next, name, type, size };
  }
  return { ...catalog, revision: catalog.revision + 1,
    [kind]: current ? rows.map(row => row === current ? record : row) : [...rows, record] };
}

async function save(kind, input, code) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const catalog = await load();
    const next = edit(catalog, kind, input || {}, code);
    const result = await Setting.updateOne({ key, 'value.revision': catalog.revision }, { $set: { value: next } });
    if (result.modifiedCount === 1) return next;
  }
  throw invalid('O catálogo foi alterado em outra sessão. Atualize a lista e tente de novo.', 409);
}

module.exports = { load, save, sizes, initialCatalog, edit };
