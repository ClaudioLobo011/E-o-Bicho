const mongoose = require('mongoose');
const express = require('express');
const router = express.Router();
const Product = require('../models/Product');
const { assertProductFiscalRuleTypes } = require('../utils/productFiscalRuleSafety');
const { validateProductEdit, productEditFilter } = require('../utils/productEditSafety');
const {
    recalculateFractionalStockForProduct,
    refreshParentFractionalStocks,
} = require('../utils/fractionalInventory');
const ProductPriceHistory = require('../models/ProductPriceHistory');
const Category = require('../models/Category');
const multer = require('multer');
const requireAuth = require('../middlewares/requireAuth');
const authorizeRoles = require('../middlewares/authorizeRoles');
const PdvState = require('../models/PdvState');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const {
    buildProductImageFileName,
    buildProductImageR2Key,
    sanitizeBarcodeSegment,
} = require('../utils/productImagePath');
const {
    buildPublicUrl: buildR2PublicUrl,
    deleteObjectFromR2,
    isR2Configured,
    uploadBufferToR2,
} = require('../utils/cloudflareR2');
const { applyProductImageUrls } = require('../utils/productImageUrl');
const { logInventoryMovement } = require('../utils/inventoryMovementLogger');
const { buildProductQueryTokens, buildProductSearchData, normalizeSearchText } = require('../utils/productSearch');

// Usa memoria para evitar escrita temporaria em disco durante o upload.
const upload = multer({ storage: multer.memoryStorage() });

const normalizeProductSpecList = (value) => {
    const rawItems = Array.isArray(value)
        ? value
        : value === null || value === undefined || value === ''
            ? []
            : [value];

    const seen = new Set();
    const result = [];
    rawItems.forEach((item) => {
        const normalized = typeof item === 'string' ? item.trim() : String(item || '').trim();
        if (!normalized || seen.has(normalized)) return;
        seen.add(normalized);
        result.push(normalized);
    });
    return result;
};

const sanitizeProductSpecifications = (specifications) => {
    if (!specifications || typeof specifications !== 'object') {
        return {};
    }

    return {
        ...specifications,
        idade: normalizeProductSpecList(specifications.idade),
        pet: normalizeProductSpecList(specifications.pet),
        tipo: normalizeProductSpecList(specifications.tipo),
        castracao: normalizeProductSpecList(specifications.castracao),
        porteRaca: normalizeProductSpecList(specifications.porteRaca),
        apresentacao: typeof specifications.apresentacao === 'string'
            ? specifications.apresentacao.trim()
            : '',
    };
};

const resolveAuthenticatedUser = async (req) => {
    try {
        const header = typeof req.headers?.authorization === 'string' ? req.headers.authorization.trim() : '';
        if (!header) return null;
        const [scheme, token] = header.split(' ');
        if (scheme?.toLowerCase() !== 'bearer' || !token) return null;
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        if (!decoded?.id) return null;
        const user = await User.findById(decoded.id).select('role email');
        if (!user) return null;
        return {
            id: decoded.id,
            role: user.role,
            email: user.email,
        };
    } catch (error) {
        return null;
    }
};


const sanitizeFractionalConfig = async (rawConfig, { parentProductId = null, parentCost = null } = {}) => {
    const defaultConfig = {
        ativo: false,
        itens: [],
        custoCalculado: null,
        estoqueEquivalente: null,
        atualizadoEm: null,
    };
    const result = {
        config: { ...defaultConfig },
        summaryCost: null,
        summaryStock: null,
        errors: [],
    };

    if (!rawConfig || typeof rawConfig !== 'object') {
        return result;
    }

    const isActive = rawConfig.ativo === true
        || rawConfig.ativo === 'true'
        || rawConfig.ativo === 1
        || rawConfig.ativo === '1';
    if (!isActive) {
        return result;
    }

    const rawItems = Array.isArray(rawConfig.itens) ? rawConfig.itens : [];
    if (rawItems.length === 0) {
        result.errors.push('Adicione ao menos um produto filho para configurar o fracionamento.');
        return result;
    }

    const parsePositiveNumber = (value) => {
        if (value === null || value === undefined || value === '') return null;
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : null;
    };

    const parentIdString = parentProductId ? String(parentProductId) : null;
    const seenChildren = new Set();
    const sanitizedItems = [];
    const childIds = [];

    rawItems.forEach((item, index) => {
        const rawId = item?.produto || item?.productId || item?._id || item?.id;
        const baseQuantity = parsePositiveNumber(item?.quantidadeOrigem);
        const fractionQuantity = parsePositiveNumber(item?.quantidadeFracionada);
        const positionLabel = index + 1;

        if (!rawId || !mongoose.Types.ObjectId.isValid(rawId)) {
            result.errors.push(`Produto filho inválido na posição ${positionLabel}.`);
            return;
        }
        const childId = String(rawId);
        if (parentIdString && childId === parentIdString) {
            result.errors.push('O produto não pode ser configurado como filho de si mesmo.');
            return;
        }
        if (seenChildren.has(childId)) {
            result.errors.push('Existem produtos filhos duplicados na configuração de fracionamento.');
            return;
        }
        if (!baseQuantity || baseQuantity <= 0) {
            result.errors.push('Informe a quantidade utilizada para cada produto filho.');
            return;
        }
        if (!fractionQuantity || fractionQuantity <= 0) {
            result.errors.push('Informe a quantidade após o fracionamento para cada produto filho.');
            return;
        }

        seenChildren.add(childId);
        sanitizedItems.push({
            produto: childId,
            quantidadeOrigem: baseQuantity,
            quantidadeFracionada: fractionQuantity,
        });
        childIds.push(childId);
    });

    if (result.errors.length) {
        return result;
    }

    if (!sanitizedItems.length) {
        result.errors.push('Adicione ao menos um produto filho para configurar o fracionamento.');
        return result;
    }

    const totalFractionQuantity = sanitizedItems.reduce((sum, item) => sum + (Number(item.quantidadeFracionada) || 0), 0);

    let resolvedParentCost = Number(parentCost);
    if (!Number.isFinite(resolvedParentCost) || resolvedParentCost <= 0) {
        if (parentProductId) {
            try {
                const parentDoc = await Product.findById(parentProductId).select('custo').lean();
                if (parentDoc) {
                    const parentCostValue = Number(parentDoc.custo);
                    if (Number.isFinite(parentCostValue) && parentCostValue > 0) {
                        resolvedParentCost = parentCostValue;
                    }
                }
            } catch (error) {
                console.warn('Não foi possível carregar o custo do produto pai para o fracionamento.', { parentProductId }, error);
            }
        }
    }

    if (!Number.isFinite(resolvedParentCost) || resolvedParentCost <= 0) {
        resolvedParentCost = 0;
    }

    const costPerFraction = resolvedParentCost > 0 && Number.isFinite(totalFractionQuantity) && totalFractionQuantity > 0
        ? resolvedParentCost / totalFractionQuantity
        : 0;

    const childProducts = await Product.find({ _id: { $in: childIds } })
        .select('stock unidade estoques')
        .lean();
    const childMap = new Map(childProducts.map((child) => [String(child._id), child]));

    const itemsWithDetails = sanitizedItems.map((item) => {
        const child = childMap.get(item.produto);
        if (!child) {
            result.errors.push('Alguns produtos filhos informados não foram encontrados.');
            return null;
        }
        const childStock = Number(child.stock);
        const ratio = item.quantidadeFracionada > 0 && item.quantidadeOrigem > 0
            ? (item.quantidadeOrigem / item.quantidadeFracionada)
            : 0;
        const equivalentStock = ratio > 0 && Number.isFinite(childStock)
            ? childStock * ratio
            : 0;

        return {
            ...item,
            custoCalculado: Number.isFinite(costPerFraction) ? costPerFraction : 0,
            estoqueEquivalente: Number.isFinite(equivalentStock) ? equivalentStock : 0,
        };
    }).filter(Boolean);

    if (result.errors.length) {
        return result;
    }

    const stockCandidates = itemsWithDetails
        .map((entry) => Number(entry.estoqueEquivalente))
        .filter((value) => Number.isFinite(value) && value >= 0);
    const rawStock = stockCandidates.length ? Math.min(...stockCandidates) : 0;
    const normalizedStock = Number.isFinite(rawStock) && rawStock > 0 ? Math.floor(rawStock) : 0;

    result.config = {
        ativo: true,
        itens: itemsWithDetails.map((entry) => ({
            produto: new mongoose.Types.ObjectId(entry.produto),
            quantidadeOrigem: entry.quantidadeOrigem,
            quantidadeFracionada: entry.quantidadeFracionada,
        })),
        custoCalculado: Number.isFinite(costPerFraction) ? costPerFraction : null,
        estoqueEquivalente: Number.isFinite(normalizedStock) ? normalizedStock : null,
        atualizadoEm: new Date(),
    };
    result.summaryCost = Number.isFinite(costPerFraction) ? costPerFraction : null;
    result.summaryStock = Number.isFinite(normalizedStock) ? normalizedStock : null;
    return result;
};

