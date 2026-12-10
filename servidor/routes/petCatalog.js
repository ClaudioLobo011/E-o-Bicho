'use strict';

const express = require('express');
const requireAuth = require('../middlewares/requireAuth');
const authorizeRoles = require('../middlewares/authorizeRoles');
const catalog = require('../services/petCatalog');

const router = express.Router();
const respond = (res, data) => res.set('Cache-Control', 'no-store').json({ ...data, sizes: catalog.sizes });

router.get('/', async (_req, res, next) => {
  try { return respond(res, await catalog.load()); } catch (error) { return next(error); }
});

for (const kind of ['types', 'breeds']) {
  const save = async (req, res, next) => {
    try {
      const code = req.params.code === undefined ? undefined : Number(req.params.code);
      if (code !== undefined && (!Number.isSafeInteger(code) || code < 1)) return res.status(400).json({ message: 'Código inválido.' });
      return respond(res.status(code === undefined ? 201 : 200), await catalog.save(kind, req.body, code));
    } catch (error) {
      if ([400, 404, 409].includes(error.status)) return res.status(error.status).json({ message: error.message });
      return next(error);
    }
  };
  const roles = authorizeRoles('admin', 'admin_master');
  router.post(`/${kind}`, requireAuth, roles, save);
  router.put(`/${kind}/:code`, requireAuth, roles, save);
}

module.exports = router;
