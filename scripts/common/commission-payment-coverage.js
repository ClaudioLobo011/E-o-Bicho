'use strict';

const str = value => String(value ?? '').trim();
function signature(serviceId, amount) {
  if (!str(serviceId) || amount == null || !Number.isFinite(Number(amount))) return '';
  return JSON.stringify([str(serviceId), Math.round(Number(amount) * 100)]);
}

// A schedule key changes when a paid package session is moved. For old receipts
// without stable item IDs, only use the package as proof if its complete service
// multiset still agrees with the billed service lines for this exact appointment.
function commissionPaymentCoverage(aliases, currentItems, receipt = {}) {
  const ids = new Set(aliases.filter(Boolean).map(str));
  const explicitRefs = new Set([receipt.appointmentId, ...(Array.isArray(receipt.appointmentIds) ? receipt.appointmentIds : [])].map(str));
  const parentPaid = [...ids].some(id => explicitRefs.has(id));
  const lines = (Array.isArray(receipt.items) ? receipt.items : []).filter(line => {
    const ref = str(line.appointmentId);
    return (line.itemType || line.type) === 'service' && ids.has(ref.split(':occurrence:')[0]);
  });
  const stableIds = new Set(lines.map(line => str(line.appointmentItemId)).filter(Boolean));
  const current = new Map(), billed = new Map();
  let complete = currentItems.length > 0 && lines.length > 0;
  const add = (map, key, quantity) => {
    if (!key || !Number.isSafeInteger(quantity) || quantity < 1) { complete = false; return; }
    map.set(key, (map.get(key) || 0) + quantity);
  };
  for (const item of currentItems) add(current, signature(item.serviceId, item.amount), 1);
  for (const line of lines) {
    const ref = str(line.appointmentId);
    if (!ref.includes(':occurrence:') || !explicitRefs.has(ref)) complete = false;
    add(billed, signature(line.serviceId, line.baseUnitPrice ?? line.unitPrice), Number(line.quantity ?? 1));
  }
  complete &&= current.size === billed.size && [...current].every(([key, quantity]) => billed.get(key) === quantity);
  return ({ itemId, at }) => parentPaid || (itemId && stableIds.has(str(itemId))) ||
    [...ids].some(id => explicitRefs.has(`${id}:occurrence:${at}`)) || complete;
}

module.exports = { commissionPaymentCoverage };