const applyFractionalSnapshot = (product) => {
    if (!product || !product.fracionado || !product.fracionado.ativo || !Array.isArray(product.fracionado.itens)) {
        return product;
    }

    const plainProduct = typeof product.toObject === 'function'
        ? product.toObject()
        : { ...product };

    const fractionalConfig = plainProduct.fracionado || {};
    const fractionalItems = Array.isArray(fractionalConfig.itens) ? fractionalConfig.itens : [];
    if (fractionalItems.length === 0) {
        return plainProduct;
    }

    const parentUnit = typeof plainProduct.unidade === 'string' ? plainProduct.unidade.trim() : '';
    const existingDeposits = Array.isArray(plainProduct.estoques) ? plainProduct.estoques : [];
    const existingDepositMap = new Map();

    existingDeposits.forEach((entry) => {
        if (!entry) return;

        const rawDeposit = entry?.deposito;
        let depositId = null;
        if (rawDeposit && typeof rawDeposit === 'object' && rawDeposit._id) {
            depositId = String(rawDeposit._id);
        } else if (mongoose.Types.ObjectId.isValid(rawDeposit)) {
            depositId = String(rawDeposit);
        }
        if (!depositId) {
            return;
        }

        const quantityNumber = Number(entry?.quantidade);
        const normalizedQuantity = Number.isFinite(quantityNumber) && quantityNumber > 0 ? quantityNumber : 0;
        const normalizedUnit = typeof entry?.unidade === 'string' && entry.unidade.trim()
            ? entry.unidade.trim()
            : parentUnit;

        const sanitizedEntry = {
            ...entry,
            quantidade: normalizedQuantity,
            unidade: normalizedUnit,
        };

        existingDepositMap.set(depositId, sanitizedEntry);
    });

    const depositTotals = new Map();

    const parentCostValue = Number(plainProduct.custo);
    const totalFractionQuantity = fractionalItems.reduce((sum, entry) => {
        const fractionQuantity = Number(entry?.quantidadeFracionada);
        const normalizedFraction = Number.isFinite(fractionQuantity) && fractionQuantity > 0 ? fractionQuantity : 0;
        return sum + normalizedFraction;
    }, 0);

    const costPerFraction = Number.isFinite(parentCostValue) && parentCostValue > 0
        && Number.isFinite(totalFractionQuantity) && totalFractionQuantity > 0
        ? parentCostValue / totalFractionQuantity
        : 0;

    const mappedItems = fractionalItems.map((item) => {
        const rawProduct = item?.produto;
        const child = rawProduct && typeof rawProduct === 'object' ? rawProduct : null;
        const childStock = Number(child?.stock);
        const baseQuantity = Number(item?.quantidadeOrigem);
        const fractionQuantity = Number(item?.quantidadeFracionada);
        const normalizedBase = Number.isFinite(baseQuantity) && baseQuantity > 0 ? baseQuantity : 1;
        const normalizedFraction = Number.isFinite(fractionQuantity) && fractionQuantity > 0 ? fractionQuantity : 0;
        const ratio = normalizedFraction > 0 && normalizedBase > 0
            ? (normalizedBase / normalizedFraction)
            : 0;
        const equivalentStock = ratio > 0 && Number.isFinite(childStock)
            ? childStock * ratio
            : 0;

        const multiplier = ratio;

        if (multiplier > 0 && child && Array.isArray(child.estoques)) {
            child.estoques.forEach((depositEntry) => {
                const rawDeposit = depositEntry?.deposito;
                let depositId = null;
                let depositReference = null;
                if (rawDeposit && typeof rawDeposit === 'object' && rawDeposit._id) {
                    depositId = String(rawDeposit._id);
                    depositReference = rawDeposit;
                } else if (mongoose.Types.ObjectId.isValid(rawDeposit)) {
                    depositId = String(rawDeposit);
                    depositReference = rawDeposit;
                }
                if (!depositId) {
                    return;
                }
                const childQuantity = Number(depositEntry?.quantidade);
                if (!Number.isFinite(childQuantity) || childQuantity <= 0) {
                    return;
                }
                const equivalentQuantity = childQuantity * multiplier;
                if (!Number.isFinite(equivalentQuantity) || equivalentQuantity <= 0) {
                    return;
                }

                const depositUnit = typeof depositEntry?.unidade === 'string'
                    ? depositEntry.unidade.trim()
                    : '';
                const current = depositTotals.get(depositId) || {
                    quantidade: 0,
                    unidade: '',
                    deposito: depositReference,
                };
                const resolvedUnit = current.unidade
                    || depositUnit
                    || (typeof child?.unidade === 'string' ? child.unidade.trim() : '')
                    || parentUnit
                    || '';

                depositTotals.set(depositId, {
                    quantidade: current.quantidade + equivalentQuantity,
                    unidade: resolvedUnit,
                    deposito: current.deposito || depositReference,
                });
            });
        }

        return {
            ...item,
            quantidadeOrigem: normalizedBase,
            quantidadeFracionada: normalizedFraction,
            produto: child || item.produto,
            custoCalculado: Number.isFinite(costPerFraction) ? costPerFraction : 0,
            estoqueEquivalente: Number.isFinite(equivalentStock) ? equivalentStock : 0,
            custoReferencia: Number.isFinite(parentCostValue) ? parentCostValue : null,
            estoqueAtualFilho: Number.isFinite(childStock) ? childStock : null,
        };
    });

    const stockCandidates = mappedItems
        .map((entry) => Number(entry.estoqueEquivalente))
        .filter((value) => Number.isFinite(value) && value >= 0);
    const totalStock = stockCandidates.length ? Math.min(...stockCandidates) : 0;
    const normalizedTotalStock = Number.isFinite(totalStock) && totalStock > 0 ? Math.floor(totalStock) : 0;

    const depositEntries = Array.from(depositTotals.entries()).map(([depositId, info]) => {
        const rawQuantity = Number.isFinite(info?.quantidade) && info.quantidade > 0 ? info.quantidade : 0;
        const flooredQuantity = Math.floor(rawQuantity);
        const fractionalPart = rawQuantity - flooredQuantity;
        const unitLabel = typeof info?.unidade === 'string' && info.unidade.trim()
            ? info.unidade.trim()
            : parentUnit;

        return {
            depositId,
            rawQuantity,
            assignedQuantity: flooredQuantity,
            fractionalPart: fractionalPart > 0 ? fractionalPart : 0,
            unidade: unitLabel,
            deposito: info?.deposito || null,
        };
    });

    let assignedTotal = depositEntries.reduce((sum, entry) => sum + entry.assignedQuantity, 0);

    if (normalizedTotalStock < assignedTotal) {
        let excess = assignedTotal - normalizedTotalStock;
        const reductionCandidates = depositEntries
            .filter((entry) => entry.assignedQuantity > 0)
            .sort((a, b) => {
                const fractionalDiff = (a.fractionalPart || 0) - (b.fractionalPart || 0);
                if (fractionalDiff !== 0) {
                    return fractionalDiff;
                }
                return b.assignedQuantity - a.assignedQuantity;
            });

        for (const entry of reductionCandidates) {
            if (excess <= 0) break;
            const reducible = Math.min(entry.assignedQuantity, excess);
            if (reducible <= 0) continue;
            entry.assignedQuantity -= reducible;
            assignedTotal -= reducible;
            excess -= reducible;
        }
    } else {
        let remaining = normalizedTotalStock - assignedTotal;

        if (remaining > 0) {
            const fractionalCandidates = depositEntries
                .filter((entry) => entry.fractionalPart > 0)
                .sort((a, b) => b.fractionalPart - a.fractionalPart);

            for (const entry of fractionalCandidates) {
                if (remaining <= 0) break;
                const maxExtra = Math.max(0, Math.ceil(entry.rawQuantity) - entry.assignedQuantity);
                if (maxExtra <= 0) continue;
                const addition = Math.min(maxExtra, remaining);
                entry.assignedQuantity += addition;
                assignedTotal += addition;
                remaining -= addition;
            }
        }

        if (remaining > 0) {
            const fallbackCandidates = depositEntries
                .filter((entry) => entry.rawQuantity > entry.assignedQuantity)
                .sort((a, b) => b.rawQuantity - a.rawQuantity);

            for (const entry of fallbackCandidates) {
                if (remaining <= 0) break;
                const maxExtra = Math.max(0, Math.ceil(entry.rawQuantity) - entry.assignedQuantity);
                if (maxExtra <= 0) continue;
                const addition = Math.min(maxExtra, remaining);
                entry.assignedQuantity += addition;
                assignedTotal += addition;
                remaining -= addition;
            }
        }
    }

    const mergedDepositMap = new Map(existingDepositMap.entries());

    depositEntries
        .filter((entry) => entry.assignedQuantity > 0)
        .forEach((entry) => {
            const existing = mergedDepositMap.get(entry.depositId);
            const unitValue = entry.unidade || parentUnit || '';
            if (existing) {
                const existingQuantity = Number(existing?.quantidade);
                if (!Number.isFinite(existingQuantity) || existingQuantity <= 0) {
                    mergedDepositMap.set(entry.depositId, {
                        ...existing,
                        quantidade: entry.assignedQuantity,
                        unidade: existing?.unidade || unitValue,
                        deposito: existing?.deposito || entry.deposito || entry.depositId,
                    });
                } else if (!existing?.unidade && unitValue) {
                    mergedDepositMap.set(entry.depositId, {
                        ...existing,
                        unidade: unitValue,
                        deposito: existing?.deposito || entry.deposito || entry.depositId,
                    });
                }
                return;
            }

            mergedDepositMap.set(entry.depositId, {
                deposito: entry.deposito || entry.depositId,
                quantidade: entry.assignedQuantity,
                unidade: unitValue,
            });
        });

    plainProduct.estoques = Array.from(mergedDepositMap.values()).filter((entry) => {
        const quantity = Number(entry?.quantidade);
        return Number.isFinite(quantity) && quantity > 0;
    });

    const storedStockValue = Number(plainProduct.stock);
    plainProduct.stock = Number.isFinite(storedStockValue) && storedStockValue >= 0
        ? storedStockValue
        : normalizedTotalStock;
    plainProduct.fracionado = {
        ...plainProduct.fracionado,
        itens: mappedItems,
        custoCalculado: Number.isFinite(costPerFraction) ? costPerFraction : null,
        estoqueEquivalente: Number.isFinite(totalStock) ? normalizedTotalStock : null,
        estoqueCalculadoDetalhado: Number.isFinite(totalStock) ? totalStock : null,
    };

    return plainProduct;
};



router.post('/', requireAuth, authorizeRoles('admin', 'admin_master'), async (req, res) => {
    try {
        const payload = req.body || {};
        const inputError = validateProductEdit(payload);
        if (inputError) return res.status(400).json(inputError);
        const normalizeString = (value) => (typeof value === 'string' ? value.trim() : '');
        const normalizeDocument = (value) => {
            if (value === null || value === undefined) return '';
            if (typeof value === 'number' && Number.isFinite(value)) {
                return String(value).replace(/\D+/g, '');
            }
            if (typeof value === 'string') {
                return value.trim().replace(/\D+/g, '');
            }
            return String(value).replace(/\D+/g, '');
        };
        const parseDate = (value) => {
            if (!value) return null;
            const parsed = new Date(value);
            return Number.isNaN(parsed.getTime()) ? null : parsed;
        };
        const parseNumber = (value) => {
            if (value === null || value === undefined || value === '') return null;

            if (typeof value === 'number') {
                return Number.isFinite(value) ? value : null;
            }

            if (typeof value === 'string') {
                const normalized = value.trim();
                if (!normalized) return null;

                const usesComma = normalized.includes(',');
                const sanitized = usesComma
                    ? normalized.replace(/\./g, '').replace(',', '.')
                    : normalized;

                const parsed = Number(sanitized);
                return Number.isFinite(parsed) ? parsed : null;
            }

            const parsed = Number(value);
            return Number.isFinite(parsed) ? parsed : null;
        };

        const nome = normalizeString(payload.nome);
        if (!nome) {
            return res.status(400).json({ message: 'Informe a descrição do produto.' });
        }

        let codbarras = normalizeString(payload.codbarras);
        const barcodeProvided = Boolean(codbarras);
        if (barcodeProvided) {
            const existingBarcode = await Product.findOne({ codbarras }).lean();
            if (existingBarcode) {
                return res.status(409).json({ message: 'Já existe um produto com este código de barras.' });
            }
        }

        let cod = normalizeString(payload.cod);
        const codProvided = Boolean(cod);
        if (codProvided) {
            const existingCod = await Product.findOne({ cod }).lean();
            if (existingCod) {
                return res.status(409).json({ message: 'Já existe um produto com este código interno.' });
            }
        } else {
            cod = await generateSequentialCod();
        }

        if (!barcodeProvided) {
            codbarras = cod;
        }

        const fornecedores = Array.isArray(payload.fornecedores)
            ? payload.fornecedores
                .map((item) => {
                    const fornecedor = normalizeString(item?.fornecedor);
                    if (!fornecedor) return null;
                    const valorCalculo = parseNumber(item?.valorCalculo);
                    const documentoFornecedor = normalizeDocument(
                        item?.documentoFornecedor ||
                        item?.documento ||
                        item?.supplierDocument ||
                        item?.cnpjFornecedor ||
                        item?.cnpj
                    );
                    return {
                        fornecedor,
                        documentoFornecedor,
                        nomeProdutoFornecedor: normalizeString(item?.nomeProdutoFornecedor),
                        codigoProduto: normalizeString(item?.codigoProduto),
                        unidadeEntrada: normalizeString(item?.unidadeEntrada),
                        tipoCalculo: normalizeString(item?.tipoCalculo),
                        valorCalculo: valorCalculo,
                    };
                })
                .filter(Boolean)
            : [];

        const estoques = Array.isArray(payload.estoques)
            ? payload.estoques
                .map((item) => {
                    const deposito = item?.deposito || item?.depositId;
                    if (!deposito) return null;
                    const quantidade = parseNumber(item?.quantidade);
                    return {
                        deposito,
                        quantidade: quantidade === null ? 0 : quantidade,
                        unidade: normalizeString(item?.unidade),
                    };
                })
                .filter(Boolean)
            : [];

        const costNumber = parseNumber(payload.custo);
        const saleNumber = parseNumber(payload.venda);
        const stockNumber = parseNumber(payload.stock);

        const productData = {
            cod,
            codbarras,
            nome,
            descricao: payload.descricao || '',
            marca: payload.marca || '',
            unidade: normalizeString(payload.unidade),
            referencia: normalizeString(payload.referencia),
            custo: Number.isFinite(costNumber) && costNumber >= 0 ? costNumber : 0,
            venda: Number.isFinite(saleNumber) && saleNumber >= 0 ? saleNumber : 0,
            categorias: Array.isArray(payload.categorias) ? payload.categorias : [],
            especificacoes: sanitizeProductSpecifications(payload.especificacoes),
            fornecedores,
            estoques,
            stock: estoques.length > 0
                ? estoques.reduce((sum, entry) => sum + (Number(entry.quantidade) || 0), 0)
                : Number.isFinite(stockNumber) && stockNumber >= 0
                    ? stockNumber
                    : 0,
            dataCadastro: parseDate(payload.dataCadastro),
            dataVigencia: parseDate(payload.dataVigencia),
            peso: parseNumber(payload.peso),
            iat: normalizeString(payload.iat),
            tipoProduto: normalizeString(payload.tipoProduto),
            ncm: normalizeString(payload.ncm),
            naoMostrarNoSite: payload.naoMostrarNoSite === undefined
                ? true
                : Boolean(payload.naoMostrarNoSite),
            enviarParaIfood: payload.enviarParaIfood === undefined
                ? false
                : Boolean(payload.enviarParaIfood),
            inativo: Boolean(payload.inativo),
            semGtin: Boolean(payload.semGtin),
            codigosComplementares: Array.isArray(payload.codigosComplementares)
                ? payload.codigosComplementares.map((code) => normalizeString(code)).filter(Boolean)
                : [],
            fiscal: sanitizeFiscalData(payload.fiscal || {}, {}, req.user?.id || ''),
            fiscalPorEmpresa: {},
        };

        const fractionalResult = await sanitizeFractionalConfig(payload.fracionado, {
            parentCost: Number.isFinite(costNumber) && costNumber > 0 ? costNumber : 0,
        });
        if (fractionalResult.errors.length) {
            return res.status(400).json({ message: fractionalResult.errors[0], errors: fractionalResult.errors });
        }
        productData.fracionado = fractionalResult.config;
        if (fractionalResult.config.ativo) {
            if (Number.isFinite(fractionalResult.summaryStock)) {
                productData.stock = fractionalResult.summaryStock;
            }
            productData.estoques = [];
        }

        if (payload.fiscalPorEmpresa && typeof payload.fiscalPorEmpresa === 'object') {
            Object.entries(payload.fiscalPorEmpresa).forEach(([companyId, fiscalData]) => {
                if (!companyId) return;
                productData.fiscalPorEmpresa[companyId] = sanitizeFiscalData(
                    fiscalData,
                    {},
                    req.user?.id || ''
                );
            });
        }

        try { await assertProductFiscalRuleTypes(productData.fiscalPorEmpresa); }
        catch (error) { return res.status(error.statusCode || 400).json({ message: error.message }); }
        let createdProduct = null;
        let attempts = 0;

        while (attempts < 5 && !createdProduct) {
            try {
                const product = new Product(productData);
                const initialStocks = (product.estoques || []).filter(entry => Number(entry.quantidade) !== 0);
                if (!initialStocks.length && !(Number(product.stock) || 0)) createdProduct = await product.save();
                else createdProduct = await mongoose.connection.transaction(async session => {
                    const saved = await new Product(productData).save({ session });
                    const entries = initialStocks.length ? initialStocks : [{ quantidade: saved.stock, deposito: null }];
                    for (const entry of entries) {
                        await logInventoryMovement({
                            session, productId: saved._id, productCode: saved.cod, productName: saved.nome,
                            depositId: entry.deposito, previousStock: 0, quantityDelta: Number(entry.quantidade), currentStock: Number(entry.quantidade),
                            unitCost: saved.custo, sourceModule: 'compras.estoque', sourceScreen: 'Cadastro de Produtos',
                            sourceAction: 'cadastro_produto', sourceType: 'manual_product_initial_stock', referenceDocument: String(saved._id),
                            userId: req.user?.id, userName: normalizeString(req.user?.nomeCompleto || req.user?.name || ''),
                        });
                    }
                    return saved;
                });
            } catch (error) {
                if (!codProvided && error?.code === 11000 && error?.keyPattern?.cod) {
                    cod = await generateSequentialCod();
                    productData.cod = cod;
                    if (!barcodeProvided) {
                        codbarras = cod;
                        productData.codbarras = codbarras;
                    }
                    attempts += 1;
                    continue;
                }
                if (!barcodeProvided && error?.code === 11000 && error?.keyPattern?.codbarras) {
                    cod = await generateSequentialCod();
                    productData.cod = cod;
                    codbarras = cod;
                    productData.codbarras = codbarras;
                    attempts += 1;
                    continue;
                }
                if (error?.code === 11000 && error?.keyPattern?.codbarras) {
                    return res.status(409).json({ message: 'Já existe um produto com este código de barras.' });
                }
                if (error?.code === 11000 && error?.keyPattern?.cod) {
                    return res.status(409).json({ message: 'Já existe um produto com este código interno.' });
                }
                throw error;
            }
        }

        if (!createdProduct) {
            return res.status(500).json({ message: 'Não foi possível gerar um código interno único para o produto.' });
        }

        const populatedProduct = await Product.findById(createdProduct._id)
            .populate('categorias')
            .populate({
                path: 'estoques.deposito',
                populate: { path: 'empresa' }
            })
            .populate('fracionado.itens.produto')
            .lean();

        res.status(201).json({ product: applyFractionalSnapshot(populatedProduct) });
    } catch (error) {
        console.error('Erro ao cadastrar produto:', error);
        res.status(500).json({ message: 'Erro no servidor.' });
    }
});


