const express = require('express');
const router = express.Router();
const multer = require('multer');
const { importProducts, parseProductsFromBuffer } = require('../utils/productImporter');
const Deposit = require('../models/Deposit');
const requireAuth = require('../middlewares/requireAuth');
const authorizeRoles = require('../middlewares/authorizeRoles');
const { randomUUID } = require('node:crypto');
const desktopJobs = new Map();

function startDesktopJob(req, res, products, deposit) {
  const owner = req.user.id;
  const store = String(deposit.empresa?._id || '');
  const globalAccess = req.user.originalRole === 'admin_master' && req.user.adminMasterModeActive;
  if (!globalAccess && !req.user.storeIds.includes(store)) {
    return res.status(403).json({ message: 'Sua conta não pode importar produtos para este depósito.' });
  }
  for (const [key, job] of desktopJobs) {
    if (job.finishedAt && Date.now() - job.finishedAt > 3600000) desktopJobs.delete(key);
    if (job.store === store && job.state === 'running') {
      return res.status(409).json({ message: 'Já existe uma importação em andamento para esta loja.' });
    }
  }
  const jobId = randomUUID();
  const job = { owner, store, state: 'running', logs: [], offset: 0, finishedAt: null };
  const progress = {
    emit(event, value) {
      if (event === 'import-log') {
        job.logs.push(String(value || '').slice(0, 1500));
        if (job.logs.length > 1500) {
          job.logs.shift();
          job.offset++;
        }
      }
      if (event === 'import-finished' || event === 'import-error') {
        job.state = event === 'import-finished' ? 'finished' : 'failed';
        job.finishedAt = Date.now();
      }
    },
  };
  desktopJobs.set(jobId, job);
  res.status(202).json({ message: 'Importação iniciada.', jobId });
  void importProducts(progress, products, { deposit }).catch(() => {
    progress.emit('import-log', 'O processamento foi interrompido.');
    progress.emit('import-error');
  });
}

router.get('/import-products/:jobId', requireAuth, authorizeRoles('admin', 'admin_master'), (req, res) => {
  const job = desktopJobs.get(req.params.jobId);
  if (!job || job.owner !== req.user.id) return res.status(404).json({ message: 'Importação indisponível.' });
  const start = Math.max(0, (Number.parseInt(req.query.cursor, 10) || 0) - job.offset);
  res.set('Cache-Control', 'no-store').json({
    state: job.state, logs: job.logs.slice(start), cursor: job.offset + job.logs.length,
  });
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024 // 10MB
  }
});

router.post(
  '/import-products/preview',
  requireAuth,
  authorizeRoles('admin', 'admin_master'),
  upload.single('file'),
  (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ message: 'Nenhum arquivo foi enviado.' });
      }

      const { products, warnings } = parseProductsFromBuffer(req.file.buffer);

      return res.status(200).json({
        products,
        warnings,
        total: products.length
      });
    } catch (error) {
      return res.status(400).json({ message: `Falha ao ler o arquivo: ${error.message}` });
    }
  }
);

// ROTA: POST /api/jobs/import-products
// DESCRIÇÃO: Inicia o processo de importação de produtos da planilha.
router.post(
  '/import-products',
  requireAuth,
  authorizeRoles('admin', 'admin_master'),
  upload.single('file'),
  async (req, res) => {
    const io = req.app.get('socketio');

    if (!req.file) {
      return res.status(400).json({ message: 'Nenhum arquivo foi enviado.' });
    }

    const { depositId, storeId } = req.body || {};

    if (!depositId) {
      return res.status(400).json({ message: 'Selecione um depósito válido para iniciar a importação.' });
    }

    let deposit;
    try {
      deposit = await Deposit.findById(depositId).populate('empresa').lean();
    } catch (error) {
      return res.status(400).json({ message: 'Depósito selecionado é inválido.' });
    }

    if (!deposit) {
      return res.status(404).json({ message: 'Depósito selecionado não foi encontrado.' });
    }

    if (storeId && deposit?.empresa?._id && deposit.empresa._id.toString() !== storeId.toString()) {
      return res.status(400).json({ message: 'O depósito selecionado não pertence à empresa informada.' });
    }

    let productsFromExcel;

    try {
      const parsedResult = parseProductsFromBuffer(req.file.buffer);
      productsFromExcel = parsedResult.products;

      if (productsFromExcel.length === 0) {
        return res.status(400).json({ message: 'Nenhum produto válido foi encontrado na planilha.' });
      }
    } catch (error) {
      return res.status(400).json({ message: `Falha ao processar o arquivo: ${error.message}` });
    }

    if (req.get('X-EoBicho-Retaguarda-Client') === '1' || req.get('X-EoBicho-Desktop-App') === 'compras' || req.get('X-EoBicho-Compras-Client') === '1') {
      return startDesktopJob(req, res, productsFromExcel, deposit);
    }
    res
      .status(202)
      .json({ message: 'Processo de importação iniciado. Acompanhe o progresso em tempo real.' });

    // Inicia a importação em segundo plano, passando o socket para feedback
    importProducts(io, productsFromExcel, { deposit });
  }
);

module.exports = router;
