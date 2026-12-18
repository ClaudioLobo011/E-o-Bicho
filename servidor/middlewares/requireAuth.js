const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { employeeLoginBlocked } = require('../utils/employeeSituation');
const { isAdminMasterModeActive, resolveEffectiveRole } = require('../utils/adminMasterMode');
const { getOperationalIdentity } = require('./desktopOperationalIdentity');

module.exports = async function requireAuth(req, res, next) {
  try {
    const operational = getOperationalIdentity(req);
    if (operational) {
      req.user = { ...operational, storeIds: [...operational.storeIds] };
      return next();
    }
    const authHeader = req.headers['authorization'];
    if (!authHeader) return res.status(401).json({ message: 'Token não fornecido' });

    const token = authHeader.split(' ')[1];
    if (!token) return res.status(401).json({ message: 'Token inválido' });

    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    // Buscar usuário no banco (garante que não foi deletado ou alterado)
    const user = await User.findById(decoded.id);
    if (!user) return res.status(401).json({ message: 'Usuário não encontrado' });
    if (employeeLoginBlocked(user)) return res.status(401).json({ message: 'A situação do funcionário não permite acesso.', logout: true });

    // Anexa os dados do usuário no request
    const adminMasterModeActive = isAdminMasterModeActive(req);
    const effectiveRole = resolveEffectiveRole(req, user.role);

    req.user = {
      id: user._id.toString(),
      email: user.email,
      role: effectiveRole,
      originalRole: user.role,
      adminMasterModeActive,
      storeIds: Array.from(new Set([
        user.empresaPrincipal,
        user.empresaContratual,
        ...(Array.isArray(user.empresas) ? user.empresas : []),
      ].filter(Boolean).map((value) => String(value))))
    };

    next();
  } catch (err) {
    console.error(err);
    if (err && err.name === 'TokenExpiredError') {
      res.set('X-Auth-Reason', 'token-expired');
      return res.status(401).json({ message: 'Token expirado', code: 'TOKEN_EXPIRED', logout: true });
    }
    return res.status(401).json({ message: 'Não autorizado' });
  }
};