// Função auxiliar recursiva para encontrar todos os IDs de sub-categorias
async function findAllSubCategoryIds(categoryId) {
    let ids = [categoryId];
    const children = await Category.find({ parent: categoryId });
    for (const child of children) {
        ids = ids.concat(await findAllSubCategoryIds(child._id));
    }
    return ids;
}

const extractCodComponents = (cod) => {
    if (typeof cod !== 'string') return null;
    const trimmed = cod.trim();
    if (!trimmed) return null;
    const match = trimmed.match(/^(.*?)(\d+)([^0-9]*)$/);
    if (match) {
        return {
            prefix: match[1] || '',
            numeric: match[2] || '',
            suffix: match[3] || '',
        };
    }
    const digits = trimmed.replace(/\D+/g, '');
    if (!digits) return null;
    const startIndex = trimmed.indexOf(digits);
    return {
        prefix: startIndex > 0 ? trimmed.slice(0, startIndex) : '',
        numeric: digits,
        suffix: trimmed.slice(startIndex + digits.length) || '',
    };
};

const generateSequentialCod = async () => {
    const existingProducts = await Product.find(
        { cod: { $exists: true, $ne: null } },
        { cod: 1 }
    )
        .collation({ locale: 'pt', numericOrdering: true })
        .sort({ cod: 1 })
        .lean();

    if (!existingProducts.length) {
        return '1';
    }

    const numericCodes = [];

    existingProducts.forEach((product) => {
        const components = extractCodComponents(product.cod);
        if (!components?.numeric) {
            const digits = typeof product.cod === 'string' ? product.cod.replace(/\D+/g, '') : '';
            const parsed = Number.parseInt(digits || '0', 10);
            if (Number.isFinite(parsed) && parsed > 0) {
                numericCodes.push(parsed);
            }
            return;
        }

        const parsed = Number.parseInt(components.numeric, 10);
        if (!Number.isFinite(parsed) || parsed <= 0) return;
        if (!components.prefix && !components.suffix) {
            numericCodes.push(parsed);
            return;
        }

        numericCodes.push(parsed);
    });

    if (!numericCodes.length) {
        return '1';
    }

    numericCodes.sort((a, b) => a - b);

    let candidate = 1;
    for (const value of numericCodes) {
        if (value < candidate) continue;
        if (value === candidate) {
            candidate += 1;
            continue;
        }
        break;
    }

    return String(candidate);
};

// GET /api/products/by-category (pública)
router.get('/by-category', async (req, res) => {
    try {
        const { name: categoryName, parent: parentName, grandparent: grandParentName } = req.query;
        let query = { nome: new RegExp('^' + categoryName + '$', 'i') };

        if (parentName) {
            let parentCandidates = await Category.find({ nome: new RegExp('^' + parentName + '$', 'i') });

            if (grandParentName) {
                const grandParent = await Category.findOne({ nome: new RegExp('^' + grandParentName + '$', 'i') });
                if (grandParent) {
                    parentCandidates = await Category.find({ nome: new RegExp('^' + parentName + '$', 'i'), parent: grandParent._id });
                }
            }
            if (parentCandidates.length > 0) {
                query.parent = { $in: parentCandidates.map(p => p._id) };
            }
        }

        const topCategory = await Category.findOne(query);
        if (!topCategory) return res.json({ products: [], page: 1, pages: 1, total: 0 });

        const allCategoryIds = await findAllSubCategoryIds(topCategory._id);
        const categoryFilters = {
            categorias: { $in: allCategoryIds },
            naoMostrarNoSite: { $ne: true },
        };
        const products = await Product.find(categoryFilters)
            .populate('categorias')
            .sort({ nome: 1 })
            .lean();

        products.forEach(applyProductImageUrls);

        res.json({ products, page: 1, pages: 1, total: products.length });
    } catch (error) {
        console.error("Erro ao buscar produtos por categoria:", error);
        res.status(500).json({ message: 'Erro no servidor.' });
    }
});

const escapeProductSearchRegex = (value) => String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const buildProductVisibilityQuery = async ({ includeHidden = 'false', audience = '', req } = {}) => {
    let allowHiddenProducts = false;
    if (includeHidden === 'true' || audience === 'pdv' || audience === 'admin') {
        const authenticated = await resolveAuthenticatedUser(req);
        allowHiddenProducts = Boolean(authenticated);
    }
    return allowHiddenProducts ? {} : { naoMostrarNoSite: { $ne: true } };
};

const buildExactProductSearchConditions = (term) => {
    const raw = typeof term === 'string' ? term.trim() : '';
    if (!raw || raw === '*' || raw.includes('*')) return [];
    return [
        { cod: raw },
        { codbarras: raw },
        { referencia: raw },
        { codigosComplementares: raw },
        { 'fornecedores.codigoProduto': raw },
    ];
};

const buildOrderedWildcardProductSearchParts = (rawQuery) => {
    const normalizedRaw = String(rawQuery || '').trim();
    if (!normalizedRaw || !normalizedRaw.includes('*') || normalizedRaw === '*') return null;
    const parts = normalizedRaw
        .split('*')
        .map((part) => normalizeSearchText(part))
        .filter(Boolean);
    return parts.length ? parts : null;
};

const getProductPrimarySearchValue = (product) => [
    product?.nome || product?.descricao,
    product?.marca,
].filter(Boolean).map((value) => (
    typeof value === 'object' ? JSON.stringify(value) : String(value)
)).join(' ');


const getProductWildcardTokens = (product) => {
    const primaryText = getProductPrimarySearchValue(product)
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/(\d+)[,.](\d+)/g, '$1_$2');

    const matches = primaryText.match(/[a-z0-9_]+/g) || [];
    return matches.map((token) => {
        const decimalMatch = token.match(/^(\d+)_(\d+)([a-z]*)$/);
        return {
            token: token.replace(/_/g, ''),
            isDecimal: Boolean(decimalMatch),
            integerPart: decimalMatch ? decimalMatch[1] : '',
        };
    });
};

const wildcardPartMatchesToken = (part, tokenInfo) => {
    if (!part || !tokenInfo?.token) return false;
    if (/^\d+$/.test(part)) {
        if (tokenInfo.isDecimal && tokenInfo.integerPart === part) return false;
        return tokenInfo.token.startsWith(part);
    }
    return tokenInfo.token.startsWith(part);
};

const productMatchesOrderedWildcardParts = (product, parts) => {
    if (!Array.isArray(parts) || parts.length === 0) return false;
    const tokens = getProductWildcardTokens(product);
    let startIndex = 0;

    for (const part of parts) {
        const foundIndex = tokens.findIndex((tokenInfo, index) => (
            index >= startIndex && wildcardPartMatchesToken(part, tokenInfo)
        ));
        if (foundIndex === -1) return false;
        startIndex = foundIndex + 1;
    }

    return true;
};

const productMatchesSearchToken = (searchData, token) => {
    if (!token) return true;
    const tokenSet = new Set(searchData.tokens || []);
    const prefixSet = new Set(searchData.prefixes || []);
    return tokenSet.has(token) || prefixSet.has(token) || searchData.text.includes(token);
};

const getProductSearchMatchStats = (product, rawQuery, queryTokens) => {
    const query = normalizeSearchText(rawQuery);
    const wildcardParts = buildOrderedWildcardProductSearchParts(rawQuery);
    const code = normalizeSearchText(product?.cod);
    const barcode = normalizeSearchText(product?.codbarras);
    const name = normalizeSearchText(product?.nome || product?.descricao);
    const searchData = buildProductSearchData(product);
    const tokenSet = new Set(searchData.tokens || []);
    const prefixSet = new Set(searchData.prefixes || []);

    let score = 0;
    let matchedTokens = 0;
    if (query && (code === query || barcode === query)) score += 10000;
    if (query && name === query) score += 5000;
    if (query && name.startsWith(query)) score += 2500;
    if (wildcardParts && productMatchesOrderedWildcardParts(product, wildcardParts)) score += 1800;
    else if (query && searchData.text.includes(query)) score += 1000;

    queryTokens.forEach((token) => {
        if (tokenSet.has(token)) {
            matchedTokens += 1;
            score += 140;
        } else if (prefixSet.has(token)) {
            matchedTokens += 1;
            score += 90;
        } else if (searchData.text.includes(token)) {
            matchedTokens += 1;
            score += 45;
        }
    });

    return { score, matchedTokens, queryTokenCount: queryTokens.length };
};

