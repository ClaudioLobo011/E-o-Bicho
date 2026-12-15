'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { commissionPaymentCoverage } = require('../../../scripts/common/commission-payment-coverage');

const source = 'club';
const at = day => `2026-12-${day}T12:00:00.000Z`;
const ref = (day, id = source) => `${id}:occurrence:${at(day)}`;
const bath = { serviceId: 'bath', amount: 50 };
const saleLine = (day, id = source) => ({
  type: 'service', appointmentId: ref(day,id), serviceId: 'bath', quantity: 1, baseUnitPrice: 50,
});

test('a fully paid package covers moved appointments, including a different day', () => {
  const receipt = { appointmentIds: [ref('01'),ref('08'),ref('15')], items: ['01','08','15'].map(day => saleLine(day)) };
  const covers = commissionPaymentCoverage([source], [bath,bath,bath], receipt);
  assert.equal(covers({ at:at('11') }), true);
  assert.equal(covers({ at:'2026-12-15T12:30:00.000Z' }), true);
});

test('partial payment, differently priced service and another package are not transferable', () => {
  const receipt = { appointmentIds: [ref('01'),ref('08','other')], items: [saleLine('01'),saleLine('08','other')] };
  const covers = commissionPaymentCoverage([source], [bath,bath], receipt);
  assert.equal(covers({ at:at('01') }), true);
  assert.equal(covers({ at:at('11') }), false);
  assert.equal(commissionPaymentCoverage([source], [{ ...bath, amount:65 }], receipt)({at:at('11')}), false);
  assert.equal(commissionPaymentCoverage(['unpaid'], [bath], receipt)({at:at('11')}), false);
});

test('a specific billed item stays paid after rescheduling without paying the rest', () => {
  const receipt = { appointmentIds: [ref('01')], items: [{ ...saleLine('01'), appointmentItemId:'stable' }] };
  const covers = commissionPaymentCoverage([source], [bath,bath], receipt);
  assert.equal(covers({ itemId:'stable', at:at('11') }), true);
  assert.equal(covers({ itemId:'unpaid', at:at('11') }), false);
});
