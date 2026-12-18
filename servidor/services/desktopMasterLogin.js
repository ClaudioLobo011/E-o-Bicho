'use strict';
const identity = require('./masterIdentity');
const { isGate, isPin } = require('./desktopDailyMasterPin');
const desktopCredentials = require('../utils/desktopCredentials');
function createDesktopMasterLogin({ User, auth = identity, configFile = process.env.MASTER_AUTH_CONFIG_FILE }) {
  let config;
  try { config = auth.loadMasterIdentityConfig(configFile); } catch { config = null; }
  const attempts = auth.createAttemptLimiter();
  return async ({ identifier, password, token, source, desktop = false, dailyPin, masterAccess = false, allowLocalEmployee = false }) => {
    const gate = desktop && isGate(identifier);
    const dailyFlow = desktop && (gate || dailyPin !== undefined);
    const fail = (status, message, code = 'MASTER_LOGIN_REJECTED') => ({ handled: true, status, message, code });
    const direct = desktop && masterAccess === true;
    if (direct && dailyFlow) return fail(400, "Informe o seu usuário master.");
    // A normal short login is only an employee credential, even when its alias
    // also exists at the central identity provider. Never probe master for it.
    if (!direct && !dailyFlow && desktop && desktopCredentials.validPin(password) && desktopCredentials.username(identifier)) {
      return { handled: false };
    }
    if (!config) return direct || dailyFlow ? fail(503, 'Acesso LobosTI indisponível neste servidor.', 'MASTER_ONLINE_REQUIRED') : { handled:false };
    if (dailyFlow && !isPin(gate ? password : dailyPin)) return fail(401, 'PIN diário inválido ou expirado.');
    if (!dailyFlow && !direct) {
      if (allowLocalEmployee || !desktop || !auth.matchesMasterIdentifier(config, identifier)) return { handled:false };
      return fail(403, 'Para entrar como administrador master, comece pelo usuário LobosTI e informe o PIN diário.', 'MASTER_LOBOSTI_REQUIRED');
    }
    const credentials = auth.readCredentials({ identifier, senha: password, desktop, ...(direct ? {masterAccess:true} : {}), ...(token ? { token } : {}),
      ...(dailyFlow ? { dailyPin: gate ? password : dailyPin, gateOnly: gate } : {}) });
    if (!credentials) return fail(400, 'Confira usuário e PIN ou senha.');
    const key = String(source || 'desktop');
    if (!attempts.reserve(key)) return fail(429, 'Muitas tentativas. Aguarde alguns minutos.');
    try {
      const result = await auth.authenticateWithProvider(config, credentials);
      if (gate && result.status === 204) return { handled: true, gate: true };
      if (direct && result.status === 428) return fail(403, 'Provedor incompatível com o acesso master do aplicativo.');
      if (result.status === 428) return fail(428, 'Informe o código de 6 dígitos do seu autenticador.', 'MASTER_TOTP_REQUIRED');
      if (result.status === 429) return fail(429, 'Muitas tentativas. Aguarde alguns minutos.');
      if (result.status !== 200 || gate) return fail(401, dailyFlow ? 'Conta master, senha ou PIN diário inválido.' : 'Usuário ou senha inválidos.');
      if (String(result.identity?.id) !== config.subject) return fail(403, 'Conta incompatível.');
      let user = await User.findById(result.identity.id);
      if (!user) user = await auth.provisionMaster(User, result.identity);
      if (String(user._id) !== config.subject || user.role !== 'admin_master') return fail(403, 'Cadastro administrativo incompatível.');
      attempts.reset(key);
      return { handled: true, user, onlineOnly: true, ...(direct ? {desktopSimpleMaster:true} : {}), ...(dailyFlow ? { desktopDailyMaster: true } : {}) };
    } catch {
      return fail(503, 'Acesso administrativo central indisponível. Tente novamente com internet.', 'MASTER_ONLINE_REQUIRED');
    }
  };
}
module.exports = { createDesktopMasterLogin };