const shouldKeepProductSearchResult = (product, rawQuery, queryTokens) => {
    if (rawQuery === '*') return true;
    if (!queryTokens.length) return false;

    const searchData = buildProductSearchData(product);
    const wildcardParts = buildOrderedWildcardProductSearchParts(rawQuery);
    if (wildcardParts) {
        return productMatchesOrderedWildcardParts(product, wildcardParts);
    }

    return queryTokens.every((token) => productMatchesSearchToken(searchData, token));
};
router.get('/search', async (req, res) => {
    try {
        const rawQuery = String(req.query.q || req.query.search || '').trim();
        const includeHidden = String(req.query.includeHidden || 'false');
        const audience = String(req.query.audience || '');
        const parsedLimit = Number.parseInt(req.query.limit, 10);
        const limit = Number.isFinite(parsedLimit) && parsedLimit > 0
            ? Math.min(parsedLimit, 5000)
            : 1000;

        const baseQuery = await buildProductVisibilityQuery({ includeHidden, audience, req });
        const alternatives=rawQuery.split('+').map(term=>term.trim()).filter(term=>term.replace(/[\s*]/g,''));
        const branches=(alternatives.length?alternatives:[rawQuery]).map(term=>({term,tokens:buildProductQueryTokens(term)}));
        const queryTokens=[...new Set(branches.flatMap(branch=>branch.tokens))];
        const exactConditions=branches.flatMap(branch=>buildExactProductSearchConditions(branch.term));
        const productsById = new Map();

        const pushProducts = (items = []) => {
            items.forEach((product) => {
                const id = String(product?._id || product?.id || '').trim();
                if (!id || productsById.has(id)) return;
                productsById.set(id, product);
            });
        };

        if (exactConditions.length) {
            const exactProducts = await Product.find({ ...baseQuery, $or: exactConditions })
                .populate('categorias')
                .limit(Math.min(limit, 50))
                .lean();
            pushProducts(exactProducts);
        }

        if (rawQuery === '*' || queryTokens.length === 0) {
            const allProducts = await Product.find(baseQuery)
                .populate('categorias')
                .sort({ nome: 1 })
                .limit(limit)
                .lean();
            pushProducts(allProducts);
        } else {
            const tokenProducts = await Product.find({
                ...baseQuery,
                $or: [
                    { searchTokenPrefixes: { $in: queryTokens } },
                    { searchTokens: { $in: queryTokens } },
                ],
            })
                .populate('categorias')
                .limit(Math.max(limit, 5000))
                .lean();
            pushProducts(tokenProducts);

            if (productsById.size === 0) {
                const fallbackQuery = {
                    ...baseQuery,
                    $or: queryTokens.map((token) => ({
                        searchableString: { $regex: escapeProductSearchRegex(token), $options: 'i' },
                    })),
                };
                const fallbackProducts = await Product.find(fallbackQuery)
                    .populate('categorias')
                    .limit(Math.max(limit, 5000))
                    .lean();
                pushProducts(fallbackProducts);
            }
        }

        const products = Array.from(productsById.values())
            .filter((product) => branches.some(branch=>shouldKeepProductSearchResult(product,branch.term,branch.tokens)))
            .map((product) => {
                applyProductImageUrls(product);
                return product;
            })
            .sort((a, b) => {
                const score = product => Math.max(...branches.map(branch=>getProductSearchMatchStats(product,branch.term,branch.tokens).score));
                const scoreDiff = score(b)-score(a);
                if (scoreDiff !== 0) return scoreDiff;
                return String(a?.nome || '').localeCompare(String(b?.nome || ''), 'pt-BR', { sensitivity: 'base', numeric: true });
            })
            .slice(0, limit);

        res.json({ products, page: 1, pages: 1, total: products.length });
    } catch (error) {
        console.error('Erro na busca rápida de produtos:', error);
        res.status(500).json({ message: 'Erro ao buscar produtos.' });
    }
});
// GET /api/products (pública, listagem com paginação e busca)
router.get('/', async (req, res) => {
    try {
        const { page = 1, limit = 20, search = '', includeHidden = 'false', audience = '', fastMode = 'false' } = req.query;

        let allowHiddenProducts = false;
        if (includeHidden === 'true' || audience === 'pdv') {
            const authenticated = await resolveAuthenticatedUser(req);
            allowHiddenProducts = Boolean(authenticated);
        }

        const query = allowHiddenProducts ? {} : { naoMostrarNoSite: { $ne: true } };

        if (search) {
            const escapeRegex = (value) => String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const normalizedSearch = search.toString().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
            const branches=normalizedSearch.split('+').map(term=>term.trim()).filter(term=>term.replace(/[\s*]/g,'')).map(term=>{
                if(term.includes('*'))return {searchableString:{$regex:term.split('*').map(escapeRegex).join('.*'),$options:'i'}};
                const terms=term.split(/\s+/).filter(Boolean);
                return {$and:terms.map(word=>({searchableString:{$regex:escapeRegex(word),$options:'i'}}))};
            });
            if(branches.length)query.$or=branches;
        }
        const limitValue = Number.isFinite(parseInt(limit, 10)) ? parseInt(limit, 10) : 20;
        const pageValue = Number.isFinite(parseInt(page, 10)) ? parseInt(page, 10) : 1;
        const useFastMode = fastMode === 'true';
        const sortCriteria = useFastMode ? { _id: 1 } : { nome: 1 };

        const products = await Product.find(query)
            .limit(limitValue)
            .skip(limitValue * (pageValue - 1))
            .populate('categorias')
            .sort(sortCriteria)
            .lean();

        const total = await Product.countDocuments(query);

        products.forEach((p) => {
            applyProductImageUrls(p);

            const fractionalStock = p?.fracionado?.ativo
                ? Number(p?.fracionado?.estoqueEquivalente)
                : null;

            if (Number.isFinite(fractionalStock)) {
                p.stock = fractionalStock;
            } else if (Array.isArray(p.estoques) && p.estoques.length > 0) {
                const total = p.estoques.reduce((sum, entry) => {
                    const quantity = Number(entry?.quantidade);
                    return sum + (Number.isFinite(quantity) ? quantity : 0);
                }, 0);
                p.stock = total;
            } else {
                const parsedStock = Number(p.stock);
                p.stock = Number.isFinite(parsedStock) ? parsedStock : 0;
            }
        });

        const exactSearch = search ? search.toString().trim() : '';
        if (exactSearch) {
            const exactFilters = { ...query };
            delete exactFilters.searchableString;
            exactFilters.$or = [
                { cod: exactSearch },
                { codbarras: exactSearch },
                { referencia: exactSearch },
                { codigosComplementares: exactSearch },
                { 'fornecedores.codigoProduto': exactSearch },
            ];

            const exactMatch = await Product.findOne(exactFilters).populate('categorias').lean();
            if (exactMatch) {
                applyProductImageUrls(exactMatch);
                const existingIndex = products.findIndex(
                    (product) => String(product._id) === String(exactMatch._id)
                );
                if (existingIndex >= 0) {
                    const [existing] = products.splice(existingIndex, 1);
                    products.unshift(existing);
                } else {
                    products.unshift(exactMatch);
                    if (products.length > limitValue) {
                        products.pop();
                    }
                }
            }
        }

        res.json({
            products,
            page: pageValue,
            pages: Math.ceil(total / limit),
            total: total
        });
    } catch (error) {
        console.error("Erro ao buscar produtos:", error);
        res.status(500).json({ message: 'Erro no servidor.' });
    }
});

// GET /api/products/destaques (pública)
router.get('/destaques', async (req, res) => {
    try {
        const destaques = await Product.find({
            isDestaque: true,
            naoMostrarNoSite: { $ne: true },
        })
            .sort({ destaqueOrder: 1 })
            .lean();

        destaques.forEach(applyProductImageUrls);
        res.json(destaques);
    } catch (error) {
        res.status(500).json({ message: 'Erro ao buscar produtos em destaque.' });
    }
});

// PUT /api/products/bulk-update-category (restrito)
router.put('/bulk-update-category', requireAuth, authorizeRoles('admin', 'admin_master'), async (req, res) => {
    try {
        const { productIds, newCategoryId, brandName } = req.body;
        if (!productIds || !newCategoryId || !Array.isArray(productIds) || productIds.length === 0) {
            return res.status(400).json({ message: 'Dados inválidos ou nenhum produto selecionado.' });
        }

        const updateOperation = { $addToSet: { categorias: newCategoryId } };
        if (brandName) updateOperation.$set = { marca: brandName };

        const result = await Product.updateMany({ _id: { $in: productIds } }, updateOperation);
        res.json({ message: `${result.modifiedCount} produtos foram atualizados com sucesso.` });
    } catch (error) {
        console.error("Erro ao atualizar produtos em massa:", error);
        res.status(500).json({ message: 'Erro no servidor.' });
    }
});

// PUT /api/products/destaques/order (restrito)
router.put('/destaques/order', requireAuth, authorizeRoles('admin', 'admin_master'), async (req, res) => {
    try {
        const { orderedIds } = req.body;
        if (!Array.isArray(orderedIds)) {
            return res.status(400).json({ message: 'Formato de dados inválido.' });
        }
        await Promise.all(
            orderedIds.map((id, index) =>
                Product.findByIdAndUpdate(id, { destaqueOrder: index + 1 })
            )
        );
        res.json({ message: 'Ordem dos destaques atualizada com sucesso.' });
    } catch (error) {
        res.status(500).json({ message: 'Erro ao reordenar os destaques.' });
    }
});

// GET /api/products/by-barcode/:barcode (pública)
router.get('/by-barcode/:barcode', async (req, res) => {
    try {
        const fullBarcode = req.params.barcode;
        const parts = fullBarcode.split('-');
        const baseBarcode = parts[0];
        const imageIndex = parts.length > 1 ? parseInt(parts[1], 10) - 1 : -1;

        const wantsHidden = req.query?.includeHidden === 'true' || req.query?.audience === 'pdv';
        let allowHidden = false;
        if (wantsHidden) {
            const authenticated = await resolveAuthenticatedUser(req);
            allowHidden = Boolean(authenticated);
        }

        const filters = { codbarras: baseBarcode };
        if (!allowHidden) {
            filters.naoMostrarNoSite = { $ne: true };
        }

        const product = await Product.findOne(filters).populate('categorias').lean();
        if (!product) return res.status(404).json({ message: 'Produto não encontrado.' });

        if (imageIndex >= 0 && product.imagens && product.imagens[imageIndex]) {
            product.imagemPrincipal = product.imagens[imageIndex];
        } else if (!product.imagemPrincipal) {
            product.imagemPrincipal = '/image/placeholder.svg';
        }

        res.json({ products: [product], page: 1, pages: 1, total: 1 });
    } catch (error) {
        console.error("Erro na busca por código de barras:", error);
        res.status(500).json({ message: 'Erro no servidor.' });
    }
});

// GET /api/products/check-unique (pública)
router.get('/check-unique', async (req, res) => {
    try {
        const rawCod = typeof req.query.cod === 'string' ? req.query.cod.trim() : '';
        const rawBarcode = typeof req.query.codbarras === 'string' ? req.query.codbarras.trim() : '';

        if (!rawCod && !rawBarcode) {
            return res.status(400).json({ message: 'Informe o código interno ou o código de barras.' });
        }

        const filters = [];
        if (rawCod) filters.push({ cod: rawCod });
        if (rawBarcode) filters.push({ codbarras: rawBarcode });

        const query = filters.length > 1 ? { $or: filters } : filters[0];

        const product = await Product.findOne(query, { nome: 1, cod: 1, codbarras: 1 }).lean();

        if (!product) {
            return res.json({ exists: false });
        }

        return res.json({
            exists: true,
            product: {
                _id: product._id,
                nome: product.nome,
                cod: product.cod,
                codbarras: product.codbarras,
            },
        });
    } catch (error) {
        console.error('Erro ao verificar duplicidade de produto:', error);
        res.status(500).json({ message: 'Erro no servidor.' });
    }
});

