'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const service = require('../petCatalog');
const source = require('../../../data/racas.json');

test('preserva tipos, raças e portes registrados no catálogo anterior', () => {
  const catalog = service.initialCatalog();
  assert.equal(catalog.types.length, 8);
  for (const { id } of catalog.types) {
    const legacy = source[id];
    const rows = catalog.breeds.filter(row => row.type === id);
    if (Array.isArray(legacy)) {
      assert.deepEqual(rows.map(row => row.name), [...new Set(legacy)]);
    } else {
      for (const [size, names] of Object.entries(legacy.portes)) {
        assert.deepEqual(rows.filter(row => row.size === size).map(row => row.name), [...new Set(names)]);
      }
      assert.ok(legacy.all.every(name => rows.some(row => row.name === name)));
    }
  }
});

test('cada banco recebe a carga inicial uma vez e mantém alterações independentes', { timeout: 90000 }, async t => {
  const mongo = await MongoMemoryServer.create({ instance: { launchTimeout: 35000 } });
  t.after(async () => { await mongoose.disconnect(); await mongo.stop(); });
  const connect = async dbName => { await mongoose.disconnect(); await mongoose.connect(mongo.getUri(), { dbName }); };
  await connect('empresa_a');
  const [first, second] = await Promise.all([service.load(), service.load()]);
  assert.deepEqual(first, second);
  const withType = await service.save('types', { name: 'Coelho' });
  const type = withType.types.find(row => row.name === 'Coelho');
  assert.ok(type);
  const [one, two] = await Promise.all([
    service.save('breeds', { name: 'Holandês', type: type.id, size: 'pequeno' }),
    service.save('breeds', { name: 'Angorá Inglês', type: type.id, size: 'medio' }),
  ]);
  assert.equal(Math.max(one.revision, two.revision), withType.revision + 2);
  const updated = await service.load();
  const breed = updated.breeds.find(row => row.name === 'Holandês');
  assert.ok(breed);
  await assert.rejects(service.save('breeds', { name: 'holandes', type: type.id, size: 'pequeno' }), { status: 409 });
  await assert.rejects(service.save('breeds', { name: 'Sem porte', type: type.id }), { status: 400 });
  const renamed = await service.save('types', { name: 'Coelhos' }, type.code);
  assert.equal(renamed.types.find(row => row.name === 'Coelhos').id, type.id);
  await connect('empresa_b');
  const separate = await service.load();
  assert.deepEqual(separate, first);
  await connect('empresa_a');
  assert.deepEqual(await service.load(), renamed);
});
