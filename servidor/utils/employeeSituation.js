'use strict';

const employeeSituations = Object.freeze(['ativo', 'ferias', 'afastado', 'demitido']);
const notSelectable = ['afastado', 'demitido', 'inativo', 'desligado', 'bloqueado'];
const legacySituation = { inativo: 'afastado', desligado: 'demitido', bloqueado: 'afastado' };
const normalize = value => String(value ?? '').trim().toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');

function parseEmployeeSituation(value) {
  const status = normalize(value);
  return employeeSituations.includes(status) ? status : null;
}

function employeeSituation(user) {
  const raw = normalize(user?.situacao);
  if (raw && raw !== 'ativo') {
    return parseEmployeeSituation(raw) || (Object.hasOwn(legacySituation, raw) ? legacySituation[raw] : null) || (user?.dataDemissao ? 'demitido' : 'ativo');
  }
  return user?.dataDemissao ? 'demitido' : 'ativo';
}

function canEmployeeLogIn(user) {
  return Boolean(user && !user.dataDemissao && employeeSituation(user) === 'ativo' && user.webAccountStatus !== 'blocked');
}

function employeeLoginBlocked(user) {
  return Boolean(user && user.role !== 'cliente' && !canEmployeeLogIn(user));
}

function isEmployeeSelectable(user) {
  return Boolean(user && !user.dataDemissao && !notSelectable.includes(employeeSituation(user)));
}

function selectableEmployeeQuery() {
  return {
    situacao: { $not: /^\s*(afastado|demitido|inativo|desligado|bloqueado)\s*$/i },
    dataDemissao: null,
  };
}

function selectablePersonQuery() {
  return { $or: [{ role: 'cliente' }, selectableEmployeeQuery()] };
}

module.exports = { employeeSituations, parseEmployeeSituation, employeeSituation, canEmployeeLogIn, employeeLoginBlocked, isEmployeeSelectable, selectableEmployeeQuery, selectablePersonQuery };