router.get(
    '/search-by-supplier',
    requireAuth,
    authorizeRoles('admin', 'admin_master'),
    async (req, res) => {
        try {
            const supplierCodeCanonical = canonicalSupplierProductCode(req.query?.supplierCode);
            if (!supplierCodeCanonical) {
                return res.status(400).json({ message: 'Informe o código do produto no fornecedor.' });
            }

            const supplierNameCanonical = canonicalSupplierName(req.query?.supplierName);
            const supplierDocumentDigits = normalizeDocumentDigits(req.query?.supplierDocument);

            const supplierCodeRaw = normalizeSupplierString(req.query?.supplierCode);
            const codeRegex = new RegExp(`^${escapeRegExp(supplierCodeRaw)}$`, 'i');

            const candidates = await Product.find({ 'fornecedores.codigoProduto': { $regex: codeRegex } })
                .select(
                    'cod codbarras nome imagemPrincipal imagens marca unidade fornecedores custo venda stock naoMostrarNoSite inativo'
                )
                .lean();

            const match = candidates.find((product) => {
                if (!Array.isArray(product?.fornecedores)) return false;
                return product.fornecedores.some((entry) => {
                    if (canonicalSupplierProductCode(entry?.codigoProduto) !== supplierCodeCanonical) {
                        return false;
                    }

                    if (supplierNameCanonical) {
                        if (canonicalSupplierName(entry?.fornecedor) !== supplierNameCanonical) {
                            return false;
                        }
                    }

                    if (supplierDocumentDigits) {
                        const entryDocument = normalizeDocumentDigits(entry?.documentoFornecedor);
                        if (entryDocument && entryDocument !== supplierDocumentDigits) {
                            return false;
                        }
                    }

                    return true;
                });
            });

            if (!match) {
                // "Nao encontrado" e um resultado esperado no fluxo de importacao,
                // por isso retornamos 200 para evitar ruido no console de rede do navegador.
                return res.json({ product: null, found: false });
            }

            return res.json({ product: match });
        } catch (error) {
            console.error('Erro ao localizar produto pelo fornecedor:', error);
            res.status(500).json({ message: 'Erro ao localizar produto pelo fornecedor.' });
        }
    }
);

// ========================================================================
// ========= FUNÇÃO AUXILIAR PARA BREADCRUMB ===============================
async function getCategoryPath(categoryId) {
    // Primeiro, monta a lista de categorias do nó raiz até a folha
    const nodes = [];
    let currentIdToSearch = categoryId;
    for (let i = 0; i < 10; i++) {
        if (!currentIdToSearch) break;
        const currentCategory = await mongoose.model('Category').findById(currentIdToSearch).lean();
        if (!currentCategory) break;
        nodes.unshift({ nome: currentCategory.nome });
        currentIdToSearch = currentCategory.parent;
    }

    // Em seguida, constrói os hrefs incluindo parent/grandparent quando existirem
    const path = nodes.map((cat, index, arr) => {
        let href = `/pages/menu-departments-item/search.html?category=${encodeURIComponent(cat.nome)}`;
        if (index > 0) {
            href += `&parent=${encodeURIComponent(arr[index - 1].nome)}`;
        }
        if (index > 1) {
            href += `&grandparent=${encodeURIComponent(arr[index - 2].nome)}`;
        }
        return { nome: cat.nome, href };
    });

    return path;
}

// GET /api/products/:id (pública)
router.get(
    '/:id/price-history',
    requireAuth,
    authorizeRoles('admin', 'admin_master'),
    async (req, res) => {
        try {
            const { id } = req.params;
            if (!mongoose.Types.ObjectId.isValid(id)) {
                return res.status(400).json({ message: 'Identificador inválido do produto.' });
            }

            const limitParam = Number.parseInt(req.query?.limit, 10);
            const limit = Number.isNaN(limitParam)
                ? 200
                : Math.min(Math.max(limitParam, 1), 500);

            const productExists = await Product.exists({ _id: id });
            if (!productExists) {
                return res.status(404).json({ message: 'Produto não encontrado.' });
            }

            const historyEntries = await ProductPriceHistory.find({ product: id })
                .sort({ dataAlteracao: -1 })
                .limit(limit)
                .lean();

            const responsePayload = historyEntries.map((entry) => ({
                id: entry._id,
                product: entry.product,
                cod: entry.cod,
                descricao: entry.descricao,
                campo: entry.campo,
                campoChave: entry.campoChave,
                valorAnterior: entry.valorAnterior,
                valorNovo: entry.valorNovo,
                tela: entry.tela,
                autorId: entry.autorId,
                autorNome: entry.autorNome,
                autorEmail: entry.autorEmail,
                autor: entry.autorNome || entry.autorEmail || '',
                dataAlteracao: entry.dataAlteracao,
            }));

            res.json({ items: responsePayload });
        } catch (error) {
            console.error('Erro ao buscar histórico de preços do produto:', error);
            res.status(500).json({ message: 'Erro ao buscar o histórico de preços do produto.' });
        }
    }
);

router.get('/:id', async (req, res) => {
    try {
        const productDocument = await Product.findById(req.params.id)
            .populate('categorias')
            .populate({
                path: 'estoques.deposito',
                populate: { path: 'empresa' }
            })
            .populate('fracionado.itens.produto')
            .lean();
        if (!productDocument) return res.status(404).json({ message: 'Produto não encontrado.' });

        const product = applyFractionalSnapshot(productDocument);

        if (product.categorias && product.categorias.length > 0) {
            const primaryCategory = product.categorias[0];
            product.breadcrumbPath = await getCategoryPath(primaryCategory._id);
        } else {
            product.breadcrumbPath = [];
        }

        res.json(applyProductImageUrls(product));
    } catch (error) {
        console.error("Erro ao buscar produto por ID:", error);
        res.status(500).json({ message: 'Erro no servidor.' });
    }
});

// PUT /api/products/:id (restrito)
const fiscalStatusAllowed = new Set(['pendente', 'parcial', 'aprovado']);

const DEFAULT_PRICE_HISTORY_SCREEN = 'Cadastro de Produto';
const PRICE_HISTORY_SCREEN_MAPPINGS = [
    { pattern: /admin-compras-fornecedor-entrada-nfe/i, label: 'Entrada de NF-e' },
    { pattern: /admin-produtos/i, label: 'Cadastro de Produto' },
];

const sanitizeScreenLabelValue = (value) => {
    if (typeof value !== 'string') return '';
    const trimmed = value.trim();
    if (!trimmed) return '';
    const normalizedWhitespace = trimmed.replace(/\s+/g, ' ');
    const withoutTags = normalizedWhitespace.replace(/[<>]/g, '');
    const withoutControlChars = withoutTags.replace(/[\r\n\t]/g, '');
    return withoutControlChars.slice(0, 120);
};

const resolvePriceHistoryScreen = (req, explicitScreen) => {
    const explicit = sanitizeScreenLabelValue(explicitScreen);
    if (explicit) return explicit;

    const headerCandidate = sanitizeScreenLabelValue(
        req.get('x-price-history-screen')
        || req.get('x-app-screen-name')
        || ''
    );
    if (headerCandidate) return headerCandidate;

    const refererRaw = req.get('referer') || req.get('referrer') || '';
    if (typeof refererRaw === 'string' && refererRaw.trim()) {
        const refererCandidates = [refererRaw.trim()];
        try {
            const parsed = new URL(refererRaw);
            if (parsed.pathname) {
                refererCandidates.push(parsed.pathname);
            }
        } catch (error) {
            // Ignora erros de parsing do referer
        }

        for (const candidate of refererCandidates) {
            const normalized = candidate.toLowerCase();
            for (const mapping of PRICE_HISTORY_SCREEN_MAPPINGS) {
                if (mapping.pattern.test(normalized)) {
                    return mapping.label;
                }
            }
        }
    }

    return DEFAULT_PRICE_HISTORY_SCREEN;
};

const sanitizeFiscalString = (value, fallback = '') => {
    if (typeof value === 'string') return value.trim();
    if (typeof value === 'number') return String(value);
    return fallback;
};

const sanitizeFiscalNumber = (value) => {
    if (value === null || value === undefined || value === '') return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
};

const sanitizeFiscalTax = (tax = {}, existing = {}) => ({
    codigo: sanitizeFiscalString(tax?.codigo, existing?.codigo || ''),
    cst: sanitizeFiscalString(tax?.cst, existing?.cst || ''),
    aliquota: sanitizeFiscalNumber(tax?.aliquota ?? existing?.aliquota ?? null),
    tipoCalculo: sanitizeFiscalString(tax?.tipoCalculo, existing?.tipoCalculo || 'percentual') || 'percentual',
    valorBase: sanitizeFiscalNumber(tax?.valorBase ?? existing?.valorBase ?? null),
});

const sanitizeFiscalCfop = (cfop = {}, existing = {}) => ({
    entrada: sanitizeFiscalString(cfop?.entrada, existing?.entrada || ''),
    dentroEstado: sanitizeFiscalString(cfop?.dentroEstado, existing?.dentroEstado || ''),
    foraEstado: sanitizeFiscalString(cfop?.foraEstado, existing?.foraEstado || ''),
    transferencia: sanitizeFiscalString(cfop?.transferencia, existing?.transferencia || ''),
    devolucao: sanitizeFiscalString(cfop?.devolucao, existing?.devolucao || ''),
    industrializacao: sanitizeFiscalString(cfop?.industrializacao, existing?.industrializacao || ''),
});

const sanitizeFiscalStatus = (value, existing = 'pendente') => {
    const normalized = sanitizeFiscalString(value, existing || 'pendente').toLowerCase();
    return fiscalStatusAllowed.has(normalized) ? normalized : (fiscalStatusAllowed.has(existing) ? existing : 'pendente');
};

const sanitizeFiscalData = (rawFiscal = {}, existingFiscal = {}, updatedBy = '') => ({
    fiscalRuleCode: sanitizeFiscalString(rawFiscal?.fiscalRuleCode ?? rawFiscal?.regraFiscalCodigo, existingFiscal?.fiscalRuleCode || ''),
    fiscalRuleName: sanitizeFiscalString(rawFiscal?.fiscalRuleName ?? rawFiscal?.regraFiscalNome, existingFiscal?.fiscalRuleName || ''),
    origem: sanitizeFiscalString(rawFiscal?.origem, existingFiscal?.origem || '0') || '0',
    cest: sanitizeFiscalString(rawFiscal?.cest, existingFiscal?.cest || ''),
    csosn: sanitizeFiscalString(rawFiscal?.csosn, existingFiscal?.csosn || ''),
    cst: sanitizeFiscalString(rawFiscal?.cst, existingFiscal?.cst || ''),
    cfop: {
        nfe: sanitizeFiscalCfop(rawFiscal?.cfop?.nfe, existingFiscal?.cfop?.nfe || {}),
        nfce: sanitizeFiscalCfop(rawFiscal?.cfop?.nfce, existingFiscal?.cfop?.nfce || {}),
    },
    pis: sanitizeFiscalTax(rawFiscal?.pis, existingFiscal?.pis || {}),
    cofins: sanitizeFiscalTax(rawFiscal?.cofins, existingFiscal?.cofins || {}),
    ipi: {
        cst: sanitizeFiscalString(rawFiscal?.ipi?.cst, existingFiscal?.ipi?.cst || ''),
        codigoEnquadramento: sanitizeFiscalString(rawFiscal?.ipi?.codigoEnquadramento, existingFiscal?.ipi?.codigoEnquadramento || ''),
        aliquota: sanitizeFiscalNumber(rawFiscal?.ipi?.aliquota ?? existingFiscal?.ipi?.aliquota ?? null),
        tipoCalculo: sanitizeFiscalString(rawFiscal?.ipi?.tipoCalculo, existingFiscal?.ipi?.tipoCalculo || 'percentual') || 'percentual',
        valorBase: sanitizeFiscalNumber(rawFiscal?.ipi?.valorBase ?? existingFiscal?.ipi?.valorBase ?? null),
    },
    fcp: {
        indicador: sanitizeFiscalString(rawFiscal?.fcp?.indicador, existingFiscal?.fcp?.indicador || '0') || '0',
        aliquota: sanitizeFiscalNumber(rawFiscal?.fcp?.aliquota ?? existingFiscal?.fcp?.aliquota ?? null),
        aplica: Boolean(rawFiscal?.fcp?.aplica ?? existingFiscal?.fcp?.aplica ?? false),
    },
    ibsCbs: {
        cst: sanitizeFiscalString(rawFiscal?.ibsCbs?.cst, existingFiscal?.ibsCbs?.cst || ''),
        cClassTrib: sanitizeFiscalString(
            rawFiscal?.ibsCbs?.cClassTrib ?? rawFiscal?.ibsCbs?.classificacaoTributaria,
            existingFiscal?.ibsCbs?.cClassTrib || ''
        ),
        pIBSUF: sanitizeFiscalNumber(rawFiscal?.ibsCbs?.pIBSUF ?? existingFiscal?.ibsCbs?.pIBSUF ?? null),
        pIBSMun: sanitizeFiscalNumber(rawFiscal?.ibsCbs?.pIBSMun ?? existingFiscal?.ibsCbs?.pIBSMun ?? null),
        pCBS: sanitizeFiscalNumber(rawFiscal?.ibsCbs?.pCBS ?? existingFiscal?.ibsCbs?.pCBS ?? null),
    },
    status: {
        nfe: sanitizeFiscalStatus(rawFiscal?.status?.nfe, existingFiscal?.status?.nfe || 'pendente'),
        nfce: sanitizeFiscalStatus(rawFiscal?.status?.nfce, existingFiscal?.status?.nfce || 'pendente'),
    },
    atualizadoEm: new Date(),
    atualizadoPor: sanitizeFiscalString(rawFiscal?.atualizadoPor, updatedBy || existingFiscal?.atualizadoPor || ''),
});

