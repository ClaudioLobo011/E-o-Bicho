'use strict';

// Only desktopSession can install this verified server-side context; it is
// never accepted from an HTTP header or reconstructed from a web JWT.
const operationalIdentity = Symbol('desktopOperationalIdentity');

function bindOperationalIdentity(req, { id, email, storeIds }) {
  req[operationalIdentity] = Object.freeze({
    id: String(id), email, role: 'funcionario', originalRole: 'funcionario',
    adminMasterModeActive: false, storeIds: Object.freeze([...storeIds]),
  });
}

function getOperationalIdentity(req) {
  return req[operationalIdentity];
}

module.exports = { bindOperationalIdentity, getOperationalIdentity };
