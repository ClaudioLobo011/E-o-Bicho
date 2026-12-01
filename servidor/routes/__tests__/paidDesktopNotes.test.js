const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../pdvDesktop.js'), 'utf8');
const code = source.slice(source.indexOf('function validatePaidDesktopAppointmentChanges('), source.indexOf('async function materializeDesktopAppointmentEvent('));
test('observação individual permanece editável após faturamento sem liberar campos financeiros', () => {
  const ctx = vm.createContext({ clean: value => String(value || '').trim() });
  vm.runInContext(code, ctx);
  const appointment = { pago: true, codigoVenda: 'PDV004-123', cliente: 'c', pet: 'p', observacoes: '',
    itens: [{ servico: 'bath', valor: 50, observacao: 'Antes' }], clinicalProducts: [] };
  const changed = { ...appointment, itens: [{ ...appointment.itens[0], observacao: 'Depois' }] };
  assert.doesNotThrow(() => ctx.validatePaidDesktopAppointmentChanges(appointment, changed));
  for (const values of [{ ...changed, cliente: 'other' }, { ...changed, pet: 'other' },
    { ...changed, itens: [{ ...changed.itens[0], valor: 1 }] },
    { ...changed, itens: [{ ...changed.itens[0], servico: 'other' }] }]) {
    assert.throws(() => ctx.validatePaidDesktopAppointmentChanges(appointment, values), /faturado/);
  }
});