router.put('/:id', requireAuth, authorizeRoles('admin', 'admin_master'), async (req, res) => {
    try {
        const payload = req.body || {};
        const inputError = validateProductEdit(payload);
        if (inputError) return res.status(400).json(inputError);
        let editFilter;
        try { editFilter = productEditFilter(req.params.id, payload); }
        catch (error) { return res.status(409).json({ message: error.message }); }
        const priceHistoryScreen = resolvePriceHistoryScreen(req, payload?.priceHistoryScreen);

        const existingProduct = await Product.findById(req.params.id);
        if (!existingProduct) {
            return res.status(404).json({ message: 'Produto não encontrado.' });
        }

        const normalizeString = (value) => (typeof value === 'string' ? value.trim() : '');
        const normalizeDocument = (value) => {
            if (value === null || value === undefined) return '';
            if (typeof value === 'number' && Number.isFinite(value)) {
                return String(value).replace(/\D+/g, '');
            }
            if (typeof value === 'string') {
                return value.trim().replace(/\D+/g, '');
            }
            return String(value).replace(/\D+/g, '');
        };
        const parseDate = (value) => {
            if (!value) return null;
            const parsed = new Date(value);
            return Number.isNaN(parsed.getTime()) ? null : parsed;
        };
        const parseNumber = (value) => {
            if (value === null || value === undefined || value === '') return null;

            if (typeof value === 'number') {
                return Number.isFinite(value) ? value : null;
            }

            if (typeof value === 'string') {
                const normalized = value.trim();
                if (!normalized) return null;

                const usesComma = normalized.includes(',');
                const sanitized = usesComma
                    ? normalized.replace(/\./g, '').replace(',', '.')
                    : normalized;

                const parsed = Number(sanitized);
                return Number.isFinite(parsed) ? parsed : null;
            }

            const parsed = Number(value);
            return Number.isFinite(parsed) ? parsed : null;
        };

        const fornecedores = Array.isArray(payload.fornecedores)
            ? payload.fornecedores
                .map((item) => {
                    const fornecedor = normalizeString(item?.fornecedor);
                    if (!fornecedor) return null;
                    const valorCalculo = parseNumber(item?.valorCalculo);
                    const documentoFornecedor = normalizeDocument(
                        item?.documentoFornecedor ||
                        item?.documento ||
                        item?.supplierDocument ||
                        item?.cnpjFornecedor ||
                        item?.cnpj
                    );
                    return {
                        fornecedor,
                        documentoFornecedor,
                        nomeProdutoFornecedor: normalizeString(item?.nomeProdutoFornecedor),
                        codigoProduto: normalizeString(item?.codigoProduto),
                        unidadeEntrada: normalizeString(item?.unidadeEntrada),
                        tipoCalculo: normalizeString(item?.tipoCalculo),
                        valorCalculo: valorCalculo,
                    };
                })
                .filter(Boolean)
            : [];

        const estoques = Array.isArray(payload.estoques)
            ? payload.estoques
                .map((item) => {
                    const deposito = item?.deposito || item?.depositId;
                    if (!deposito) return null;
                    const quantidade = parseNumber(item?.quantidade);
                    return {
                        deposito,
                        quantidade: quantidade === null ? 0 : quantidade,
                        unidade: normalizeString(item?.unidade),
                    };
                })
                .filter(Boolean)
            : [];

        const updatePayload = {};

        if (payload.nome !== undefined) {
            const normalizedName = normalizeString(payload.nome);
            if (!normalizedName) {
                return res.status(400).json({ message: 'Informe a descrição do produto.' });
            }
            updatePayload.nome = normalizedName;
        }

        if (payload.descricao !== undefined) updatePayload.descricao = payload.descricao;
        if (payload.marca !== undefined) updatePayload.marca = payload.marca;
        if (payload.categorias !== undefined) updatePayload.categorias = Array.isArray(payload.categorias) ? payload.categorias : [];
        if (payload.especificacoes !== undefined) updatePayload.especificacoes = sanitizeProductSpecifications(payload.especificacoes);
        if (payload.unidade !== undefined) updatePayload.unidade = normalizeString(payload.unidade);
        if (payload.referencia !== undefined) updatePayload.referencia = normalizeString(payload.referencia);
        if (payload.dataCadastro !== undefined) updatePayload.dataCadastro = parseDate(payload.dataCadastro);
        if (payload.dataVigencia !== undefined) updatePayload.dataVigencia = parseDate(payload.dataVigencia);
        if (payload.peso !== undefined) updatePayload.peso = parseNumber(payload.peso);
        if (payload.iat !== undefined) updatePayload.iat = normalizeString(payload.iat);
        if (payload.tipoProduto !== undefined) updatePayload.tipoProduto = normalizeString(payload.tipoProduto);
        if (payload.ncm !== undefined) updatePayload.ncm = normalizeString(payload.ncm);
        if (payload.custo !== undefined) updatePayload.custo = parseNumber(payload.custo);
        if (payload.venda !== undefined) updatePayload.venda = parseNumber(payload.venda);
        if (payload.precoClube !== undefined) updatePayload.precoClube = parseNumber(payload.precoClube);
        if (payload.codigosComplementares !== undefined) {
            updatePayload.codigosComplementares = Array.isArray(payload.codigosComplementares)
                ? payload.codigosComplementares.map((code) => normalizeString(code)).filter(Boolean)
                : [];
        }
        if (payload.naoMostrarNoSite !== undefined) {
            updatePayload.naoMostrarNoSite = Boolean(payload.naoMostrarNoSite);
        }
        if (payload.enviarParaIfood !== undefined) {
            updatePayload.enviarParaIfood = Boolean(payload.enviarParaIfood);
        }
        if (payload.semGtin !== undefined) {
            updatePayload.semGtin = Boolean(payload.semGtin);
        }

        const hasSuppliersUpdate = Object.prototype.hasOwnProperty.call(payload, 'fornecedores');
        if (hasSuppliersUpdate) {
            updatePayload.fornecedores = fornecedores;
        }

        const existingCostNumber = Number(existingProduct?.custo);
        const requestedCostNumber = Object.prototype.hasOwnProperty.call(payload, 'custo')
            ? parseNumber(payload.custo)
            : null;
        const parentCostForFraction = Number.isFinite(requestedCostNumber) && requestedCostNumber > 0
            ? requestedCostNumber
            : (Number.isFinite(existingCostNumber) && existingCostNumber > 0 ? existingCostNumber : 0);

        const fractionalResult = await sanitizeFractionalConfig(payload.fracionado, {
            parentProductId: existingProduct._id,
            parentCost: parentCostForFraction,
        });
        if (fractionalResult.errors.length) {
            return res.status(400).json({ message: fractionalResult.errors[0], errors: fractionalResult.errors });
        }

        const fractionalWillBeActive = payload.fracionado !== undefined
            ? Boolean(fractionalResult.config.ativo)
            : Boolean(existingProduct?.fracionado?.ativo);

        const hasStockEntriesUpdate = Object.prototype.hasOwnProperty.call(payload, 'estoques');
        const hasStockTotalUpdate = Object.prototype.hasOwnProperty.call(payload, 'stock');
        const hasFractionalUpdate = Object.prototype.hasOwnProperty.call(payload, 'fracionado');

        if (fractionalWillBeActive) {
            if (hasFractionalUpdate) {
                updatePayload.estoques = [];
            }
            if (hasStockTotalUpdate) {
                const parsedStock = parseNumber(payload.stock);
                updatePayload.stock = parsedStock === null ? 0 : parsedStock;
            }
        } else if (hasStockEntriesUpdate) {
            updatePayload.estoques = estoques;
            if (estoques.length > 0) {
                const totalStock = estoques.reduce((sum, item) => sum + (Number(item.quantidade) || 0), 0);
                updatePayload.stock = totalStock;
            } else if (hasStockTotalUpdate) {
                const parsedStock = parseNumber(payload.stock);
                updatePayload.stock = parsedStock === null ? 0 : parsedStock;
            }
        } else if (hasStockTotalUpdate) {
            const parsedStock = parseNumber(payload.stock);
            updatePayload.stock = parsedStock === null ? 0 : parsedStock;
        }

        if (payload.fracionado !== undefined) {
            updatePayload.fracionado = fractionalResult.config;
            if (fractionalResult.config.ativo && Number.isFinite(fractionalResult.summaryStock)) {
                updatePayload.stock = fractionalResult.summaryStock;
                payload.stock = fractionalResult.summaryStock;
            }
            if (fractionalResult.config.ativo) {
                updatePayload.estoques = [];
            }
        }

        if (payload.fiscal !== undefined) {
            updatePayload.fiscal = sanitizeFiscalData(payload.fiscal, existingProduct?.fiscal || {}, req.user?.id || '');
        }

        if (payload.fiscalPorEmpresa !== undefined) {
            const fiscalPorEmpresaPayload = {};
            if (payload.fiscalPorEmpresa && typeof payload.fiscalPorEmpresa === 'object') {
                Object.entries(payload.fiscalPorEmpresa).forEach(([companyId, fiscalData]) => {
                    if (!companyId) return;
                    fiscalPorEmpresaPayload[companyId] = sanitizeFiscalData(
                        fiscalData,
                        existingProduct?.fiscalPorEmpresa?.[companyId] || {},
                        req.user?.id || ''
                    );
                });
            }
            try { await assertProductFiscalRuleTypes(fiscalPorEmpresaPayload); }
            catch (error) { return res.status(error.statusCode || 400).json({ message: error.message }); }
            updatePayload.fiscalPorEmpresa = fiscalPorEmpresaPayload;
        }

        const normalizePriceValue = (value) => {
            const parsed = parseNumber(value);
            return Number.isFinite(parsed) ? parsed : null;
        };

        const arePricesEqual = (a, b) => {
            if (a === null && b === null) return true;
            if (a === null || b === null) return false;
            return Math.abs(a - b) < 0.000001;
        };

        const priceHistoryChanges = [];
        const registerPriceChange = (key, label, existingValue) => {
            if (!Object.prototype.hasOwnProperty.call(payload, key)) return;
            const previousValue = normalizePriceValue(existingValue);
            const newValue = normalizePriceValue(payload[key]);
            if (arePricesEqual(previousValue, newValue)) return;
            priceHistoryChanges.push({
                campo: label,
                campoChave: key,
                valorAnterior: previousValue,
                valorNovo: newValue,
            });
        };

        registerPriceChange('custo', 'Preço de Custo', existingProduct.custo);
        registerPriceChange('venda', 'Preço de Venda', existingProduct.venda);
        registerPriceChange('precoClube', 'Preço Promocional', existingProduct.precoClube);

        let priceHistoryAuthor = {
            autorId: null,
            autorNome: '',
            autorEmail: '',
        };

        if (priceHistoryChanges.length > 0 && req.user?.id) {
            priceHistoryAuthor = {
                autorId: req.user.id,
                autorNome: '',
                autorEmail: req.user.email || '',
            };
            try {
                const authorDoc = await User.findById(req.user.id).select('nomeCompleto razaoSocial apelido email');
                if (authorDoc) {
                    const resolvedName = normalizeString(
                        authorDoc.nomeCompleto
                        || authorDoc.razaoSocial
                        || authorDoc.apelido
                    );
                    priceHistoryAuthor.autorNome = resolvedName || '';
                    priceHistoryAuthor.autorEmail = authorDoc.email || priceHistoryAuthor.autorEmail;
                }
            } catch (authorError) {
                console.warn('Não foi possível identificar o autor da alteração de preço.', authorError);
            }
        }

        const buildPriceHistoryEntries = (productSnapshot) => {
            if (!priceHistoryChanges.length) return [];
            const targetProduct = productSnapshot || existingProduct;
            const resolvedCod = normalizeString(targetProduct?.cod || existingProduct?.cod || '');
            const resolvedName = targetProduct?.nome || existingProduct?.nome || '';
            return priceHistoryChanges.map((change) => ({
                product: targetProduct?._id || existingProduct?._id,
                cod: resolvedCod,
                descricao: resolvedName,
                campo: change.campo,
                campoChave: change.campoChave,
                valorAnterior: change.valorAnterior,
                valorNovo: change.valorNovo,
                tela: priceHistoryScreen || DEFAULT_PRICE_HISTORY_SCREEN,
                autorId: priceHistoryAuthor.autorId,
                autorNome: priceHistoryAuthor.autorNome,
                autorEmail: priceHistoryAuthor.autorEmail,
            }));
        };

        const searchData = buildProductSearchData({
            ...(existingProduct.toObject ? existingProduct.toObject() : existingProduct),
            ...updatePayload,
        });
        updatePayload.searchableString = searchData.text;
        updatePayload.searchTokens = searchData.tokens;
        updatePayload.searchTokenPrefixes = searchData.prefixes;
        // Evita reutilizar o mesmo timestamp em duas gravações no mesmo milissegundo.
        if (editFilter.updatedAt) updatePayload.updatedAt = new Date(Math.max(Date.now(), editFilter.updatedAt.getTime() + 1));
        const saveProductEdit = async (session) => {
        const updatedProduct = await Product.findOneAndUpdate(
            editFilter,
            updatePayload,
            { new: true, runValidators: true, ...(session ? { session } : {}), ...(editFilter.updatedAt ? { timestamps: false } : {}) }
        );
        if (!updatedProduct) {
            return null;
        }

        if (updatedProduct?._id) {
            const oldStockByDeposit = new Map();
            const newStockByDeposit = new Map();

            if (Array.isArray(existingProduct?.estoques)) {
                existingProduct.estoques.forEach((entry) => {
                    const depositId = entry?.deposito ? String(entry.deposito) : '';
                    if (!depositId) return;
                    oldStockByDeposit.set(depositId, Number(entry?.quantidade) || 0);
                });
            }

            if (Array.isArray(updatedProduct?.estoques)) {
                updatedProduct.estoques.forEach((entry) => {
                    const depositId = entry?.deposito ? String(entry.deposito) : '';
                    if (!depositId) return;
                    newStockByDeposit.set(depositId, Number(entry?.quantidade) || 0);
                });
            }

            const touchedDeposits = new Set([
                ...oldStockByDeposit.keys(),
                ...newStockByDeposit.keys(),
            ]);

            for (const depositId of touchedDeposits) {
                const previousStock = Number(oldStockByDeposit.get(depositId) || 0);
                const currentStock = Number(newStockByDeposit.get(depositId) || 0);
                const quantityDelta = Math.round((currentStock - previousStock) * 1_000_000) / 1_000_000;
                if (Math.abs(quantityDelta) <= 0.0000005) continue;

                await logInventoryMovement({
                    session,
                    movementDate: new Date(),
                    productId: updatedProduct._id,
                    productCode: updatedProduct.cod || '',
                    productName: updatedProduct.nome || '',
                    depositId,
                    operation: quantityDelta > 0 ? 'entrada' : 'saida',
                    previousStock,
                    quantityDelta,
                    currentStock,
                    unitCost: Number.isFinite(Number(updatedProduct?.custo)) ? Number(updatedProduct.custo) : null,
                    sourceModule: 'compras.estoque',
                    sourceScreen: 'Cadastro de Produtos',
                    sourceAction: 'edicao_manual_produto',
                    sourceType: 'manual_product_stock_edit',
                    referenceDocument: String(updatedProduct._id),
                    userId: req.user?.id,
                    userName: normalizeString(req.user?.nomeCompleto || req.user?.apelido || req.user?.name || ''),
                    userEmail: normalizeString(req.user?.email || ''),
                    metadata: {
                        route: 'PUT /api/products/:id',
                    },
                });
            }

            if (
                touchedDeposits.size === 0 &&
                Object.prototype.hasOwnProperty.call(updatePayload, 'stock')
            ) {
                const previousStock = Number(existingProduct?.stock) || 0;
                const currentStock = Number(updatedProduct?.stock) || 0;
                const quantityDelta = Math.round((currentStock - previousStock) * 1_000_000) / 1_000_000;
                if (Math.abs(quantityDelta) > 0.0000005) {
                    await logInventoryMovement({
                        session,
                        movementDate: new Date(),
                        productId: updatedProduct._id,
                        productCode: updatedProduct.cod || '',
                        productName: updatedProduct.nome || '',
                        depositId: null,
                        operation: quantityDelta > 0 ? 'entrada' : 'saida',
                        previousStock,
                        quantityDelta,
                        currentStock,
                        unitCost: Number.isFinite(Number(updatedProduct?.custo)) ? Number(updatedProduct.custo) : null,
                        sourceModule: 'compras.estoque',
                        sourceScreen: 'Cadastro de Produtos',
                        sourceAction: 'edicao_manual_produto',
                        sourceType: 'manual_product_stock_edit_total',
                        referenceDocument: String(updatedProduct._id),
                        userId: req.user?.id,
                        userName: normalizeString(req.user?.nomeCompleto || req.user?.apelido || req.user?.name || ''),
                        userEmail: normalizeString(req.user?.email || ''),
                        metadata: {
                            route: 'PUT /api/products/:id',
                        },
                    });
                }
            }
        }

        return updatedProduct;
        };
        const editsStock = Object.hasOwn(updatePayload, 'estoques') || Object.hasOwn(updatePayload, 'stock');
        const updatedProduct = editsStock ? await mongoose.connection.transaction(saveProductEdit) : await saveProductEdit();
        if (!updatedProduct) {
            return res.status(409).json({ message: 'Este produto foi alterado desde que você o abriu. Suas alterações não foram gravadas. Recarregue e confira os dados atuais.' });
        }
        if (priceHistoryChanges.length > 0) {
            try {
                const historyEntries = buildPriceHistoryEntries(updatedProduct);
                if (historyEntries.length > 0) {
                    await ProductPriceHistory.insertMany(historyEntries);
                }
            } catch (historyError) {
                console.error('Erro ao registrar histórico de preços do produto:', historyError);
            }
        }

        if (updatedProduct?._id) {
            try {
                await recalculateFractionalStockForProduct(updatedProduct._id);
            } catch (recalculateError) {
                console.error('Erro ao sincronizar o estoque fracionado do produto atualizado.', recalculateError);
            }
            try {
                await refreshParentFractionalStocks(updatedProduct._id);
            } catch (cascadeError) {
                console.error('Erro ao sincronizar o estoque fracionado dos produtos pai vinculados.', cascadeError);
            }
        }

        const populatedProduct = await Product.findById(req.params.id)
            .populate('categorias')
            .populate({
                path: 'estoques.deposito',
                populate: { path: 'empresa' }
            })
            .populate('fracionado.itens.produto')
            .lean();

        res.json(applyFractionalSnapshot(populatedProduct));
    } catch (error) {
        console.error("Erro ao atualizar produto:", error);
        if (error?.code === 11000) return res.status(409).json({ message: 'Código interno ou código de barras já utilizado por outro produto.' });
        if (error?.name === 'ValidationError') return res.status(400).json({ message: 'Revise os dados informados: ' + error.message });
        res.status(500).json({ message: 'Erro no servidor.' });
    }
});

const normalizeSupplierString = (value) => {
    if (typeof value === 'string') return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    return '';
};

const canonicalSupplierName = (value) => {
    const normalized = normalizeSupplierString(value);
    if (!normalized) return '';
    return normalized
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toUpperCase();
};

const canonicalSupplierProductCode = (value) => normalizeSupplierString(value).toUpperCase();

const normalizeDocumentDigits = (value) => normalizeSupplierString(value).replace(/\D+/g, '');

const escapeRegExp = (value = '') => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const parseNullableNumber = (value) => {
    if (value === null || value === undefined || value === '') return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
};

const mapSupplierEntriesToPlainObject = (entries = []) =>
    entries.map((entry) => (typeof entry?.toObject === 'function' ? entry.toObject() : { ...entry }));

router.post(
    '/:id/suppliers/link',
    requireAuth,
    authorizeRoles('admin', 'admin_master'),
    async (req, res) => {
        try {
            const productId = req.params.id;
            const product = await Product.findById(productId);
            if (!product) {
                return res.status(404).json({ message: 'Produto não encontrado.' });
            }

            const supplierName = normalizeSupplierString(req.body?.fornecedor);
            const supplierProductCode = normalizeSupplierString(req.body?.codigoProduto);
            if (!supplierProductCode) {
                return res
                    .status(400)
                    .json({ message: 'Informe o código do produto no fornecedor.' });
            }
            if (!supplierName) {
                return res.status(400).json({ message: 'Informe o nome do fornecedor.' });
            }

            const supplierDocumentDigits = normalizeDocumentDigits(
                req.body?.documentoFornecedor ||
                req.body?.supplierDocument ||
                req.body?.documento ||
                req.body?.cnpjFornecedor ||
                req.body?.cnpj
            );
            const supplierProductName = normalizeSupplierString(req.body?.nomeProdutoFornecedor);
            const supplierUnit = normalizeSupplierString(req.body?.unidadeEntrada);
            const supplierCalcType = normalizeSupplierString(req.body?.tipoCalculo);
            const supplierCalcValue = parseNullableNumber(req.body?.valorCalculo);

            const suppliers = Array.isArray(product.fornecedores)
                ? [...product.fornecedores]
                : [];
            const normalizedSupplierName = canonicalSupplierName(supplierName);
            const normalizedSupplierCode = canonicalSupplierProductCode(supplierProductCode);
            const existingIndex = suppliers.findIndex((entry) => {
                if (canonicalSupplierProductCode(entry?.codigoProduto) !== normalizedSupplierCode) {
                    return false;
                }
                const entryDocumentDigits = normalizeDocumentDigits(entry?.documentoFornecedor);
                if (supplierDocumentDigits && entryDocumentDigits) {
                    return entryDocumentDigits === supplierDocumentDigits;
                }
                return canonicalSupplierName(entry?.fornecedor) === normalizedSupplierName;
            });

            if (existingIndex >= 0) {
                const existingEntry = suppliers[existingIndex];
                let changed = false;

                if (normalizeSupplierString(existingEntry?.fornecedor) !== supplierName) {
                    existingEntry.fornecedor = supplierName;
                    changed = true;
                }

                if (supplierDocumentDigits) {
                    const entryDocumentDigits = normalizeDocumentDigits(existingEntry?.documentoFornecedor);
                    if (entryDocumentDigits !== supplierDocumentDigits) {
                        existingEntry.documentoFornecedor = supplierDocumentDigits;
                        changed = true;
                    }
                }

                if (supplierProductName) {
                    const normalizedExistingName = normalizeSupplierString(
                        existingEntry?.nomeProdutoFornecedor
                    );
                    if (normalizedExistingName !== supplierProductName) {
                        existingEntry.nomeProdutoFornecedor = supplierProductName;
                        changed = true;
                    }
                }

                if (supplierUnit) {
                    if (normalizeSupplierString(existingEntry?.unidadeEntrada) !== supplierUnit) {
                        existingEntry.unidadeEntrada = supplierUnit;
                        changed = true;
                    }
                }

                if (supplierCalcType) {
                    if (normalizeSupplierString(existingEntry?.tipoCalculo) !== supplierCalcType) {
                        existingEntry.tipoCalculo = supplierCalcType;
                        changed = true;
                    }
                }

                if (req.body?.valorCalculo !== undefined) {
                    if (supplierCalcValue !== null) {
                        if (!Number.isFinite(existingEntry?.valorCalculo) || existingEntry.valorCalculo !== supplierCalcValue) {
                            existingEntry.valorCalculo = supplierCalcValue;
                            changed = true;
                        }
                    } else if (existingEntry?.valorCalculo !== null && existingEntry?.valorCalculo !== undefined) {
                        existingEntry.valorCalculo = null;
                        changed = true;
                    }
                }

                if (changed) {
                    suppliers[existingIndex] = existingEntry;
                    product.fornecedores = suppliers;
                    product.markModified('fornecedores');
                    await product.save();
                }

                return res.json({
                    linked: true,
                    updated: changed,
                    fornecedor: mapSupplierEntriesToPlainObject([suppliers[existingIndex]])[0],
                    fornecedores: mapSupplierEntriesToPlainObject(product.fornecedores),
                });
            }

            const newEntry = {
                fornecedor: supplierName,
                documentoFornecedor: supplierDocumentDigits,
                nomeProdutoFornecedor: supplierProductName,
                codigoProduto: supplierProductCode,
                unidadeEntrada: supplierUnit,
                tipoCalculo: supplierCalcType,
                valorCalculo: supplierCalcValue,
            };

            suppliers.push(newEntry);
            product.fornecedores = suppliers;
            product.markModified('fornecedores');
            await product.save();

            return res.status(201).json({
                linked: true,
                created: true,
                fornecedor: mapSupplierEntriesToPlainObject([newEntry])[0],
                fornecedores: mapSupplierEntriesToPlainObject(product.fornecedores),
            });
        } catch (error) {
            console.error('Erro ao vincular fornecedor ao produto:', error);
            res.status(500).json({ message: 'Erro ao vincular fornecedor ao produto.' });
        }
    }
);

// POST /api/products/:id/destaque (restrito)
router.post('/:id/destaque', requireAuth, authorizeRoles('admin', 'admin_master'), async (req, res) => {
    try {
        const highestOrder = await Product.findOne({ isDestaque: true }).sort({ destaqueOrder: -1 });
        const newOrder = highestOrder ? highestOrder.destaqueOrder + 1 : 1;
        const product = await Product.findByIdAndUpdate(
            req.params.id,
            { isDestaque: true, destaqueOrder: newOrder },
            { new: true }
        );
        if (!product) return res.status(404).json({ message: 'Produto não encontrado.' });
        res.json(product);
    } catch (error) {
        res.status(500).json({ message: 'Erro ao marcar produto como destaque.' });
    }
});

// DELETE /api/products/:id/destaque (restrito)
router.delete('/:id/destaque', requireAuth, authorizeRoles('admin', 'admin_master'), async (req, res) => {
    try {
        const product = await Product.findByIdAndUpdate(
            req.params.id,
            { isDestaque: false, destaqueOrder: 0 },
            { new: true }
        );
        if (!product) return res.status(404).json({ message: 'Produto não encontrado.' });
        res.json({ message: 'Produto removido dos destaques.' });
    } catch (error) {
        res.status(500).json({ message: 'Erro ao remover produto dos destaques.' });
    }
});

// POST /api/products/by-ids (restrito)
router.post('/by-ids', requireAuth, async (req, res) => {
    try {
        const { ids } = req.body;
        const products = await Product.find({ _id: { $in: ids } });
        res.json(products);
    } catch (error) {
        res.status(500).json({ message: 'Erro ao buscar produtos.' });
    }
});

// POST /api/products/:id/upload (restrito)
router.post('/:id/upload', requireAuth, authorizeRoles('admin', 'admin_master'), upload.array('imagens', 10), async (req, res) => {
    const tempFiles = Array.isArray(req.files) ? req.files : [];
    const uploadedR2Keys = [];

    const cleanupTempUploads = async () => {};

    try {
        const product = await Product.findById(req.params.id);
        if (!product) {
            await cleanupTempUploads();
            return res.status(404).send('Produto não encontrado');
        }

        if (!isR2Configured()) {
            await cleanupTempUploads();
            return res.status(500).json({ message: 'Armazenamento externo não está configurado (Cloudflare).' });
        }

        if (!tempFiles.length) {
            return res.status(400).json({ message: 'Nenhuma imagem foi recebida para upload.' });
        }

        const barcodeSegment = sanitizeBarcodeSegment(product.codbarras || product.cod || product._id);
        let imageCounter = Array.isArray(product.imagens) ? product.imagens.length : 0;

        const newImagePaths = [];
        const uploadResults = [];

        for (const file of tempFiles) {
            imageCounter += 1;
            const newFilename = buildProductImageFileName({
                barcode: barcodeSegment,
                sequence: imageCounter,
                originalName: file.originalname,
            });

            const fileBuffer = Buffer.isBuffer(file?.buffer) ? file.buffer : null;
            if (!fileBuffer || !fileBuffer.length) {
                uploadResults.push({
                    status: 'error',
                    originalName: file?.originalname || '',
                    message: 'Falha ao ler o arquivo enviado em memoria.',
                });
                continue;
            }

            if (isR2Configured()) {
                const r2Key = buildProductImageR2Key(barcodeSegment, newFilename);
                let r2UploadResult = null;
                let r2ErrorMessage = '';

                try {
                    r2UploadResult = await uploadBufferToR2(fileBuffer, {
                        key: r2Key,
                        contentType: file.mimetype || 'application/octet-stream',
                    });
                } catch (r2Error) {
                    r2ErrorMessage = r2Error?.message || 'Erro desconhecido ao enviar para o Cloudflare R2.';
                    console.error('Falha ao enviar imagem de produto para o Cloudflare R2:', r2Error);
                }

                if (!r2UploadResult) {
                    uploadResults.push({
                        status: 'error',
                        originalName: file?.originalname || '',
                        message: r2ErrorMessage || 'Não foi possível concluir o upload para o Cloudflare R2.',
                    });
                    continue;
                }

                const resolvedKey = r2UploadResult?.key || r2Key;
                const publicPath = r2UploadResult?.url || buildR2PublicUrl(resolvedKey);
                uploadedR2Keys.push(resolvedKey);
                newImagePaths.push(publicPath);
                uploadResults.push({
                    status: 'success',
                    originalName: file?.originalname || '',
                    storedFileName: newFilename,
                    r2Key: resolvedKey,
                    publicPath,
                });
                continue;
            }
        }

        if (!newImagePaths.length) {
            await cleanupTempUploads();
            return res.status(500).json({
                message: 'Não foi possível enviar as imagens selecionadas.',
                results: uploadResults,
            });
        }

        product.imagens = Array.isArray(product.imagens) ? product.imagens : [];
        product.imagens.push(...newImagePaths);
        if (!product.imagemPrincipal || product.imagemPrincipal.includes('placeholder')) {
            product.imagemPrincipal = newImagePaths[0];
        }

        await product.save();

        await cleanupTempUploads();

        const responseProduct = typeof product.toObject === 'function' ? product.toObject() : product;
        responseProduct._uploadedImages = newImagePaths;
        responseProduct._uploadResults = uploadResults;

        const hasErrors = uploadResults.some((result) => result.status === 'error');
        const statusCode = hasErrors ? 207 : 200;

        res.status(statusCode).json(responseProduct);
    } catch (error) {
        console.error("Erro no upload de imagens:", error);

        await cleanupTempUploads();

        if (uploadedR2Keys.length) {
            await Promise.allSettled(uploadedR2Keys.map((key) => deleteObjectFromR2(key)));
        }
        res.status(500).send('Erro no servidor');
    }
});

// DELETE /api/products/:productId/images (restrito)
router.patch(
    '/:productId/images/order',
    requireAuth,
    authorizeRoles('admin', 'admin_master'),
    async (req, res) => {
        try {
            const { productId } = req.params;
            const receivedOrder = Array.isArray(req.body?.imagens) ? req.body.imagens : null;

            if (!receivedOrder) {
                return res.status(400).json({ message: 'É necessário informar a nova ordem das imagens.' });
            }

            const product = await Product.findById(productId);
            if (!product) {
                return res.status(404).json({ message: 'Produto não encontrado.' });
            }

            const currentImages = Array.isArray(product.imagens)
                ? product.imagens.map((url) => (typeof url === 'string' ? url.trim() : '')).filter(Boolean)
                : [];

            if (currentImages.length === 0) {
                return res.status(400).json({ message: 'O produto não possui imagens para reordenar.' });
            }

            const sanitizedReceived = receivedOrder
                .map((url) => (typeof url === 'string' ? url.trim() : ''))
                .filter(Boolean);

            if (sanitizedReceived.length === 0) {
                return res.status(400).json({ message: 'A nova ordem não contém imagens válidas.' });
            }

            const validOrder = [];
            const seen = new Set();

            for (const url of sanitizedReceived) {
                if (seen.has(url)) continue;
                if (currentImages.includes(url)) {
                    validOrder.push(url);
                    seen.add(url);
                }
            }

            for (const url of currentImages) {
                if (!seen.has(url)) {
                    validOrder.push(url);
                    seen.add(url);
                }
            }

            if (validOrder.length === 0) {
                return res.status(400).json({ message: 'Não foi possível aplicar a nova ordem informada.' });
            }

            product.imagens = validOrder;
            if (validOrder.length > 0) {
                product.imagemPrincipal = validOrder[0];
            } else if (!product.imagemPrincipal || product.imagemPrincipal.includes('placeholder')) {
                product.imagemPrincipal = '/image/placeholder.svg';
            }

            await product.save();

            res.json({
                message: 'Ordem das imagens atualizada com sucesso.',
                imagens: product.imagens,
                imagemPrincipal: product.imagemPrincipal,
            });
        } catch (error) {
            console.error('Erro ao atualizar a ordem das imagens:', error);
            res.status(500).json({ message: 'Erro ao atualizar a ordem das imagens do produto.' });
        }
    }
);

router.delete('/:productId/images', requireAuth, authorizeRoles('admin', 'admin_master'), async (req, res) => {
    try {
        const { productId } = req.params;
        const { imageUrl } = req.body;
        if (!imageUrl) return res.status(400).json({ message: 'O URL da imagem é obrigatório.' });
        
        const product = await Product.findById(productId);
        if (!product) return res.status(404).json({ message: 'Produto não encontrado.' });

        product.imagens.pull(imageUrl);
        try {
            const r2Key = parseKeyFromPublicUrl(imageUrl);
            if (r2Key) {
                await deleteObjectFromR2(r2Key);
            }
        } catch (fileError) {
            console.warn('Falha ao remover arquivo do Cloudflare R2 ao apagar URL:', fileError);
        }
        if (product.imagemPrincipal === imageUrl) {
            product.imagemPrincipal = product.imagens.length > 0 ? product.imagens[0] : '/image/placeholder.svg';
        }
        await product.save();
        res.json({ message: 'Imagem apagada com sucesso.', product });
    } catch (error) {
        console.error("Erro ao apagar a imagem:", error);
        res.status(500).json({ message: 'Erro no servidor ao apagar a imagem.' });
    }
});

// DELETE /api/products/:productId/categories/:categoryId (restrito)
router.delete('/:productId/categories/:categoryId', requireAuth, authorizeRoles('admin', 'admin_master'), async (req, res) => {
    const { productId, categoryId } = req.params;
    try {
        const product = await Product.findByIdAndUpdate(productId, { $pull: { categorias: categoryId } }, { new: true });
        if (!product) return res.status(404).json({ message: 'Produto não encontrado.' });
        res.json({ message: 'Categoria removida com sucesso.' });
    } catch (error) {
        console.error('Erro ao remover categoria do produto:', error);
        res.status(500).json({ message: 'Erro ao remover categoria do produto.' });
    }
});

// DELETE /api/products/:id (restrito)
router.delete('/:id', requireAuth, authorizeRoles('admin', 'admin_master'), async (req, res) => {
    try {
        const { id } = req.params;
        const product = await Product.findById(id);

        if (!product) {
            return res.status(404).json({ message: 'Produto não encontrado.' });
        }

        const productId = product._id;
        const productIdString = productId.toString();
        const productIdCandidates = [productId, productIdString];

        const basePaths = [
            'completedSales.items',
            'completedSales.receiptSnapshot.itens',
            'completedSales.receiptSnapshot.items',
            'completedSales.fiscalItemsSnapshot',
            'completedSales.fiscalItemsSnapshot.itens',
            'completedSales.fiscalItemsSnapshot.items',
        ];

        const propertyVariants = [
            'productSnapshot._id',
            'productSnapshot.id',
            'productSnapshot.productId',
            'productSnapshot.product_id',
            'productSnapshot.produtoId',
            'productSnapshot.produto_id',
            'productId',
            'product_id',
            'produtoId',
            'produto_id',
            'id',
            'product',
            'produto',
        ];

        const salesLinkQuery = [{ 'inventoryMovements.items.product': productId }];

        for (const basePath of basePaths) {
            for (const variant of propertyVariants) {
                salesLinkQuery.push({ [`${basePath}.${variant}`]: { $in: productIdCandidates } });
            }
        }

        const hasSalesLinks = await PdvState.exists({ $or: salesLinkQuery });

        if (hasSalesLinks) {
            return res.status(409).json({ message: 'Não é possível excluir produtos que possuam vendas registradas.' });
        }

        const imagePaths = new Set();

        if (typeof product.imagemPrincipal === 'string' && product.imagemPrincipal && !product.imagemPrincipal.includes('placeholder')) {
            imagePaths.add(product.imagemPrincipal);
        }

        if (Array.isArray(product.imagens)) {
            product.imagens
                .filter((imagePath) => typeof imagePath === 'string' && imagePath && !imagePath.includes('placeholder'))
                .forEach((imagePath) => imagePaths.add(imagePath));
        }

        await product.deleteOne();

        for (const imagePath of imagePaths) {
            try {
                const r2Key = parseKeyFromPublicUrl(imagePath);
                if (r2Key) {
                    await deleteObjectFromR2(r2Key);
                }
            } catch (fileError) {
                console.warn(`Não foi possível remover a imagem ${imagePath}:`, fileError);
            }
        }

        res.json({ message: 'Produto removido com sucesso.' });
    } catch (error) {
        console.error('Erro ao apagar produto:', error);
        res.status(500).json({ message: 'Erro ao apagar produto.' });
    }
});

module.exports = router;
