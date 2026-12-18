document.addEventListener('DOMContentLoaded', () => {
    
    // --- REFERENCIAS AO DOM ---
    const form = document.getElementById('edit-product-form');
    let hasPendingChanges = false;
    let savingProduct = false;
    let loadingProduct = false;
    let productLoadSequence = 0;
    let loadedInventory = null;
    let loadedFraction = null;
    const allowDiscardChanges = () => !savingProduct && !loadingProduct && (!hasPendingChanges || window.confirm('Há alterações não salvas. Deseja descartá-las?'));
    window.addEventListener('beforeunload', (event) => {
        if (!hasPendingChanges && !savingProduct) return;
        event.preventDefault();
        event.returnValue = '';
    });
    const saveStatus = document.getElementById('product-save-status');
    const setSaveStatus = (message, state = 'idle') => {
        if (!saveStatus) return;
        saveStatus.textContent = message;
        saveStatus.dataset.state = state;
    };
    const submitButton = form?.querySelector('button[type="submit"]')
        || document.querySelector('button[type="submit"][form="edit-product-form"]');
    const clearFormButton = document.getElementById('clear-form-button');
    const imageUploadInput = document.getElementById('imageUpload');
    const imageUploadDropzone = document.getElementById('image-upload-dropzone');
    const existingImagesGrid = document.getElementById('existing-images-grid');
    const imageOrderStatus = document.getElementById('image-order-status');
    const pageTitle = document.getElementById('product-page-title');
    const pageDescription = document.getElementById('product-page-description');
    const categoryTagsContainer = document.getElementById('category-tags-container');
    const addCategoryBtn = document.getElementById('add-category-btn');
    const categoryModal = document.getElementById('category-modal');
    const categoryTreeContainer = document.getElementById('category-tree-container');
    const categorySearchInput = document.getElementById('category-search-input');
    const saveCategoryModalBtn = document.getElementById('save-category-modal-btn');
    const cancelCategoryModalBtn = document.getElementById('cancel-category-modal-btn');
    const closeCategoryModalBtn = document.getElementById('close-category-modal-btn');
    const supplierNameInput = document.getElementById('supplier-name');
    const supplierProductNameInput = document.getElementById('supplier-product-name');
    const supplierProductCodeInput = document.getElementById('supplier-product-code');
    const supplierEntryUnitSelect = document.getElementById('supplier-entry-unit');
    const supplierCalcTypeSelect = document.getElementById('supplier-calc-type');
    const supplierCalcValueInput = document.getElementById('supplier-calc-value');
    const addSupplierBtn = document.getElementById('add-supplier-btn');
    const supplierListContainer = document.getElementById('supplier-list');
    const supplierSuggestionsContainer = document.getElementById('supplier-suggestions');
    const depositTableBody = document.getElementById('deposit-stock-tbody');
    const depositEmptyState = document.getElementById('deposit-empty-state');
    const depositTableWrapper = document.getElementById('deposit-table-wrapper');
    const depositTotalDisplay = document.getElementById('deposit-total-display');
    const skuInput = document.getElementById('cod');
    const nameInput = document.getElementById('nome');
    const barcodeInput = document.getElementById('codbarras');
    const barcodeMainInput = document.getElementById('spec-codbarras');
    const barcodeAddButton = document.getElementById('barcode-add-btn');
    const barcodeListBody = document.getElementById('barcode-list-body');
    const barcodeListEmpty = document.getElementById('barcode-list-empty');
    const barcodeAdditionalField = document.getElementById('barcode-additional');
    const detailedDescriptionInput = document.getElementById('descricao');
    const vigenciaInput = document.getElementById('data-vigencia');
    const unitSelect = document.getElementById('unidade');
    const inactiveCheckbox = document.getElementById('inativo');
    const semGtinCheckbox = document.getElementById('sem-gtin');
    const hideOnSiteCheckbox = document.getElementById('hide-on-site');
    const sendToIfoodCheckbox = document.getElementById('send-to-ifood');
    const fractionedCheckbox = document.getElementById('fractioned-toggle');
    const fractionTabTrigger = document.getElementById('tab-fraction-trigger');
    const fractionTabPanel = document.getElementById('tab-fraction');
    const fractionChildSearchInput = document.getElementById('fraction-child-search');
    const fractionChildSuggestions = document.getElementById('fraction-child-suggestions');
    const fractionChildTableBody = document.getElementById('fraction-child-tbody');
    const fractionChildEmptyState = document.getElementById('fraction-child-empty');
    const fractionSummaryCost = document.getElementById('fraction-summary-cost');
    const fractionSummaryStock = document.getElementById('fraction-summary-stock');
    const fractionChildCreateDescriptionInput = document.getElementById('fraction-new-description');
    const fractionChildCreateUnitSelect = document.getElementById('fraction-new-unit');
    const fractionChildCreateBarcodeInput = document.getElementById('fraction-new-barcode');
    const fractionChildCreateButton = document.getElementById('fraction-create-child-btn');
    const fractionChildCreateButtonDefaultHtml = fractionChildCreateButton?.innerHTML || '';
    const fiscalCompanySelect = document.getElementById('fiscal-company-select');
    const fiscalCompanySummary = document.getElementById('fiscal-company-summary');
    const fiscalRuleSelect = document.getElementById('fiscal-rule-select');
    const fiscalRuleHint = document.getElementById('fiscal-rule-hint');
    const fiscalRulesHead = document.getElementById('fiscal-rules-head');
    const fiscalRulesBody = document.getElementById('fiscal-rules-body');
    const fiscalRulesEmpty = document.getElementById('fiscal-rules-empty');
    const deleteProductButton = document.getElementById('delete-product-button');
    const priceHistoryButton = document.getElementById('open-price-history-btn');
    const priceHistoryModal = document.getElementById('price-history-modal');
    const priceHistorySearchInput = document.getElementById('price-history-search');
    const priceHistoryFieldFilter = document.getElementById('price-history-field-filter');
    const priceHistoryScreenFilter = document.getElementById('price-history-screen-filter');
    const priceHistoryAuthorFilter = document.getElementById('price-history-author-filter');
    const priceHistoryTableBody = document.getElementById('price-history-table-body');
    const priceHistoryLoadingState = document.getElementById('price-history-loading-state');
    const priceHistoryEmptyState = document.getElementById('price-history-empty-state');
    const priceHistoryErrorState = document.getElementById('price-history-error-state');
    const priceHistoryModalCloseButtons = Array.from(document.querySelectorAll('[data-close-price-history-modal]'));
    const productSearchModal = document.getElementById('product-search-modal');
    const productSearchInput = document.getElementById('product-search-input');
    const productSearchButton = document.getElementById('product-search-button');
    const productSearchResultsBody = document.getElementById('product-search-results');
    const productSearchCloseButtons = Array.from(document.querySelectorAll('[data-close-product-search-modal]'));
    const productSearchFilterInputs = new Map();
    const productSearchSortButtonsMeta = new Map();
    const productSearchSortHeaders = new Map();
    const priceHistoryColumnFilterInputs = new Map();
    const priceHistorySortButtonsMeta = new Map();
    const priceHistorySortHeaders = new Map();
    const PRICE_HISTORY_SCREEN_HEADER = 'X-Price-History-Screen';
    const PRICE_HISTORY_SCREEN_NAME = 'Cadastro de Produto';
    const PRICE_HISTORY_DEFAULT_SORT = { key: 'dataAlteracao', direction: 'desc' };
    const priceHistoryTableState = {
        columnFilters: {},
        sort: { ...PRICE_HISTORY_DEFAULT_SORT },
    };

    const PRODUCT_DRAFT_STORAGE_KEY = 'nfeImportProductDraft';
    const FISCAL_GENERAL_KEY = '__general__';
    const fiscalStatusLabels = {
        pendente: 'Pendente',
        parcial: 'Parcial',
        aprovado: 'Aprovado',
    };
    const fiscalStatusStyles = {
        pendente: 'bg-amber-100 text-amber-800 border border-amber-200',
        parcial: 'bg-sky-100 text-sky-800 border border-sky-200',
        aprovado: 'bg-emerald-100 text-emerald-800 border border-emerald-200',
    };
    const FISCAL_RULE_COLUMNS = [
        { key: 'company', label: 'Empresa' },
        { key: 'rule', label: 'Regra fiscal' },
    ];
    const fiscalRulesTableState = {
        filters: FISCAL_RULE_COLUMNS.reduce((acc, col) => {
            acc[col.key] = '';
            return acc;
        }, {}),
        selections: FISCAL_RULE_COLUMNS.reduce((acc, col) => {
            acc[col.key] = new Set();
            return acc;
        }, {}),
        sort: { key: '', direction: 'asc' },
    };
    const fiscalRulesTableControls = {
        filterInputs: new Map(),
        sortButtons: new Map(),
        sortHeaders: new Map(),
        filterTriggers: new Map(),
        activeDropdown: null,
        activeKey: null,
    };
    let fiscalRulesTableReady = false;
    let fiscalRulesRowSequence = 0;

    const PRODUCT_EDIT_STATE_STORAGE_KEY = 'adminProductEditState';
    const loadPersistedProductEditState = () => {
        if (typeof localStorage === 'undefined') return {};
        try {
            const raw = localStorage.getItem(PRODUCT_EDIT_STATE_STORAGE_KEY);
            if (!raw) return {};
            const parsed = JSON.parse(raw);
            return parsed && typeof parsed === 'object' ? parsed : {};
        } catch (error) {
            console.warn('Não foi possível carregar o estado persistido da edição do produto.', error);
            return {};
        }
    };
    let persistedProductEditState = loadPersistedProductEditState();
    const syncPersistedProductEditState = () => {
        if (typeof localStorage === 'undefined') return;
        try {
            if (persistedProductEditState && Object.keys(persistedProductEditState).length) {
                localStorage.setItem(
                    PRODUCT_EDIT_STATE_STORAGE_KEY,
                    JSON.stringify(persistedProductEditState),
                );
            } else {
                localStorage.removeItem(PRODUCT_EDIT_STATE_STORAGE_KEY);
            }
        } catch (error) {
            console.warn('Não foi possível salvar o estado da edição do produto.', error);
        }
    };
    const updatePersistedProductEditState = (updates = {}) => {
        if (!updates || typeof updates !== 'object') return;
        persistedProductEditState = { ...(persistedProductEditState || {}) };
        Object.entries(updates).forEach(([key, value]) => {
            if (value === null || value === undefined || value === '') {
                delete persistedProductEditState[key];
                return;
            }
            const normalized = String(value).trim();
            if (!normalized) {
                delete persistedProductEditState[key];
                return;
            }
            persistedProductEditState[key] = normalized;
        });
        if (persistedProductEditState && Object.keys(persistedProductEditState).length) {
            syncPersistedProductEditState();
        } else {
            persistedProductEditState = {};
            syncPersistedProductEditState();
        }
    };
    const getPersistedProductEditStateValue = (key) => {
        if (!persistedProductEditState || typeof persistedProductEditState !== 'object') return null;
        const rawValue = persistedProductEditState[key];
        if (typeof rawValue === 'string') {
            const trimmed = rawValue.trim();
            return trimmed ? trimmed : null;
        }
        if (typeof rawValue === 'number' && Number.isFinite(rawValue)) {
            return String(rawValue);
        }
        return null;
    };
    const storedActiveTab = getPersistedProductEditStateValue('activeTab');

    let storesList = [];
    let storeNameMap = new Map();
    let fiscalByCompany = new Map([[FISCAL_GENERAL_KEY, {}]]);
    let activeFiscalCompanyKey = FISCAL_GENERAL_KEY;
    const fiscalRulesByStore = new Map();
    const fiscalRuleSelectionByStore = new Map();
    const fiscalRulesLoading = new Set();

    const fiscalInputs = {
        origem: document.getElementById('fiscal-origem'),
        csosn: document.getElementById('fiscal-csosn'),
        cst: document.getElementById('fiscal-cst'),
        cest: document.getElementById('fiscal-cest'),
        statusNfe: document.getElementById('fiscal-status-nfe'),
        statusNfce: document.getElementById('fiscal-status-nfce'),
        cfop: {
            nfe: {
                entrada: document.getElementById('fiscal-cfop-nfe-entrada'),
                interno: document.getElementById('fiscal-cfop-nfe-interno'),
                interestadual: document.getElementById('fiscal-cfop-nfe-interestadual'),
                transferencia: document.getElementById('fiscal-cfop-nfe-transferencia'),
                devolucao: document.getElementById('fiscal-cfop-nfe-devolucao'),
                industrializacao: document.getElementById('fiscal-cfop-nfe-industrializacao'),
            },
            nfce: {
                entrada: document.getElementById('fiscal-cfop-nfce-entrada'),
                interno: document.getElementById('fiscal-cfop-nfce-interno'),
                interestadual: document.getElementById('fiscal-cfop-nfce-interestadual'),
                transferencia: document.getElementById('fiscal-cfop-nfce-transferencia'),
                devolucao: document.getElementById('fiscal-cfop-nfce-devolucao'),
                industrializacao: document.getElementById('fiscal-cfop-nfce-industrializacao'),
            },
        },
        pis: {
            codigo: document.getElementById('fiscal-pis-codigo'),
            cst: document.getElementById('fiscal-pis-cst'),
            aliquota: document.getElementById('fiscal-pis-aliquota'),
            tipo: document.getElementById('fiscal-pis-tipo'),
        },
        cofins: {
            codigo: document.getElementById('fiscal-cofins-codigo'),
            cst: document.getElementById('fiscal-cofins-cst'),
            aliquota: document.getElementById('fiscal-cofins-aliquota'),
            tipo: document.getElementById('fiscal-cofins-tipo'),
        },
        ipi: {
            cst: document.getElementById('fiscal-ipi-cst'),
            enquadramento: document.getElementById('fiscal-ipi-enquadramento'),
            aliquota: document.getElementById('fiscal-ipi-aliquota'),
            tipo: document.getElementById('fiscal-ipi-tipo'),
        },
        fcp: {
            indicador: document.getElementById('fiscal-fcp-indicador'),
            aliquota: document.getElementById('fiscal-fcp-aliquota'),
            aplica: document.getElementById('fiscal-fcp-aplica'),
        },
    };

    const parseNullableNumber = (value) => {
        if (value === null || value === undefined || value === '') return null;
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : null;
    };

    const setInputValue = (input, value) => {
        if (!input) return;
        if (input.type === 'checkbox') {
            input.checked = Boolean(value);
        } else if (input.tagName === 'SELECT') {
            input.value = value !== undefined && value !== null ? String(value) : '';
        } else {
            input.value = value !== undefined && value !== null ? value : '';
        }
    };

    const populateFiscalFields = (fiscal = {}) => {
        setInputValue(fiscalInputs.origem, fiscal?.origem || '0');
        setInputValue(fiscalInputs.csosn, fiscal?.csosn || '');
        setInputValue(fiscalInputs.cst, fiscal?.cst || '');
        setInputValue(fiscalInputs.cest, fiscal?.cest || '');
        setInputValue(fiscalInputs.statusNfe, fiscal?.status?.nfe || 'pendente');
        setInputValue(fiscalInputs.statusNfce, fiscal?.status?.nfce || 'pendente');

        const cfopNfe = fiscal?.cfop?.nfe || {};
        const cfopNfce = fiscal?.cfop?.nfce || {};
        setInputValue(fiscalInputs.cfop.nfe.entrada, cfopNfe?.entrada || '');
        setInputValue(fiscalInputs.cfop.nfe.interno, cfopNfe?.dentroEstado || '');
        setInputValue(fiscalInputs.cfop.nfe.interestadual, cfopNfe?.foraEstado || '');
        setInputValue(fiscalInputs.cfop.nfe.transferencia, cfopNfe?.transferencia || '');
        setInputValue(fiscalInputs.cfop.nfe.devolucao, cfopNfe?.devolucao || '');
        setInputValue(fiscalInputs.cfop.nfe.industrializacao, cfopNfe?.industrializacao || '');
        setInputValue(fiscalInputs.cfop.nfce.entrada, cfopNfce?.entrada || '');
        setInputValue(fiscalInputs.cfop.nfce.interno, cfopNfce?.dentroEstado || '');
        setInputValue(fiscalInputs.cfop.nfce.interestadual, cfopNfce?.foraEstado || '');
        setInputValue(fiscalInputs.cfop.nfce.transferencia, cfopNfce?.transferencia || '');
        setInputValue(fiscalInputs.cfop.nfce.devolucao, cfopNfce?.devolucao || '');
        setInputValue(fiscalInputs.cfop.nfce.industrializacao, cfopNfce?.industrializacao || '');

        const pis = fiscal?.pis || {};
        setInputValue(fiscalInputs.pis.codigo, pis?.codigo || '');
        setInputValue(fiscalInputs.pis.cst, pis?.cst || '');
        setInputValue(fiscalInputs.pis.aliquota, pis?.aliquota ?? '');
        setInputValue(fiscalInputs.pis.tipo, pis?.tipoCalculo || 'percentual');

        const cofins = fiscal?.cofins || {};
        setInputValue(fiscalInputs.cofins.codigo, cofins?.codigo || '');
        setInputValue(fiscalInputs.cofins.cst, cofins?.cst || '');
        setInputValue(fiscalInputs.cofins.aliquota, cofins?.aliquota ?? '');
        setInputValue(fiscalInputs.cofins.tipo, cofins?.tipoCalculo || 'percentual');

        const ipi = fiscal?.ipi || {};
        setInputValue(fiscalInputs.ipi.cst, ipi?.cst || '');
        setInputValue(fiscalInputs.ipi.enquadramento, ipi?.codigoEnquadramento || '');
        setInputValue(fiscalInputs.ipi.aliquota, ipi?.aliquota ?? '');
        setInputValue(fiscalInputs.ipi.tipo, ipi?.tipoCalculo || 'percentual');

        const fcp = fiscal?.fcp || {};
        setInputValue(fiscalInputs.fcp.indicador, fcp?.indicador || '0');
        setInputValue(fiscalInputs.fcp.aliquota, fcp?.aliquota ?? '');
        setInputValue(fiscalInputs.fcp.aplica, fcp?.aplica || false);
    };

    const collectFiscalData = () => ({
        fiscalRuleCode: activeFiscalCompanyKey && activeFiscalCompanyKey !== FISCAL_GENERAL_KEY
            ? normalizeRuleCode(fiscalRuleSelectionByStore.get(activeFiscalCompanyKey) || '')
            : '',
        fiscalRuleName: activeFiscalCompanyKey && activeFiscalCompanyKey !== FISCAL_GENERAL_KEY
            ? getRuleLabel(
                (fiscalRulesByStore.get(activeFiscalCompanyKey) || [])
                    .find((rule) => normalizeRuleCode(rule?.code) === normalizeRuleCode(fiscalRuleSelectionByStore.get(activeFiscalCompanyKey) || ''))
              )
            : '',
        origem: fiscalInputs.origem?.value || '0',
        csosn: fiscalInputs.csosn?.value?.trim() || '',
        cst: fiscalInputs.cst?.value?.trim() || '',
        cest: fiscalInputs.cest?.value?.trim() || '',
        status: {
            nfe: fiscalInputs.statusNfe?.value || 'pendente',
            nfce: fiscalInputs.statusNfce?.value || 'pendente',
        },
        cfop: {
            nfe: {
                entrada: fiscalInputs.cfop.nfe.entrada?.value?.trim() || '',
                dentroEstado: fiscalInputs.cfop.nfe.interno?.value?.trim() || '',
                foraEstado: fiscalInputs.cfop.nfe.interestadual?.value?.trim() || '',
                transferencia: fiscalInputs.cfop.nfe.transferencia?.value?.trim() || '',
                devolucao: fiscalInputs.cfop.nfe.devolucao?.value?.trim() || '',
                industrializacao: fiscalInputs.cfop.nfe.industrializacao?.value?.trim() || '',
            },
            nfce: {
                entrada: fiscalInputs.cfop.nfce.entrada?.value?.trim() || '',
                dentroEstado: fiscalInputs.cfop.nfce.interno?.value?.trim() || '',
                foraEstado: fiscalInputs.cfop.nfce.interestadual?.value?.trim() || '',
                transferencia: fiscalInputs.cfop.nfce.transferencia?.value?.trim() || '',
                devolucao: fiscalInputs.cfop.nfce.devolucao?.value?.trim() || '',
                industrializacao: fiscalInputs.cfop.nfce.industrializacao?.value?.trim() || '',
            },
        },
        pis: {
            codigo: fiscalInputs.pis.codigo?.value?.trim() || '',
            cst: fiscalInputs.pis.cst?.value?.trim() || '',
            aliquota: parseNullableNumber(fiscalInputs.pis.aliquota?.value ?? null),
            tipoCalculo: fiscalInputs.pis.tipo?.value || 'percentual',
        },
        cofins: {
            codigo: fiscalInputs.cofins.codigo?.value?.trim() || '',
            cst: fiscalInputs.cofins.cst?.value?.trim() || '',
            aliquota: parseNullableNumber(fiscalInputs.cofins.aliquota?.value ?? null),
            tipoCalculo: fiscalInputs.cofins.tipo?.value || 'percentual',
        },
        ipi: {
            cst: fiscalInputs.ipi.cst?.value?.trim() || '',
            codigoEnquadramento: fiscalInputs.ipi.enquadramento?.value?.trim() || '',
            aliquota: parseNullableNumber(fiscalInputs.ipi.aliquota?.value ?? null),
            tipoCalculo: fiscalInputs.ipi.tipo?.value || 'percentual',
        },
        fcp: {
            indicador: fiscalInputs.fcp.indicador?.value || '0',
            aliquota: parseNullableNumber(fiscalInputs.fcp.aliquota?.value ?? null),
            aplica: Boolean(fiscalInputs.fcp.aplica?.checked),
        },
    });

    const getSelectedProductUnit = () => (unitSelect?.value || '').trim();

    const cloneFiscalObject = (fiscal = {}) => JSON.parse(JSON.stringify(fiscal || {}));

    const getDefaultFiscalSnapshot = () => ({
        fiscalRuleCode: '',
        fiscalRuleName: '',
        origem: '0',
        csosn: '',
        cst: '',
        cest: '',
        status: { nfe: 'pendente', nfce: 'pendente' },
        cfop: {
            nfe: {
                entrada: '',
                dentroEstado: '',
                foraEstado: '',
                transferencia: '',
                devolucao: '',
                industrializacao: '',
            },
            nfce: {
                entrada: '',
                dentroEstado: '',
                foraEstado: '',
                transferencia: '',
                devolucao: '',
                industrializacao: '',
            },
        },
        pis: { codigo: '', cst: '', aliquota: null, tipoCalculo: 'percentual' },
        cofins: { codigo: '', cst: '', aliquota: null, tipoCalculo: 'percentual' },
        ipi: { cst: '', codigoEnquadramento: '', aliquota: null, tipoCalculo: 'percentual' },
        fcp: { indicador: '0', aliquota: null, aplica: false },
    });

    const isEmptyString = (value) => {
        if (value === null || value === undefined) return true;
        return String(value).trim() === '';
    };

    const isFiscalSnapshotDefault = (snapshot = {}) => {
        if (!snapshot || typeof snapshot !== 'object') return true;

        const {
            origem = '0',
            csosn = '',
            cst = '',
            cest = '',
            status = {},
            cfop = {},
            pis = {},
            cofins = {},
            ipi = {},
            fcp = {},
        } = snapshot;

        if (origem !== '0') return false;
        if (!isEmptyString(csosn)) return false;
        if (!isEmptyString(cst)) return false;
        if (!isEmptyString(cest)) return false;

        const statusNfe = status.nfe || 'pendente';
        const statusNfce = status.nfce || 'pendente';
        if (statusNfe !== 'pendente' || statusNfce !== 'pendente') return false;

        const cfopFields = ['entrada', 'dentroEstado', 'foraEstado', 'transferencia', 'devolucao', 'industrializacao'];
        const cfopNfe = cfop.nfe || {};
        const cfopNfce = cfop.nfce || {};
        if (cfopFields.some((field) => !isEmptyString(cfopNfe[field] || ''))) return false;
        if (cfopFields.some((field) => !isEmptyString(cfopNfce[field] || ''))) return false;

        const checkTax = (tax = {}) => {
            const codigo = tax.codigo || '';
            const cstValue = tax.cst || '';
            const aliquota = tax.aliquota;
            const tipo = tax.tipoCalculo || 'percentual';
            if (!isEmptyString(codigo)) return false;
            if (!isEmptyString(cstValue)) return false;
            if (Number.isFinite(aliquota)) return false;
            if (tipo !== 'percentual') return false;
            return true;
        };

        if (!checkTax(pis)) return false;
        if (!checkTax(cofins)) return false;

        const ipiCst = ipi.cst || '';
        const ipiEnquadramento = ipi.codigoEnquadramento || '';
        const ipiAliquota = ipi.aliquota;
        const ipiTipo = ipi.tipoCalculo || 'percentual';
        if (!isEmptyString(ipiCst)) return false;
        if (!isEmptyString(ipiEnquadramento)) return false;
        if (Number.isFinite(ipiAliquota)) return false;
        if (ipiTipo !== 'percentual') return false;

        const fcpIndicador = fcp.indicador || '0';
        const fcpAliquota = fcp.aliquota;
        const fcpAplica = Boolean(fcp.aplica);
        if (fcpIndicador !== '0') return false;
        if (Number.isFinite(fcpAliquota)) return false;
        if (fcpAplica) return false;

        return true;
    };

    const getStoreDisplayName = (store = {}) => store.nome || store.nomeFantasia || store.razaoSocial || 'Empresa sem nome';

    const setFiscalRuleHint = (message = '') => {
        if (!fiscalRuleHint) return;
        fiscalRuleHint.textContent = message;
    };

    const normalizeFiscalRuleValue = (value = '') => String(value || '').trim();

    const buildFiscalRuleFilterRegex = (rawValue) => {
        const normalizedFilter = normalizeSearchText(rawValue || '');
        if (!normalizedFilter) {
            return null;
        }
        const pattern = normalizedFilter
            .split('+').map(branch => branch.trim()).filter(branch => branch.replace(/[\s*]/g, ''))
            .map(branch => branch.split('*')
            .map((segment) => escapeProductSearchRegex(segment))
            .join('.*')).join('|');
        if (!pattern) {
            return null;
        }
        try {
            return new RegExp(pattern, 'i');
        } catch (error) {
            console.warn('Filtro invalido ignorado na tabela fiscal.', error);
            return null;
        }
    };

    const getFiscalRuleRowValue = (row, key) => {
        if (!row) return '';
        if (key === 'company') {
            return row.dataset.fiscalRuleCompany || '';
        }
        if (key === 'rule') {
            return row.dataset.fiscalRuleRule || '';
        }
        return '';
    };

    const getFiscalRuleCandidates = (row, key) => {
        const value = getFiscalRuleRowValue(row, key);
        return value ? [value] : [''];
    };

    const matchesFiscalRuleFilter = (row, key, filterValue) => {
        const regex = buildFiscalRuleFilterRegex(filterValue);
        if (!regex) return true;
        const candidates = getFiscalRuleCandidates(row, key);
        return candidates.some((candidate) => regex.test(normalizeSearchText(candidate)));
    };

    const applyFiscalRuleFilters = (rows) => {
        const list = Array.isArray(rows) ? rows : [];
        const filters = fiscalRulesTableState.filters || {};
        return list.filter((row) => {
            const matchesText = Object.entries(filters).every(([key, value]) => {
                if (!value) return true;
                return matchesFiscalRuleFilter(row, key, value);
            });
            if (!matchesText) return false;
            return Object.entries(fiscalRulesTableState.selections || {}).every(([key, selection]) => {
                if (!selection || !selection.size) return true;
                const rowValue = normalizeFiscalRuleValue(getFiscalRuleRowValue(row, key));
                return selection.has(rowValue);
            });
        });
    };

    const getFiscalRuleSortValue = (row, key) => normalizeSearchText(getFiscalRuleRowValue(row, key));

    const applyFiscalRuleSort = (rows) => {
        const list = Array.isArray(rows) ? rows : [];
        const { key, direction } = fiscalRulesTableState.sort || {};
        const sortKey = key || '';
        if (!sortKey) return list.slice();
        const multiplier = direction === 'desc' ? -1 : 1;
        return list.slice().sort((a, b) => {
            const valueA = getFiscalRuleSortValue(a, sortKey);
            const valueB = getFiscalRuleSortValue(b, sortKey);
            const comparison = valueA.localeCompare(valueB, 'pt-BR', { sensitivity: 'base', numeric: true });
            if (comparison === 0) {
                return Number(a.dataset.order || 0) - Number(b.dataset.order || 0);
            }
            return comparison * multiplier;
        });
    };

    const applyFiscalRuleFiltersAndSort = () => {
        if (!fiscalRulesBody) return;
        const rows = Array.from(fiscalRulesBody.querySelectorAll('tr[data-fiscal-rule-row]'));
        if (!rows.length) return;
        rows.forEach((row) => {
            if (!row.dataset.order) {
                row.dataset.order = String(fiscalRulesRowSequence++);
            }
        });
        const filtered = applyFiscalRuleFilters(rows);
        const sorted = applyFiscalRuleSort(rows);
        const filteredSet = new Set(filtered);
        sorted.forEach((row) => {
            row.classList.toggle('hidden', !filteredSet.has(row));
            fiscalRulesBody.appendChild(row);
        });
    };

    const setFiscalRuleFilter = (key, value) => {
        if (!key) return;
        const nextValue = typeof value === 'string' ? value : '';
        if (fiscalRulesTableState.filters[key] === nextValue) return;
        fiscalRulesTableState.filters[key] = nextValue;
        applyFiscalRuleFiltersAndSort();
    };

    const setFiscalRuleSort = (key, direction) => {
        if (!key) return;
        const nextDirection = direction === 'desc' ? 'desc' : 'asc';
        if (fiscalRulesTableState.sort.key === key && fiscalRulesTableState.sort.direction === nextDirection) {
            fiscalRulesTableState.sort = { key: '', direction: 'asc' };
        } else {
            fiscalRulesTableState.sort = { key, direction: nextDirection };
        }
        updateFiscalRuleSortButtons();
        applyFiscalRuleFiltersAndSort();
    };

    const updateFiscalRuleSortButtons = () => {
        const activeKey = fiscalRulesTableState.sort.key;
        const activeDirection = fiscalRulesTableState.sort.direction;
        fiscalRulesTableControls.sortHeaders.forEach((header, key) => {
            if (!header) return;
            if (activeKey && key === activeKey) {
                header.setAttribute('aria-sort', activeDirection === 'desc' ? 'descending' : 'ascending');
            } else {
                header.removeAttribute('aria-sort');
            }
        });
        fiscalRulesTableControls.sortButtons.forEach((meta, button) => {
            if (!button) return;
            const isActive = meta.key === activeKey && meta.direction === activeDirection;
            button.classList.toggle('text-primary', isActive);
            button.classList.toggle('border-primary/60', isActive);
            button.classList.toggle('bg-primary/10', isActive);
            button.setAttribute('aria-pressed', isActive ? 'true' : 'false');
        });
    };

    const updateFiscalRuleFilterTriggerState = (key) => {
        const trigger = fiscalRulesTableControls.filterTriggers.get(key);
        if (!trigger) return;
        const hasSelection = fiscalRulesTableState.selections[key]?.size;
        trigger.classList.toggle('text-primary', !!hasSelection);
    };

    const closeFiscalRuleFilterDropdown = () => {
        if (fiscalRulesTableControls.activeDropdown) {
            fiscalRulesTableControls.activeDropdown.remove();
            fiscalRulesTableControls.activeDropdown = null;
            fiscalRulesTableControls.activeKey = null;
        }
    };

    const getFiscalRuleUniqueValues = (key) => {
        const values = new Set();
        const rows = Array.from(fiscalRulesBody?.querySelectorAll('tr[data-fiscal-rule-row]') || []);
        rows.forEach((row) => {
            const value = normalizeFiscalRuleValue(getFiscalRuleRowValue(row, key));
            if (value) values.add(value);
        });
        return Array.from(values).sort((a, b) =>
            normalizeSearchText(a).localeCompare(normalizeSearchText(b), 'pt-BR', { sensitivity: 'base', numeric: true }),
        );
    };

    const applyFiscalRuleSelectionFilter = (key, values, totalOptions = 0) => {
        const selection = fiscalRulesTableState.selections[key];
        if (!selection) return;
        selection.clear();
        if (values.length && totalOptions && values.length >= totalOptions) {
            updateFiscalRuleFilterTriggerState(key);
            applyFiscalRuleFiltersAndSort();
            return;
        }
        values.forEach((value) => selection.add(value));
        updateFiscalRuleFilterTriggerState(key);
        applyFiscalRuleFiltersAndSort();
    };

    const buildFiscalRuleFilterDropdown = (key, anchor) => {
        const existingSelection = fiscalRulesTableState.selections[key] || new Set();
        const values = getFiscalRuleUniqueValues(key);
        const hasStoredSelection = existingSelection.size > 0;

        const dropdown = document.createElement('div');
        dropdown.className =
            'absolute z-50 mt-1 w-60 rounded-lg border border-gray-200 bg-white shadow-xl p-2 text-xs text-gray-600';
        dropdown.innerHTML = `
          <div class="flex items-center justify-between px-2 py-1 text-[11px] font-semibold text-gray-500 uppercase">
            <span>Opcoes</span>
            <button type="button" class="text-gray-400 hover:text-primary" data-action="close" aria-label="Fechar">
              <i class="fas fa-times"></i>
            </button>
          </div>
          <div class="max-h-40 overflow-y-auto px-2 py-1 space-y-1" data-options></div>
          <div class="flex items-center justify-between gap-2 px-2 pt-2">
            <button type="button" class="text-[11px] text-gray-500 hover:text-primary" data-action="select-all">Selecionar tudo</button>
            <button type="button" class="text-[11px] text-gray-500 hover:text-primary" data-action="clear">Limpar</button>
            <button type="button" class="ml-auto rounded-md bg-primary px-2 py-1 text-[11px] font-semibold text-white hover:bg-primary/90" data-action="apply">Aplicar</button>
          </div>
        `;
        const optionsContainer = dropdown.querySelector('[data-options]');
        values.forEach((value) => {
            const item = document.createElement('label');
            item.className = 'flex items-center gap-2 py-1';
            const checked = hasStoredSelection ? existingSelection.has(value) : true;
            item.innerHTML = `
              <input type="checkbox" class="h-3 w-3 rounded border-gray-300 text-primary focus:ring-primary/30" value="${value}" ${checked ? 'checked' : ''}>
              <span class="flex-1 truncate">${value}</span>
            `;
            optionsContainer?.appendChild(item);
        });

        const collectSelectedValues = () => Array.from(dropdown.querySelectorAll('input[type="checkbox"]'))
            .filter((input) => input.checked)
            .map((input) => input.value);

        dropdown.addEventListener('click', (event) => {
            const button = event.target.closest('[data-action]');
            if (!button) return;
            const action = button.dataset.action;
            if (action === 'close') {
                closeFiscalRuleFilterDropdown();
            } else if (action === 'select-all') {
                dropdown.querySelectorAll('input[type="checkbox"]').forEach((input) => {
                    input.checked = true;
                });
            } else if (action === 'clear') {
                dropdown.querySelectorAll('input[type="checkbox"]').forEach((input) => {
                    input.checked = false;
                });
            } else if (action === 'apply') {
                applyFiscalRuleSelectionFilter(key, collectSelectedValues(), values.length);
                closeFiscalRuleFilterDropdown();
            }
        });

        anchor.parentElement?.appendChild(dropdown);
        fiscalRulesTableControls.activeDropdown = dropdown;
        fiscalRulesTableControls.activeKey = key;
    };

    const handleFiscalRuleFilterTriggerClick = (event, key) => {
        event.stopPropagation();
        if (fiscalRulesTableControls.activeDropdown && fiscalRulesTableControls.activeKey === key) {
            closeFiscalRuleFilterDropdown();
            return;
        }
        closeFiscalRuleFilterDropdown();
        buildFiscalRuleFilterDropdown(key, event.currentTarget);
    };

    const renderFiscalRulesTableHeader = () => {
        if (!fiscalRulesHead) return;
        const headerCells = FISCAL_RULE_COLUMNS.map((column, index) => `
          <th class="relative px-3 py-2 text-left" data-fiscal-rule-sort-header="${column.key}" data-fiscal-rule-col-index="${index}">
            <div class="flex flex-col gap-1">
              <div class="flex items-center justify-between gap-1">
                <span class="whitespace-nowrap">${column.label}</span>
                <div class="flex flex-col items-center justify-center gap-px text-gray-400">
                  <button type="button" class="flex h-3 w-3 items-center justify-center rounded border border-transparent text-gray-400 transition hover:text-primary focus:outline-none focus:ring-1 focus:ring-primary/30" data-fiscal-rule-sort="${column.key}" data-sort-direction="asc" aria-label="Ordenar crescente por ${column.label}">
                    <i class="fas fa-sort-up text-[9px]"></i>
                  </button>
                  <button type="button" class="flex h-3 w-3 items-center justify-center rounded border border-transparent text-gray-400 transition hover:text-primary focus:outline-none focus:ring-1 focus:ring-primary/30" data-fiscal-rule-sort="${column.key}" data-sort-direction="desc" aria-label="Ordenar decrescente por ${column.label}">
                    <i class="fas fa-sort-down text-[9px]"></i>
                  </button>
                </div>
              </div>
              <div class="relative">
                <button type="button" class="absolute left-2 top-1/2 -translate-y-1/2 text-[10px] text-gray-400 hover:text-primary focus:outline-none focus:ring-1 focus:ring-primary/30" data-fiscal-rule-filter-trigger="${column.key}" aria-label="Abrir filtro de ${column.label}">
                  <i class="fas fa-magnifying-glass"></i>
                </button>
                <input type="text" placeholder="Filtrar" class="w-full rounded border border-gray-200 bg-white pl-6 pr-2 py-1 text-[10px] font-medium text-gray-600 placeholder:text-gray-400 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20" data-fiscal-rule-filter="${column.key}">
              </div>
            </div>
            <span class="absolute right-0 top-0 h-full w-2 cursor-col-resize select-none" data-fiscal-rule-resize="${column.key}" aria-hidden="true"></span>
          </th>
        `).join('');
        fiscalRulesHead.innerHTML = `<tr>${headerCells}</tr>`;
        if (fiscalRulesEmpty) {
            fiscalRulesEmpty.setAttribute('colspan', String(FISCAL_RULE_COLUMNS.length));
        }
    };

    const applyFiscalRuleColumnWidth = (index, width) => {
        const headCell = document.querySelector(`[data-fiscal-rule-col-index="${index}"]`);
        if (headCell) headCell.style.width = `${width}px`;
        const rows = Array.from(fiscalRulesBody?.querySelectorAll('tr[data-fiscal-rule-row]') || []);
        rows.forEach((row) => {
            const cell = row.children[index];
            if (cell) cell.style.width = `${width}px`;
        });
    };

    const syncFiscalRuleColumnWidths = () => {
        const headCells = Array.from(document.querySelectorAll('[data-fiscal-rule-col-index]'));
        headCells.forEach((cell) => {
            const index = Number(cell.dataset.fiscalRuleColIndex);
            if (Number.isNaN(index)) return;
            const width = cell.getBoundingClientRect().width;
            if (width > 0) applyFiscalRuleColumnWidth(index, width);
        });
    };

    const setupFiscalRulesTableControls = () => {
        document.querySelectorAll('[data-fiscal-rule-filter]').forEach((input) => {
            const key = input.dataset.fiscalRuleFilter;
            if (!key) return;
            fiscalRulesTableControls.filterInputs.set(key, input);
            input.addEventListener('input', (event) => {
                setFiscalRuleFilter(key, event.target.value || '');
            });
        });
        document.querySelectorAll('[data-fiscal-rule-sort]').forEach((button) => {
            const key = button.dataset.fiscalRuleSort;
            if (!key) return;
            const direction = button.dataset.sortDirection === 'desc' ? 'desc' : 'asc';
            fiscalRulesTableControls.sortButtons.set(button, { key, direction });
            const header = button.closest('[data-fiscal-rule-sort-header]');
            if (header && !fiscalRulesTableControls.sortHeaders.has(key)) {
                fiscalRulesTableControls.sortHeaders.set(key, header);
            }
            button.addEventListener('click', (event) => {
                event.preventDefault();
                setFiscalRuleSort(key, direction);
            });
        });
        document.querySelectorAll('[data-fiscal-rule-filter-trigger]').forEach((button) => {
            const key = button.dataset.fiscalRuleFilterTrigger;
            if (!key) return;
            fiscalRulesTableControls.filterTriggers.set(key, button);
            updateFiscalRuleFilterTriggerState(key);
            button.addEventListener('click', (event) => handleFiscalRuleFilterTriggerClick(event, key));
        });
        document.querySelectorAll('[data-fiscal-rule-resize]').forEach((handle) => {
            handle.addEventListener('mousedown', (event) => {
                event.preventDefault();
                const headCell = event.target.closest('[data-fiscal-rule-col-index]');
                if (!headCell) return;
                const colIndex = Number(headCell.dataset.fiscalRuleColIndex);
                if (Number.isNaN(colIndex)) return;
                const startX = event.clientX;
                const startWidth = headCell.getBoundingClientRect().width;
                const minWidth = 120;
                const onMouseMove = (moveEvent) => {
                    const nextWidth = Math.max(minWidth, startWidth + (moveEvent.clientX - startX));
                    applyFiscalRuleColumnWidth(colIndex, nextWidth);
                };
                const onMouseUp = () => {
                    document.removeEventListener('mousemove', onMouseMove);
                    document.removeEventListener('mouseup', onMouseUp);
                };
                document.addEventListener('mousemove', onMouseMove);
                document.addEventListener('mouseup', onMouseUp);
            });
        });
        updateFiscalRuleSortButtons();
    };

    const normalizeRuleCode = (value) => {
        const parsed = Number.parseInt(value, 10);
        return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    };

    const getRuleLabel = (rule) => {
        if (!rule) return '';
        const code = normalizeRuleCode(rule.code);
        const name = rule.name || '';
        return code ? `${code} - ${name}` : name;
    };

    const isKnownCompanyKey = (key) => {
        if (!key) return false;
        if (key === FISCAL_GENERAL_KEY) return true;
        if (storeNameMap.has(key)) return true;
        return fiscalByCompany.has(key);
    };

    const getCompanyNameByKey = (key) => {
        if (key === FISCAL_GENERAL_KEY) return 'Configuração geral do produto';
        return storeNameMap.get(key) || `Empresa não encontrada (${key})`;
    };

    const buildStatusBadge = (label, statusValue) => {
        const normalizedStatus = fiscalStatusLabels[statusValue] ? statusValue : 'pendente';
        const text = fiscalStatusLabels[normalizedStatus];
        const classes = fiscalStatusStyles[normalizedStatus] || fiscalStatusStyles.pendente;
        return `<span class="inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs font-medium ${classes}">${label}: ${text}</span>`;
    };

    const updateFiscalCompanySummary = () => {
        if (!fiscalCompanySummary) return;
        const currentData = fiscalByCompany.get(activeFiscalCompanyKey) || getDefaultFiscalSnapshot();
        const statusNfe = currentData?.status?.nfe || 'pendente';
        const statusNfce = currentData?.status?.nfce || 'pendente';
        const companyName = getCompanyNameByKey(activeFiscalCompanyKey);
        let ruleLabel = 'Nenhuma regra selecionada';
        if (activeFiscalCompanyKey === FISCAL_GENERAL_KEY) {
            ruleLabel = 'Regras fiscais disponiveis apenas por empresa.';
        } else {
            const selectedRuleCode = fiscalRuleSelectionByStore.get(activeFiscalCompanyKey);
            const rules = fiscalRulesByStore.get(activeFiscalCompanyKey) || [];
            if (selectedRuleCode) {
                const matchedRule = rules.find((rule) => normalizeRuleCode(rule?.code) === selectedRuleCode);
                ruleLabel = matchedRule ? getRuleLabel(matchedRule) : `Regra ${selectedRuleCode}`;
            } else if (rules.length) {
                ruleLabel = 'Selecione uma regra para aplicar.';
            }
        }
        const note = activeFiscalCompanyKey === FISCAL_GENERAL_KEY
            ? 'Aplica-se como padrão para empresas sem configuração específica.'
            : 'Configuração exclusiva para a empresa selecionada.';

        fiscalCompanySummary.innerHTML = `
            <div class="flex flex-col gap-2 text-sm text-gray-600 md:items-end">
                <span class="font-medium text-gray-700">${companyName}</span>
                <div class="flex flex-wrap gap-2">
                    ${buildStatusBadge('NF-e', statusNfe)}
                    ${buildStatusBadge('NFC-e', statusNfce)}
                </div>
                <p class="text-xs text-gray-500 md:text-right">${ruleLabel}</p>
                <p class="text-[10px] text-gray-400 md:text-right">${note}</p>
            </div>
        `;
    };

    const setFiscalRuleSelectOptions = (rules = []) => {
        if (!fiscalRuleSelect) return;
        const options = ['<option value="">Selecionar regra</option>'];
        rules.forEach((rule) => {
            const code = normalizeRuleCode(rule?.code);
            if (!code) return;
            options.push(`<option value="${code}">${getRuleLabel(rule)}</option>`);
        });
        fiscalRuleSelect.innerHTML = options.join('');
    };

    const resolveSelectedRuleCode = (storeId, rules = []) => {
        if (!storeId) return null;
        if (fiscalRuleSelectionByStore.has(storeId)) {
            return fiscalRuleSelectionByStore.get(storeId);
        }
        const fiscalSnapshot = fiscalByCompany.get(storeId) || getDefaultFiscalSnapshot();
        const storedRuleCode = normalizeRuleCode(fiscalSnapshot?.fiscalRuleCode || fiscalSnapshot?.regraFiscalCodigo || '');
        if (storedRuleCode) {
            fiscalRuleSelectionByStore.set(storeId, storedRuleCode);
            return storedRuleCode;
        }
        return null;
    };

    const setFiscalRuleSelectState = ({ disabled, hint }) => {
        if (fiscalRuleSelect) {
            fiscalRuleSelect.disabled = Boolean(disabled);
        }
        if (hint !== undefined) {
            setFiscalRuleHint(hint);
        }
    };

    const loadFiscalRulesForCompany = async (storeId) => {
        if (!fiscalRuleSelect) return;
        if (!storeId || storeId === FISCAL_GENERAL_KEY) {
            setFiscalRuleSelectOptions([]);
            setFiscalRuleSelectState({
                disabled: true,
                hint: 'Selecione uma empresa para carregar as regras fiscais.',
            });
            updateFiscalCompanySummary();
            return;
        }

        if (fiscalRulesByStore.has(storeId)) {
            const cachedRules = fiscalRulesByStore.get(storeId) || [];
            setFiscalRuleSelectOptions(cachedRules);
            const selectedCode = resolveSelectedRuleCode(storeId, cachedRules);
            fiscalRuleSelect.value = selectedCode ? String(selectedCode) : '';
            setFiscalRuleSelectState({
                disabled: !cachedRules.length,
                hint: cachedRules.length
                    ? 'Selecione a regra fiscal que sera aplicada.'
                    : 'Nenhuma regra cadastrada para esta empresa.',
            });
            updateFiscalCompanySummary();
            return;
        }

        if (fiscalRulesLoading.has(storeId)) return;
        fiscalRulesLoading.add(storeId);
        setFiscalRuleSelectOptions([]);
        setFiscalRuleSelectState({ disabled: true, hint: 'Carregando regras fiscais...' });

        try {
            const token = getToken();
            const response = await fetch(`${API_CONFIG.BASE_URL}/fiscal/default-rules?tipo=produto&storeId=${encodeURIComponent(storeId)}`, {
                headers: token ? { Authorization: `Bearer ${token}` } : {},
            });
            if (!response.ok) {
                throw new Error('Nao foi possivel carregar as regras fiscais.');
            }
            const payload = await response.json();
            const rules = Array.isArray(payload?.rules) ? payload.rules : [];
            fiscalRulesByStore.set(storeId, rules);
            setFiscalRuleSelectOptions(rules);
            const selectedCode = resolveSelectedRuleCode(storeId, rules);
            fiscalRuleSelect.value = selectedCode ? String(selectedCode) : '';
            setFiscalRuleSelectState({
                disabled: !rules.length,
                hint: rules.length
                    ? 'Selecione a regra fiscal que sera aplicada.'
                    : 'Nenhuma regra cadastrada para esta empresa.',
            });
            updateFiscalCompanySummary();
        } catch (error) {
            console.error('Erro ao carregar regras fiscais:', error);
            setFiscalRuleSelectOptions([]);
            setFiscalRuleSelectState({
                disabled: true,
                hint: 'Erro ao carregar regras fiscais para esta empresa.',
            });
            showModal({
                title: 'Erro ao carregar regras fiscais',
                message: error.message || 'Nao foi possivel carregar as regras fiscais.',
                confirmText: 'Entendi',
            });
        } finally {
            fiscalRulesLoading.delete(storeId);
        }
    };

    const fetchFiscalRulesForStore = async (storeId) => {
        if (!storeId || storeId === FISCAL_GENERAL_KEY) return [];
        if (fiscalRulesByStore.has(storeId)) {
            return fiscalRulesByStore.get(storeId) || [];
        }
        if (fiscalRulesLoading.has(storeId)) return [];
        fiscalRulesLoading.add(storeId);
        try {
            const token = getToken();
            const response = await fetch(`${API_CONFIG.BASE_URL}/fiscal/default-rules?tipo=produto&storeId=${encodeURIComponent(storeId)}`, {
                headers: token ? { Authorization: `Bearer ${token}` } : {},
            });
            if (!response.ok) {
                throw new Error('Nao foi possivel carregar as regras fiscais.');
            }
            const payload = await response.json();
            const rules = Array.isArray(payload?.rules) ? payload.rules : [];
            fiscalRulesByStore.set(storeId, rules);
            return rules;
        } catch (error) {
            console.error('Erro ao carregar regras fiscais:', error);
            showModal({
                title: 'Erro ao carregar regras fiscais',
                message: error.message || 'Nao foi possivel carregar as regras fiscais.',
                confirmText: 'Entendi',
            });
            return [];
        } finally {
            fiscalRulesLoading.delete(storeId);
        }
    };

    const buildFiscalRuleSelectOptions = (rules = []) => {
        const options = ['<option value="">Selecionar regra</option>'];
        rules.forEach((rule) => {
            const code = normalizeRuleCode(rule?.code);
            if (!code) return;
            options.push(`<option value="${code}">${getRuleLabel(rule)}</option>`);
        });
        return options.join('');
    };

    const updateFiscalRuleRowDataset = (row, storeName, selectEl) => {
        if (!row) return;
        const selectedValue = selectEl?.value || '';
        const ruleLabel = selectedValue ? (selectEl?.selectedOptions?.[0]?.textContent || '') : '';
        row.dataset.fiscalRuleCompany = normalizeFiscalRuleValue(storeName);
        row.dataset.fiscalRuleRule = normalizeFiscalRuleValue(ruleLabel);
    };

    const applySelectedRuleToCompany = (storeId, selectedCode) => {
        if (!storeId || storeId === FISCAL_GENERAL_KEY) return;
        const rules = fiscalRulesByStore.get(storeId) || [];
        if (!selectedCode) {
            fiscalRuleSelectionByStore.delete(storeId);
            return;
        }
        const selectedRule = rules.find((rule) => normalizeRuleCode(rule?.code) === selectedCode);
        if (!selectedRule) return;
        fiscalRuleSelectionByStore.set(storeId, selectedCode);
        fiscalByCompany.set(storeId, {
            ...cloneFiscalObject(selectedRule.fiscal || {}),
            fiscalRuleCode: selectedCode,
            fiscalRuleName: getRuleLabel(selectedRule),
        });
    };

    const updateFiscalRuleSelectForStore = async (storeId, selectEl, storeName, row) => {
        if (!selectEl) return;
        selectEl.disabled = true;
        const rules = await fetchFiscalRulesForStore(storeId);
        selectEl.innerHTML = buildFiscalRuleSelectOptions(rules);
        const selectedCode = resolveSelectedRuleCode(storeId, rules);
        selectEl.value = selectedCode ? String(selectedCode) : '';
        selectEl.disabled = !rules.length;
        updateFiscalRuleRowDataset(row, storeName, selectEl);
    };

    const handleFiscalRuleSelectChange = (storeId, selectEl, storeName, row) => {
        const selectedCode = normalizeRuleCode(selectEl?.value || '');
        applySelectedRuleToCompany(storeId, selectedCode);
        updateFiscalRuleRowDataset(row, storeName, selectEl);
        applyFiscalRuleFiltersAndSort();
        markProductAsModified();
    };

    const renderFiscalRulesTableRows = () => {
        if (!fiscalRulesBody) return;
        fiscalRulesBody.innerHTML = '';
        fiscalRulesRowSequence = 0;
        if (!Array.isArray(storesList) || !storesList.length) {
            if (fiscalRulesEmpty) fiscalRulesBody.appendChild(fiscalRulesEmpty);
            return;
        }

        storesList.forEach((store) => {
            const storeId = store?._id || store?.id;
            if (!storeId) return;
            const storeName = getStoreDisplayName(store);
            const row = document.createElement('tr');
            row.dataset.fiscalRuleRow = 'true';
            row.dataset.fiscalRuleStoreId = String(storeId);
            row.dataset.order = String(fiscalRulesRowSequence++);

            const companyCell = document.createElement('td');
            companyCell.className = 'px-3 py-2 text-gray-700';
            companyCell.dataset.fiscalRuleCell = 'company';
            companyCell.textContent = storeName;

            const ruleCell = document.createElement('td');
            ruleCell.className = 'px-3 py-2';
            ruleCell.dataset.fiscalRuleCell = 'rule';
            const selectEl = document.createElement('select');
            selectEl.className = 'w-full rounded border border-gray-200 px-2 py-1 text-xs focus:border-primary focus:ring-2 focus:ring-primary/20';
            selectEl.dataset.fiscalRuleSelect = String(storeId);
            selectEl.innerHTML = '<option value="">Carregando...</option>';
            selectEl.disabled = true;
            selectEl.addEventListener('change', () => handleFiscalRuleSelectChange(storeId, selectEl, storeName, row));
            ruleCell.appendChild(selectEl);

            row.appendChild(companyCell);
            row.appendChild(ruleCell);
            fiscalRulesBody.appendChild(row);

            updateFiscalRuleSelectForStore(storeId, selectEl, storeName, row);
        });

        syncFiscalRuleColumnWidths();
        applyFiscalRuleFiltersAndSort();
    };

    const ensureFiscalRulesTable = () => {
        if (!fiscalRulesHead || !fiscalRulesBody) return;
        if (!fiscalRulesTableReady) {
            renderFiscalRulesTableHeader();
            setupFiscalRulesTableControls();
            fiscalRulesTableReady = true;
        }
        renderFiscalRulesTableRows();
    };

    const applySelectedRuleToActiveCompany = () => {
        if (!fiscalRuleSelect) return;
        if (!activeFiscalCompanyKey || activeFiscalCompanyKey === FISCAL_GENERAL_KEY) return;
        const selectedCode = normalizeRuleCode(fiscalRuleSelect.value);
        const rules = fiscalRulesByStore.get(activeFiscalCompanyKey) || [];
        if (!selectedCode) {
            fiscalRuleSelectionByStore.delete(activeFiscalCompanyKey);
            updateFiscalCompanySummary();
            return;
        }
        const selectedRule = rules.find((rule) => normalizeRuleCode(rule?.code) === selectedCode);
        if (!selectedRule) {
            updateFiscalCompanySummary();
            return;
        }
        fiscalRuleSelectionByStore.set(activeFiscalCompanyKey, selectedCode);
        const selectedFiscal = {
            ...cloneFiscalObject(selectedRule.fiscal || {}),
            fiscalRuleCode: selectedCode,
            fiscalRuleName: getRuleLabel(selectedRule),
        };
        fiscalByCompany.set(activeFiscalCompanyKey, selectedFiscal);
        populateFiscalFields(selectedFiscal);
        updateFiscalCompanySummary();
    };

    const populateFiscalCompanySelect = (preferredKey = FISCAL_GENERAL_KEY) => {
        if (!fiscalCompanySelect) return;
        const knownStoreIds = new Set(storesList.map((store) => store._id));
        const options = [
            `<option value="${FISCAL_GENERAL_KEY}">Configuração geral</option>`,
        ];

        storesList.forEach((store) => {
            const label = getStoreDisplayName(store);
            options.push(`<option value="${store._id}">${label}</option>`);
            storeNameMap.set(store._id, label);
        });

        const extraKeys = Array.from(fiscalByCompany.keys())
            .filter((key) => key !== FISCAL_GENERAL_KEY && !knownStoreIds.has(key));

        extraKeys.forEach((key) => {
            if (!storeNameMap.has(key)) {
                storeNameMap.set(key, `Empresa não encontrada (${key})`);
            }
            options.push(`<option value="${key}">${storeNameMap.get(key)}</option>`);
        });

        fiscalCompanySelect.innerHTML = options.join('');
        const normalizedPreferred = isKnownCompanyKey(preferredKey) ? preferredKey : FISCAL_GENERAL_KEY;
        fiscalCompanySelect.value = normalizedPreferred;
        activeFiscalCompanyKey = normalizedPreferred;
    };

    const persistActiveFiscalData = () => {
        if (!activeFiscalCompanyKey) return;
        const snapshot = collectFiscalData();
        if (activeFiscalCompanyKey === FISCAL_GENERAL_KEY) {
            fiscalByCompany.set(FISCAL_GENERAL_KEY, snapshot);
            return;
        }
        if (isFiscalSnapshotDefault(snapshot)) {
            fiscalByCompany.delete(activeFiscalCompanyKey);
        } else {
            fiscalByCompany.set(activeFiscalCompanyKey, snapshot);
        }
    };

    // --- LOGICA DAS ABAS (Geral / Especificacoes) ---
    const normalizeTabId = (tabId) => {
        if (typeof tabId !== 'string') return '';
        return tabId.startsWith('#') ? tabId.slice(1) : tabId;
    };

    const productTabLinks = document.querySelectorAll('#product-tabs .tab-link');
    const productTabContents = {};
    productTabLinks.forEach((btn) => {
        const tabId = normalizeTabId(btn.dataset.tab);
        if (tabId) {
            productTabContents[tabId] = document.getElementById(tabId);
        }
    });

    function activateProductTab(tabId) {
        const normalizedTabId = normalizeTabId(tabId);
        if (!normalizedTabId || !productTabContents[normalizedTabId]) return;
        Object.entries(productTabContents).forEach(([id, el]) => {
            if (!el) return;
            const isTarget = id === normalizedTabId;
            if (isTarget) {
                el.classList.remove('hidden');
                el.removeAttribute('hidden');
                el.style.display = '';
            } else {
                el.classList.add('hidden');
                el.setAttribute('hidden', '');
                el.style.display = 'none';
            }
            el.setAttribute('aria-hidden', isTarget ? 'false' : 'true');
        });

        if (normalizedTabId === 'tab-stock') {
            const stockPanel = productTabContents['tab-stock'];
            const stockCard = stockPanel?.firstElementChild;
            if (stockCard) {
                stockCard.classList.remove('hidden');
                stockCard.removeAttribute('hidden');
                stockCard.style.display = '';
            }
        }

        productTabLinks.forEach((btn) => {
            const btnTabId = normalizeTabId(btn.dataset.tab);
            const isActive = btnTabId === normalizedTabId;
            btn.classList.toggle('text-primary', isActive);
            btn.classList.toggle('text-gray-500', !isActive);
            btn.classList.toggle('border-primary', isActive);
            btn.classList.toggle('border-transparent', !isActive);
            btn.classList.toggle('bg-primary/10', isActive);
            btn.classList.toggle('bg-white', !isActive);
            btn.classList.toggle('shadow-sm', isActive);
            btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
            btn.setAttribute('tabindex', isActive ? '0' : '-1');
        });

        updatePersistedProductEditState({ activeTab: normalizedTabId });
    }

    if (productTabLinks.length) {
        productTabLinks.forEach((btn) => {
            btn.addEventListener('click', () => activateProductTab(btn.dataset.tab));
            btn.addEventListener('keydown', (event) => {
                if (!['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
                const visibleTabs = Array.from(productTabLinks).filter((tab) => !tab.hidden && !tab.classList.contains('hidden') && !tab.disabled);
                const index = visibleTabs.indexOf(btn);
                if (index < 0 || !visibleTabs.length) return;
                event.preventDefault();
                const next = event.key === 'Home' ? 0 : event.key === 'End' ? visibleTabs.length - 1
                    : (index + (['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 1) + visibleTabs.length) % visibleTabs.length;
                activateProductTab(visibleTabs[next].dataset.tab);
                visibleTabs[next].focus();
            });
        });
        const availableTabIds = Array.from(productTabLinks)
            .filter((btn) => !btn.classList.contains('hidden'))
            .map((btn) => normalizeTabId(btn.dataset.tab))
            .filter(Boolean);
        const normalizedStoredTab = normalizeTabId(storedActiveTab);
        let initialTab = normalizedStoredTab && availableTabIds.includes(normalizedStoredTab)
            ? normalizedStoredTab
            : normalizeTabId(document.querySelector('#product-tabs .tab-link.text-primary')?.dataset.tab);
        if (!initialTab) {
            initialTab = normalizeTabId(productTabLinks[0]?.dataset.tab);
        }
        if (initialTab) activateProductTab(initialTab);
    }

    // --- ESTADO DA PÁGINA ---
    const urlParams = new URLSearchParams(window.location.search);
    const isFromNfeImport = urlParams.get('from') === 'nfe-import';
    const isEmbeddedIframeContext = (() => {
        try {
            return window.self !== window.top;
        } catch (_) {
            return false;
        }
    })();
    let productId = urlParams.get('id');
    let isEditMode = Boolean(productId);
    let productCategories = []; // Array de IDs das categorias selecionadas
    let allHierarchicalCategories = []; // Guarda a árvore de categorias
    let allFlatCategories = []; // Lista plana de categorias para consultas rápidas
    let supplierEntries = [];
    let productBarcodeList = [];
    let allDeposits = [];
    const depositStockMap = new Map();
    let lastSelectedProductUnit = getSelectedProductUnit();
    let duplicateCheckInProgress = false;
    let pendingImportedProductDraft = null;
    let currentImages = [];
    let imageOrderStatusTimeoutId = null;
    let priceHistoryEntries = [];
    let lastPriceHistoryProductId = null;
    const priceHistoryFilters = {
        search: '',
        campo: 'all',
        tela: 'all',
        autor: 'all',
    };
    const priceHistoryCurrencyFormatter = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
    const productSearchCurrencyFormatter = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
    const PRODUCT_SEARCH_COST_KEYS = ['custo', 'precoCusto', 'custoMedio', 'precoCompra', 'valorCusto'];
    const PRODUCT_SEARCH_SALE_KEYS = ['precoVenda', 'venda', 'preco', 'valorVenda', 'valor'];
    const PRODUCT_SEARCH_ID_KEYS = ['_id', 'id', 'productId', 'produtoId'];
    const productSearchTableState = {
        results: [],
        filters: {},
        sort: { key: '', direction: 'asc' },
    };
    let productSearchOriginalOrder = new WeakMap();
    let productSearchTableControlsInitialized = false;
    const priceHistoryDateFormatter = new Intl.DateTimeFormat('pt-BR', {
        dateStyle: 'short',
        timeStyle: 'short',
    });
    const priceHistoryDefaultEmptyMessage = priceHistoryEmptyState?.textContent?.trim()
        || 'Nenhuma alteração de preço registrada para este produto.';
    let priceHistoryLoading = false;
    let fractionalChildren = [];
    let fractionalSearchTimeoutId = null;
    let fractionalSearchAbortController = null;
    let currentProductSnapshot = null;
    const PRODUCT_SEARCH_RESULTS_COLUMNS = 5;
    const PRODUCT_SEARCH_DEFAULT_MESSAGE = 'Digite para buscar produtos pelo código ou descrição.';
    let productSearchAbortController = null;
    const letterInputPattern = /\p{L}/u;
    const letterGlobalPattern = /\p{L}+/gu;
    let lastSkuInputValue = skuInput?.value || '';

    const storedProductId = isFromNfeImport ? null : getPersistedProductEditStateValue('productId');
    if (!productId && storedProductId) {
        productId = storedProductId;
        isEditMode = true;
        try {
            const currentUrl = new URL(window.location.href);
            currentUrl.searchParams.set('id', productId);
            window.history.replaceState({}, '', currentUrl.toString());
        } catch (error) {
            console.warn('Não foi possível atualizar a URL com o produto persistido.', error);
        }
    }
    if (productId) {
        updatePersistedProductEditState({ productId });
    } else if (isFromNfeImport) {
        updatePersistedProductEditState({ productId: null });
    }

    const supplierDirectoryState = {
        items: [],
        loadingPromise: null,
        error: null,
        matches: [],
    };
    let supplierSearchDebounce = null;

    const digitsOnly = (value = '') => {
        if (value === null || value === undefined) return '';
        return String(value).replace(/\D+/g, '');
    };

    const cloneDeep = (value) => {
        if (value === null || value === undefined) return value;
        if (typeof structuredClone === 'function') {
            try {
                return structuredClone(value);
            } catch (error) {
                console.warn('Falha ao clonar estrutura com structuredClone.', error);
            }
        }
        try {
            return JSON.parse(JSON.stringify(value));
        } catch (error) {
            console.warn('Falha ao clonar estrutura com JSON.', error);
            return null;
        }
    };

    const preventAutoSaveForElement = (element) => {
        if (!element) return;
        ['input', 'change'].forEach((eventName) => {
            element.addEventListener(eventName, (event) => {
                event.stopPropagation();
            }, true);
        });
    };

    const normalizeSearchText = (value = '') => {
        if (value === null || value === undefined) return '';
        return String(value)
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase();
    };

    const parseLocalizedDecimalValue = (value) => {
        if (value === null || value === undefined) return null;
        const normalized = String(value).trim().replace(',', '.');
        if (!normalized) return null;
        const parsed = Number(normalized);
        return Number.isFinite(parsed) ? parsed : null;
    };

    const normalizeWeightToKg = (numericValue, unitRaw) => {
        if (!Number.isFinite(numericValue) || numericValue <= 0) return null;
        const unit = String(unitRaw || '').trim().toLowerCase();
        if (!unit) return null;
        if (unit.startsWith('kg') || unit === 'k') {
            return Math.round(numericValue * 1000) / 1000;
        }
        if (unit.startsWith('g') || unit.startsWith('gr')) {
            return Math.round((numericValue / 1000) * 1000) / 1000;
        }
        return null;
    };

    const extractDraftFactorAndWeightKgFromName = (rawName) => {
        const fallback = { factor: null, weightKg: null };
        if (typeof rawName !== 'string') return fallback;
        const source = rawName.trim();
        if (!source) return fallback;

        const factorAndWeightPattern = /(\d{1,4})\s*[xX×]\s*(\d+(?:[.,]\d+)?)\s*(kg|k|g|gr|grama|gramas)\b/i;
        const factorMatch = source.match(factorAndWeightPattern);
        if (factorMatch) {
            const factor = Number(factorMatch[1]);
            const weightNumeric = parseLocalizedDecimalValue(factorMatch[2]);
            const weightKg = normalizeWeightToKg(weightNumeric, factorMatch[3]);
            return {
                factor: Number.isFinite(factor) && factor > 0 ? factor : null,
                weightKg: Number.isFinite(weightKg) && weightKg > 0 ? weightKg : null,
            };
        }

        const standaloneWeightPattern = /(\d+(?:[.,]\d+)?)\s*(kg|k|g|gr|grama|gramas)\b/i;
        const weightMatch = source.match(standaloneWeightPattern);
        if (!weightMatch) return fallback;

        const weightNumeric = parseLocalizedDecimalValue(weightMatch[1]);
        const weightKg = normalizeWeightToKg(weightNumeric, weightMatch[2]);
        return {
            factor: null,
            weightKg: Number.isFinite(weightKg) && weightKg > 0 ? weightKg : null,
        };
    };

    const normalizeTagMatchText = (value = '') => String(value || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toUpperCase();

    const applyInferredSpecificationCheckboxesFromName = (rawName) => {
        const source = normalizeTagMatchText(rawName || '');

        const normalizedText = source.replace(/[^A-Z0-9]+/g, ' ').trim();
        const tokens = normalizedText ? normalizedText.split(/\s+/) : [];
        const tokenSet = new Set(tokens);

        const ageSet = new Set();
        const porteSet = new Set();

        const hasToken = (...aliases) => aliases.some((alias) => tokenSet.has(alias));
        const hasText = (pattern) => pattern.test(source);

        const hasCatType = hasToken('CAT', 'CATS', 'GATO', 'GATOS');
        const hasCastrado = tokens.some((token) => {
            const normalizedToken = normalizeTagMatchText(token || '');
            return (
                normalizedToken === 'CAS'
                || normalizedToken === 'STER'
                || normalizedToken.startsWith('CAST')
                || normalizedToken.startsWith('ESTERI')
                || normalizedToken.startsWith('STERIL')
            );
        });

        const hasFilhote = hasToken('FILHOTE', 'FILHOTES', 'FILH', 'JUNIOR', 'JUNI', 'JUNIO', 'JUN', 'JR');
        const hasAdulto = hasToken('ADULTO', 'ADULTOS', 'ADUL', 'AD');
        const hasSeniorByAgeRange = /(?:^|[^0-9])([6-9]|[1-9][0-9])\s*\+/.test(source);
        const hasSenior = hasToken('SENIOR', 'SENIO', 'SENI', 'SEN') || hasSeniorByAgeRange;

        if (hasFilhote) ageSet.add('FILHOTES');
        if (hasAdulto) ageSet.add('ADULTO');
        if (hasSenior) ageSet.add('SENIOR');

        const hasMiniPequeno = hasToken('RP', 'PQ', 'MINI', 'PEQUENO', 'PEQUENA', 'PEQUENOS', 'PEQUENAS');
        const hasMedio = hasToken('RM', 'M', 'MEDIO', 'MEDIA', 'MEDIOS', 'MEDIAS')
            || hasText(/\bRACAS?\s+MEDI[AO]S?\b/);
        const hasGrande = hasToken('RG', 'GRANDE', 'GRANDES');
        const hasGigante = hasToken('RGG', 'G', 'GG', 'GIG', 'GIGANTE', 'GIGANTES');

        if (hasMiniPequeno) {
            porteSet.add('MINI');
            porteSet.add('PEQUENO');
        }
        if (hasMedio) {
            porteSet.add('MEDIO');
        }
        if (hasGrande && !hasGigante) {
            porteSet.add('MEDIO');
            porteSet.add('GRANDE');
        }
        if (hasGigante) {
            porteSet.add('GRANDE');
            porteSet.add('GIGANTE');
        }

        const ageInputs = Array.from(document.querySelectorAll('input[name="spec-idade"]'));
        const porteInputs = Array.from(document.querySelectorAll('input[name="spec-porte"]'));
        const tipoInputs = Array.from(document.querySelectorAll('input[name="spec-tipo"]'));
        const castracaoInputs = Array.from(document.querySelectorAll('input[name="spec-castracao"]'));

        const applyCheckboxSelection = (inputs, expectedSet, fallbackAll = false) => {
            if (!inputs.length) return;
            const shouldFallbackAll = fallbackAll && (!expectedSet || expectedSet.size === 0);
            inputs.forEach((input) => {
                if (!(input instanceof HTMLInputElement)) return;
                const normalizedValue = normalizeTagMatchText(input.value || '');
                const isChecked = shouldFallbackAll || expectedSet.has(normalizedValue);
                input.checked = Boolean(isChecked);
            });
        };
        // Na ausência de indicadores de idade, usa Adulto como padrão.
        if (ageSet.size === 0) {
            ageSet.add('ADULTO');
        }
        applyCheckboxSelection(ageInputs, ageSet, false);
        // Tipo: se vier gato/cat marca Gatos; senão marca Cães por padrão.
        applyCheckboxSelection(tipoInputs, new Set([normalizeTagMatchText(hasCatType ? 'Gatos' : 'Cães')]), false);
        // Castrado: só marca "Castrado" se explicitamente identificado, senão "Não castrado".
        applyCheckboxSelection(castracaoInputs, new Set([normalizeTagMatchText(hasCastrado ? 'Castrado' : 'Não castrado')]), false);
        // Para gatos, não usar porte/raça. Para os demais, aplica a lógica padrão de porte.
        if (hasCatType) {
            porteInputs.forEach((input) => {
                if (input instanceof HTMLInputElement) {
                    input.checked = false;
                }
            });
        } else {
            // Na ausência de indicador de porte, marca todos os portes.
            applyCheckboxSelection(porteInputs, porteSet, true);
        }
    };

    const normalizeDraftRuleField = (value = '') => {
        const normalized = normalizeTagMatchText(String(value || '').replace(/_/g, ' ')).trim();
        if (!normalized) return '';
        if (normalized === 'MARCA') return 'marca';
        if (normalized === 'IDADE') return 'idade';
        if (normalized === 'CASTRADO') return 'castrado';
        if (normalized === 'TIPO') return 'tipo';
        if (normalized === 'PORTE') return 'porte';
        return '';
    };

    const parseSupplierImportRule = (rule) => {
        if (!rule) return null;
        if (typeof rule === 'string') {
            const parts = rule.split(';').map((part) => String(part || '').trim());
            if (parts.length < 3) return null;
            const trigger = parts.shift().replace(/_/g, ' ').trim();
            const field = normalizeDraftRuleField(parts.shift());
            const value = parts.join(';').replace(/_/g, ' ').trim();
            if (!trigger || !field || !value) return null;
            return { trigger, field, value };
        }
        if (typeof rule === 'object') {
            const trigger = String(rule.trigger || '').replace(/_/g, ' ').trim();
            const field = normalizeDraftRuleField(rule.field);
            const value = String(rule.value || '').replace(/_/g, ' ').trim();
            if (!trigger || !field || !value) return null;
            return { trigger, field, value };
        }
        return null;
    };

    const applySupplierImportRulesFromDraft = (rawName, draft) => {
        const rules = Array.isArray(draft?.supplier?.importProductRules)
            ? draft.supplier.importProductRules
            : [];
        if (!rules.length) return;

        const source = normalizeTagMatchText(rawName || '');
        const normalizedText = source.replace(/[^A-Z0-9]+/g, ' ').trim();
        const paddedText = ` ${normalizedText} `;
        const tokenSet = new Set(normalizedText ? normalizedText.split(/\s+/) : []);
        const matchesTrigger = (trigger) => {
            const normalizedTrigger = normalizeTagMatchText(trigger || '');
            if (!normalizedTrigger) return false;
            if (normalizedTrigger.includes(' ')) {
                return paddedText.includes(` ${normalizedTrigger} `);
            }
            return tokenSet.has(normalizedTrigger) || paddedText.includes(` ${normalizedTrigger} `);
        };

        const ageSet = new Set();
        const porteSet = new Set();
        const ruleTipoSet = new Set();
        const ruleCastracaoSet = new Set();
        let ruleMarca = '';

        const resolveAgeValues = (value) => {
            const normalized = normalizeTagMatchText(value || '');
            const result = new Set();
            if (/(^|[^A-Z0-9])(FILHOTES?|FILH|FILHOTE|JUNIOR|JUNI|JUNIO|JUN|JR)([^A-Z0-9]|$)/.test(` ${normalized} `)) result.add('FILHOTES');
            if (/(^|[^A-Z0-9])(ADULTOS?|ADULTO|ADUL|AD)([^A-Z0-9]|$)/.test(` ${normalized} `)) result.add('ADULTO');
            if (/(^|[^A-Z0-9])(SENIOR|SENIO|SENI|SEN)([^A-Z0-9]|$)/.test(` ${normalized} `)) result.add('SENIOR');
            if (/(?:^|[^0-9])([6-9]|[1-9][0-9])\s*\+/.test(normalized)) result.add('SENIOR');
            return result;
        };
        const resolvePorteValues = (value) => {
            const normalized = normalizeTagMatchText(value || '');
            const result = new Set();
            if (/(^|[^A-Z0-9])(RP|PQ|MINI|PEQUEN[OA]S?)([^A-Z0-9]|$)/.test(` ${normalized} `)) {
                result.add('MINI');
                result.add('PEQUENO');
            }
            if (/(^|[^A-Z0-9])(RM|M|MEDI[AO]S?|RACAS?\s+MEDI[AO]S?)([^A-Z0-9]|$)/.test(` ${normalized} `)) {
                result.add('MEDIO');
            }
            const hasGrande = /(^|[^A-Z0-9])(RG|GRANDE|GRANDES)([^A-Z0-9]|$)/.test(` ${normalized} `);
            const hasGigante = /(^|[^A-Z0-9])(RGG|G|GG|GIG|GIGANTE|GIGANTES)([^A-Z0-9]|$)/.test(` ${normalized} `);
            if (hasGrande && !hasGigante) {
                result.add('MEDIO');
                result.add('GRANDE');
            }
            if (hasGigante) {
                result.add('GRANDE');
                result.add('GIGANTE');
            }
            return result;
        };
        const resolveTipo = (value) => {
            const normalized = normalizeTagMatchText(value || '');
            if (/(^|[^A-Z0-9])(CAT|CATS|GATO|GATOS)([^A-Z0-9]|$)/.test(` ${normalized} `)) return 'Gatos';
            if (/(^|[^A-Z0-9])(CAO|CAES|CACHORRO|CACHORROS|DOG|DOGS)([^A-Z0-9]|$)/.test(` ${normalized} `)) return 'Cães';
            if (/(^|[^A-Z0-9])(PASSARO|PASSAROS|AVE|AVES|BIRD|BIRDS)([^A-Z0-9]|$)/.test(` ${normalized} `)) return 'Pássaros';
            if (/(^|[^A-Z0-9])(OUTRO|OUTROS)([^A-Z0-9]|$)/.test(` ${normalized} `)) return 'Outros';
            return '';
        };
        const resolveCastracao = (value) => {
            const normalized = normalizeTagMatchText(value || '');
            if (
                /(^|[^A-Z0-9])(CAST[A-Z0-9]*|CASTRADO[A-Z0-9]*|ESTERI[A-Z0-9]*|STER[A-Z0-9]*|CAS)([^A-Z0-9]|$)/.test(
                    ` ${normalized} `
                )
            ) {
                return 'Castrado';
            }
            return 'Não castrado';
        };

        rules.forEach((entry) => {
            const rule = parseSupplierImportRule(entry);
            if (!rule || !matchesTrigger(rule.trigger)) return;
            if (rule.field === 'marca') {
                ruleMarca = rule.value;
                return;
            }
            if (rule.field === 'idade') {
                resolveAgeValues(rule.value).forEach((item) => ageSet.add(item));
                return;
            }
            if (rule.field === 'porte') {
                resolvePorteValues(rule.value).forEach((item) => porteSet.add(item));
                return;
            }
            if (rule.field === 'tipo') {
                const parsedTipo = resolveTipo(rule.value);
                if (parsedTipo) ruleTipoSet.add(normalizeTagMatchText(parsedTipo));
                return;
            }
            if (rule.field === 'castrado') {
                ruleCastracaoSet.add(normalizeTagMatchText(resolveCastracao(rule.value)));
            }
        });

        if (ruleMarca) {
            const brandInput = form?.querySelector('#marca');
            if (brandInput) {
                brandInput.value = ruleMarca;
            }
        }

        if (ruleTipoSet.size > 0) {
            document.querySelectorAll('input[name="spec-tipo"]').forEach((input) => {
                if (!(input instanceof HTMLInputElement)) return;
                input.checked = ruleTipoSet.has(normalizeTagMatchText(input.value));
            });
        }

        if (ruleCastracaoSet.size > 0) {
            document.querySelectorAll('input[name="spec-castracao"]').forEach((input) => {
                if (!(input instanceof HTMLInputElement)) return;
                input.checked = ruleCastracaoSet.has(normalizeTagMatchText(input.value));
            });
        }

        if (ageSet.size > 0) {
            document.querySelectorAll('input[name="spec-idade"]').forEach((input) => {
                if (!(input instanceof HTMLInputElement)) return;
                const normalized = normalizeTagMatchText(input.value || '');
                input.checked = ageSet.has(normalized);
            });
        }

        const isCatType = Array.from(document.querySelectorAll('input[name="spec-tipo"]'))
            .some((input) => input instanceof HTMLInputElement
                && input.checked
                && normalizeTagMatchText(input.value || '') === 'GATOS');

        if (isCatType) {
            document.querySelectorAll('input[name="spec-porte"]').forEach((input) => {
                if (input instanceof HTMLInputElement) input.checked = false;
            });
            return;
        }

        if (porteSet.size > 0) {
            document.querySelectorAll('input[name="spec-porte"]').forEach((input) => {
                if (!(input instanceof HTMLInputElement)) return;
                const normalized = normalizeTagMatchText(input.value || '');
                input.checked = porteSet.has(normalized);
            });
        }
    };

    const applyDefaultIatAndProductType = () => {
        const iatSelect = form?.querySelector('#iat');
        if (iatSelect && Array.from(iatSelect.options || []).some((option) => option.value === 'Arredondamento')) {
            iatSelect.value = 'Arredondamento';
        }

        const tipoProdutoSelect = form?.querySelector('#tipo-produto');
        if (
            tipoProdutoSelect
            && Array.from(tipoProdutoSelect.options || []).some((option) => option.value === 'Revenda')
        ) {
            tipoProdutoSelect.value = 'Revenda';
        }
    };

    const getTodayDateString = () => {
        const today = new Date();
        today.setMinutes(today.getMinutes() - today.getTimezoneOffset());
        return today.toISOString().split('T')[0];
    };

    const normalizeDateToInputValue = (rawDate) => {
        if (!rawDate && rawDate !== 0) return '';
        const rawString = String(rawDate).trim();
        if (!rawString) return '';
        const [datePart] = rawString.split('T');
        if (/^\d{4}-\d{2}-\d{2}$/.test(datePart)) {
            return datePart;
        }
        const parsed = new Date(rawString);
        if (Number.isNaN(parsed.getTime())) return '';
        return parsed.toISOString().split('T')[0];
    };

    const updateVigenciaDateToToday = () => {
        if (!vigenciaInput) return;
        const today = getTodayDateString();
        if (vigenciaInput.value !== today) {
            vigenciaInput.value = today;
        }
    };

    const IMAGE_INPUT_SUBMIT_GUARD_MS = 1200;
    let imageUploadInProgress = false;
    let imageInputInteractionAt = 0;

    const getAuthToken = () => {
        try {
            return JSON.parse(localStorage.getItem('loggedInUser') || 'null')?.token || null;
        } catch (error) {
            console.error('Erro ao recuperar o token do usuário logado.', error);
            return null;
        }
    };

    const normalizeBarcodeValue = (value) => String(value || '').trim();

    const syncLegacyAdditionalBarcodeField = () => {
        if (!barcodeAdditionalField) return;
        const additional = productBarcodeList.slice(1);
        barcodeAdditionalField.value = additional.join('\n');
    };

    const syncPrimaryBarcodeField = () => {
        const primaryBarcode = productBarcodeList[0] || '';
        if (barcodeInput) {
            barcodeInput.value = primaryBarcode;
        }
    };

    const renderProductBarcodeList = () => {
        if (!barcodeListBody) return;
        if (barcodeMainInput) barcodeMainInput.value = '';
        barcodeListBody.innerHTML = '';

        if (!productBarcodeList.length) {
            if (barcodeListEmpty) barcodeListEmpty.classList.remove('hidden');
            syncLegacyAdditionalBarcodeField();
            syncPrimaryBarcodeField();
            return;
        }

        if (barcodeListEmpty) barcodeListEmpty.classList.add('hidden');
        productBarcodeList.forEach((code, index) => {
            const row = document.createElement('tr');

            const codeCell = document.createElement('td');
            codeCell.className = 'px-3 py-2 text-xs text-gray-700';
            codeCell.textContent = code;

            const actionCell = document.createElement('td');
            actionCell.className = 'px-3 py-2 text-right';
            const removeButton = document.createElement('button');
            removeButton.type = 'button';
            removeButton.className = 'inline-flex items-center gap-1 rounded-md border border-red-200 px-2 py-1 text-[11px] font-semibold text-red-600 transition hover:bg-red-50 focus:outline-none focus:ring-2 focus:ring-red-200';
            removeButton.innerHTML = '<i class="fas fa-trash"></i> Remover';
            removeButton.dataset.barcodeIndex = String(index);
            actionCell.appendChild(removeButton);

            row.append(codeCell, actionCell);
            barcodeListBody.appendChild(row);
        });

        syncLegacyAdditionalBarcodeField();
        syncPrimaryBarcodeField();
    };

    const setProductBarcodeList = (codes = []) => {
        const unique = [];
        const seen = new Set();
        codes.forEach((rawCode) => {
            const code = normalizeBarcodeValue(rawCode);
            if (!code || seen.has(code)) return;
            seen.add(code);
            unique.push(code);
        });
        productBarcodeList = unique;
        renderProductBarcodeList();
    };

    const addBarcodeToProductList = (rawCode) => {
        const code = normalizeBarcodeValue(rawCode);
        if (!code) return;
        if (productBarcodeList.includes(code)) {
            showToastMessage('Este código de barras já foi adicionado.', 'warning');
            return;
        }
        productBarcodeList.push(code);
        renderProductBarcodeList();
        markProductAsModified();
    };

    const buildProductUpdatePayload = (options = {}) => {
        const { ignoreFractionalErrors = false } = options;
        if (!form) {
            return { productName: '', updateData: null };
        }

        const formData = new FormData(form);
        const parseCurrencyField = (value) => {
            const parsed = parseLocalizedNumberInput(value);
            return Number.isFinite(parsed) ? parsed : null;
        };
        const productName = (formData.get('nome') || '').trim();

        const allBarcodes = Array.isArray(productBarcodeList) ? [...productBarcodeList] : [];
        const primaryBarcode = allBarcodes[0] || '';
        const additionalBarcodesRaw = allBarcodes.slice(1);

        const depositPayload = [];
        depositStockMap.forEach((entry, depositId) => {
            if (!depositId) return;
            const unidade = (entry?.unidade || '').trim();
            const quantidadeValue = entry?.quantidade;
            const hasQuantity = quantidadeValue !== null && quantidadeValue !== undefined && quantidadeValue !== '';
            if (!hasQuantity && !unidade) return;
            const parsedQuantity = Number(quantidadeValue);
            depositPayload.push({
                deposito: depositId,
                quantidade: Number.isFinite(parsedQuantity) ? parsedQuantity : 0,
                unidade,
            });
        });

        const totalStock = depositPayload.reduce((sum, item) => sum + (Number(item.quantidade) || 0), 0);

        persistActiveFiscalData();
        const generalFiscal = cloneFiscalObject(fiscalByCompany.get(FISCAL_GENERAL_KEY) || collectFiscalData());
        const fiscalPerCompanyPayload = {};
        fiscalByCompany.forEach((value, key) => {
            if (key === FISCAL_GENERAL_KEY) return;
            fiscalPerCompanyPayload[key] = cloneFiscalObject(value);
        });

        const dataCadastroValue = formData.get('data-cadastro');
        const dataVigenciaValue = formData.get('data-vigencia');
        const pesoValue = formData.get('peso');
        const iatValue = formData.get('iat');
        const tipoProdutoValue = formData.get('tipo-produto');
        const ncmValue = formData.get('ncm');
        const promoPriceRawValue = formData.get('promo-preco');
        const promoPriceValue = typeof promoPriceRawValue === 'string'
            ? promoPriceRawValue.trim()
            : promoPriceRawValue;

        const parsedPeso = pesoValue ? Number(pesoValue) : null;

        const selectedProductTypes = Array.from(form.querySelectorAll('input[name="spec-tipo"]:checked')).map((input) => input.value);
        const selectedCastracoes = Array.from(form.querySelectorAll('input[name="spec-castracao"]:checked')).map((input) => input.value);

        const updateData = {
            nome: productName,
            cod: (formData.get('cod') || '').trim(),
            codbarras: primaryBarcode || (formData.get('codbarras') || '').trim(),
            descricao: detailedDescriptionInput ? detailedDescriptionInput.value : formData.get('descricao'),
            marca: formData.get('marca'),
            unidade: formData.get('unidade'),
            referencia: formData.get('referencia'),
            custo: parseCurrencyField(formData.get('custo')),
            venda: parseCurrencyField(formData.get('venda')),
            precoClube: promoPriceValue === '' ? null : parseCurrencyField(promoPriceValue),
            categorias: productCategories,
            fornecedores: supplierEntries.map((item) => ({
                fornecedor: item.fornecedor,
                documentoFornecedor: item.documentoFornecedor || null,
                nomeProdutoFornecedor: item.nomeProdutoFornecedor || null,
                codigoProduto: item.codigoProduto || null,
                unidadeEntrada: item.unidadeEntrada || null,
                tipoCalculo: item.tipoCalculo || null,
                valorCalculo: item.valorCalculo,
            })),
            especificacoes: {
                idade: Array.from(form.querySelectorAll('input[name="spec-idade"]:checked')).map(i => i.value),
                pet: selectedProductTypes,
                tipo: selectedProductTypes,
                castracao: selectedCastracoes,
                porteRaca: Array.from(form.querySelectorAll('input[name="spec-porte"]:checked')).map(i => i.value),
                apresentacao: (document.getElementById('spec-apresentacao')?.value || '').trim()
            },
            codigosComplementares: additionalBarcodesRaw,
            fiscal: generalFiscal,
            fiscalPorEmpresa: fiscalPerCompanyPayload,
            naoMostrarNoSite: Boolean(hideOnSiteCheckbox?.checked),
            enviarParaIfood: Boolean(sendToIfoodCheckbox?.checked),
            inativo: Boolean(inactiveCheckbox?.checked),
            semGtin: Boolean(semGtinCheckbox?.checked),
            dataCadastro: dataCadastroValue ? dataCadastroValue : null,
            dataVigencia: dataVigenciaValue ? dataVigenciaValue : null,
            peso: Number.isFinite(parsedPeso) ? parsedPeso : null,
            iat: iatValue || null,
            tipoProduto: tipoProdutoValue || null,
            ncm: ncmValue ? ncmValue.trim() : null,
        };

        const fractionalEnabled = Boolean(fractionedCheckbox?.checked);
        const fractionalErrors = [];

        if (fractionalEnabled) {
            const seenChildren = new Set();
            const fractionalItemsPayload = [];
            fractionalChildren.forEach((child, index) => {
                const productKey = child?.productId ? String(child.productId) : '';
                if (!productKey) {
                    fractionalErrors.push(`Produto filho inválido na posição ${index + 1}.`);
                    return;
                }
                if (productId && productKey === String(productId)) {
                    fractionalErrors.push('O produto não pode ser configurado como filho de si mesmo.');
                    return;
                }
                if (seenChildren.has(productKey)) {
                    fractionalErrors.push('Existem produtos filhos duplicados na configuração de fracionamento.');
                    return;
                }
                const metrics = computeFractionChildMetrics(child);
                if (!metrics.baseQuantity || metrics.baseQuantity <= 0) {
                    fractionalErrors.push(`Informe a quantidade utilizada do produto filho ${child?.nome || productKey}.`);
                    return;
                }
                if (!metrics.fractionQuantity || metrics.fractionQuantity <= 0) {
                    fractionalErrors.push(`Informe a quantidade após fracionamento do produto filho ${child?.nome || productKey}.`);
                    return;
                }
                seenChildren.add(productKey);
                fractionalItemsPayload.push({
                    produto: productKey,
                    quantidadeOrigem: metrics.baseQuantity,
                    quantidadeFracionada: metrics.fractionQuantity,
                });
            });

            if (!fractionalChildren.length) {
                fractionalErrors.push('Adicione ao menos um produto filho para configurar o fracionamento.');
            }

            if (fractionalErrors.length) {
                if (!ignoreFractionalErrors) {
                    return { productName, updateData: null, fractionalErrors };
                }
                updateData.fracionado = {
                    ativo: true,
                    itens: fractionalItemsPayload,
                };
                updateData.estoques = [];
            } else {
                const summary = calculateFractionalSummary();
                const normalizedStock = Number.isFinite(summary.normalizedStock)
                    ? summary.normalizedStock
                    : normalizeFractionalStockValue(summary.stock);
                updateData.fracionado = {
                    ativo: true,
                    itens: fractionalItemsPayload,
                    custoCalculado: Number.isFinite(summary.cost) ? summary.cost : null,
                    estoqueEquivalente: Number.isFinite(normalizedStock) ? normalizedStock : null,
                };
                updateData.estoques = [];
                updateData.stock = Number.isFinite(normalizedStock) ? normalizedStock : 0;
            }
        } else {
            updateData.fracionado = {
                ativo: false,
                itens: [],
            };
            updateData.estoques = depositPayload;
            updateData.stock = totalStock;
        }

        if (isEditMode && currentProductSnapshot) {
            updateData._editor = 'product-workspace-v2';
            updateData.expectedUpdatedAt = currentProductSnapshot.updatedAt;
            const inventory = JSON.stringify({ stock: updateData.stock, estoques: updateData.estoques });
            if (loadedInventory === inventory) {
                delete updateData.stock;
                delete updateData.estoques;
            }
            if (loadedFraction === JSON.stringify(updateData.fracionado)) delete updateData.fracionado;
        }
        return { productName, updateData, fractionalErrors };
    };

    const markProductAsModified = () => {
        hasPendingChanges = true;
        setSaveStatus('Alterações não salvas. Use Salvar para confirmar.', 'pending');
        updateVigenciaDateToToday();
    };

    const escapeHtml = (value) => {
        if (value === null || value === undefined) return '';
        return String(value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    };

    const showToastMessage = (message, type = 'info', duration = 4000) => {
        if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
            window.showToast(message, type, duration);
            return;
        }
        const normalizedType = type ? String(type).toUpperCase() : 'INFO';
        console.log(`[${normalizedType}] ${message}`);
    };

    const normalizeFileList = (fileList) => {
        if (!fileList) return [];
        const list = Array.from(fileList);
        return list.filter((file) => file instanceof File);
    };

    const setImageDropzoneHighlight = (active) => {
        if (!imageUploadDropzone) return;
        imageUploadDropzone.classList.toggle('border-primary/70', Boolean(active));
        imageUploadDropzone.classList.toggle('bg-primary/5', Boolean(active));
    };
    const handleImmediateImageUpload = async (fileList) => {
        imageInputInteractionAt = Date.now();
        const files = normalizeFileList(fileList);
        if (!files.length) {
            if (imageUploadInput) imageUploadInput.value = '';
            return;
        }

        if (!isEditMode || !productId) {
            showToastMessage('Salve o produto primeiro para habilitar o upload de imagens.', 'warning');
            if (imageUploadInput) imageUploadInput.value = '';
            return;
        }

        if (imageUploadInProgress) {
            showToastMessage('Já existe um upload de imagens em andamento.', 'info');
            if (imageUploadInput) imageUploadInput.value = '';
            return;
        }

        const token = getAuthToken();
        if (!token) {
            showToastMessage('Sessão expirada. Faça login novamente para enviar imagens.', 'error');
            if (imageUploadInput) imageUploadInput.value = '';
            return;
        }

        imageUploadInProgress = true;
        if (imageUploadInput) imageUploadInput.disabled = true;
        showImageOrderStatus({ message: 'Enviando imagens...', tone: 'saving', persistent: true });

        try {
            const uploadedPayload = await uploadProductImages(productId, files, token);
            if (uploadedPayload) {
                syncCurrentImagesFromProductPayload(uploadedPayload);
            }
            showImageOrderStatus({ message: 'Imagens atualizadas com sucesso.', tone: 'success' });
        } catch (error) {
            const message = error?.message || 'Não foi possível enviar as imagens.';
            showImageOrderStatus({ message, tone: 'error' });
            showToastMessage(message, 'error');
        } finally {
            imageUploadInProgress = false;
            if (imageUploadInput) {
                imageUploadInput.disabled = false;
                imageUploadInput.value = '';
            }
        }
    };

    const formatPriceHistoryCurrency = (value) => {
        if (value === null || value === undefined || value === '') return '-';
        const numeric = Number(value);
        if (!Number.isFinite(numeric)) return '-';
        return priceHistoryCurrencyFormatter.format(numeric);
    };

    const formatPriceHistoryDate = (value) => {
        if (!value) return '-';
        const parsed = value instanceof Date ? value : new Date(value);
        if (Number.isNaN(parsed.getTime())) return '-';
        return priceHistoryDateFormatter.format(parsed);
    };

    const getPriceHistoryAuthor = (entry) => {
        if (!entry) return '';
        const rawAuthor = typeof entry.autor === 'string' ? entry.autor.trim() : '';
        if (rawAuthor) return rawAuthor;
        const authorName = typeof entry.autorNome === 'string' ? entry.autorNome.trim() : '';
        if (authorName) return authorName;
        const authorEmail = typeof entry.autorEmail === 'string' ? entry.autorEmail.trim() : '';
        return authorEmail;
    };

    const setPriceHistoryLoadingState = (loading) => {
        priceHistoryLoading = Boolean(loading);
        if (priceHistoryLoadingState) {
            priceHistoryLoadingState.classList.toggle('hidden', !priceHistoryLoading);
        }
    };

    const updatePriceHistoryEmptyState = (message = priceHistoryDefaultEmptyMessage, show = true) => {
        if (!priceHistoryEmptyState) return;
        priceHistoryEmptyState.textContent = message;
        priceHistoryEmptyState.classList.toggle('hidden', !show);
    };

    const updatePriceHistoryErrorState = (message = '', show = false) => {
        if (!priceHistoryErrorState) return;
        if (message) {
            priceHistoryErrorState.textContent = message;
        } else {
            priceHistoryErrorState.textContent = 'Não foi possível carregar o histórico de preços. Tente novamente.';
        }
        priceHistoryErrorState.classList.toggle('hidden', !show);
    };

    const normalizePriceHistoryFilterText = (value = '') => normalizeSearchText(value);

    const parsePriceHistoryNumericValue = (value) => {
        if (value === null || value === undefined) return null;
        if (typeof value === 'number') {
            return Number.isFinite(value) ? value : null;
        }
        const trimmed = String(value).trim();
        if (!trimmed) return null;
        const normalized = trimmed
            .replace(/\s+/g, '')
            .replace(/\./g, '')
            .replace(/,/g, '.')
            .replace(/[^0-9.+-]/g, '');
        if (!normalized) return null;
        const parsed = Number(normalized);
        return Number.isFinite(parsed) ? parsed : null;
    };

    const buildPriceHistoryCurrencyFilterText = (displayValue, numericValue) => {
        const parts = [];
        if (displayValue) {
            parts.push(String(displayValue));
        }
        if (Number.isFinite(numericValue)) {
            parts.push(String(numericValue));
            parts.push(numericValue.toFixed(2));
            parts.push(numericValue.toLocaleString('pt-BR', {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
            }));
        }
        return parts.join(' ');
    };

    const buildPriceHistoryRowData = (entry, index) => {
        const codRaw = entry?.cod ?? entry?.codigo ?? entry?.codigoProduto ?? entry?.sku ?? '';
        const codDisplay = codRaw ? String(codRaw) : '-';
        const descricaoDisplay = entry?.descricao ? String(entry.descricao) : '-';
        const dataRaw = entry?.dataAlteracao ? String(entry.dataAlteracao) : '';
        const dataDisplay = formatPriceHistoryDate(dataRaw);
        const telaDisplay = entry?.tela ? String(entry.tela) : '-';
        const autorDisplay = getPriceHistoryAuthor(entry) || '-';
        const valorAnteriorNumeric = parsePriceHistoryNumericValue(entry?.valorAnterior);
        const valorNovoNumeric = parsePriceHistoryNumericValue(entry?.valorNovo);
        const valorAnteriorDisplay = formatPriceHistoryCurrency(entry?.valorAnterior);
        const valorNovoDisplay = formatPriceHistoryCurrency(entry?.valorNovo);
        const campoDisplay = entry?.campo ? String(entry.campo) : '-';

        const dataTimestamp = (() => {
            if (!dataRaw) return null;
            const parsed = new Date(dataRaw);
            const time = parsed.getTime();
            return Number.isFinite(time) ? time : null;
        })();
        const dataIso = Number.isFinite(dataTimestamp) ? new Date(dataTimestamp).toISOString() : '';

        return {
            entry,
            index,
            originalIndex: index,
            displays: {
                cod: codDisplay,
                descricao: descricaoDisplay,
                dataAlteracao: dataDisplay,
                tela: telaDisplay,
                autor: autorDisplay,
                valorAnterior: valorAnteriorDisplay,
                valorNovo: valorNovoDisplay,
                campo: campoDisplay,
            },
            filterTexts: {
                cod: [codDisplay, codRaw].filter(Boolean).join(' '),
                descricao: descricaoDisplay,
                dataAlteracao: [dataRaw, dataDisplay, dataIso].filter(Boolean).join(' '),
                tela: telaDisplay,
                autor: autorDisplay,
                valorAnterior: buildPriceHistoryCurrencyFilterText(valorAnteriorDisplay, valorAnteriorNumeric),
                valorNovo: buildPriceHistoryCurrencyFilterText(valorNovoDisplay, valorNovoNumeric),
                campo: campoDisplay,
            },
            sortValues: {
                cod: codDisplay === '-' ? '' : codDisplay,
                descricao: descricaoDisplay === '-' ? '' : descricaoDisplay,
                dataAlteracao: dataTimestamp,
                tela: telaDisplay === '-' ? '' : telaDisplay,
                autor: autorDisplay === '-' ? '' : autorDisplay,
                valorAnterior: Number.isFinite(valorAnteriorNumeric) ? valorAnteriorNumeric : null,
                valorNovo: Number.isFinite(valorNovoNumeric) ? valorNovoNumeric : null,
                campo: campoDisplay === '-' ? '' : campoDisplay,
            },
        };
    };

    const applyPriceHistoryColumnFilters = (rows) => {
        if (!Array.isArray(rows) || !rows.length) {
            return [];
        }
        const filters = priceHistoryTableState.columnFilters || {};
        const activeFilters = Object.entries(filters).filter(([, value]) => normalizePriceHistoryFilterText(value));
        if (!activeFilters.length) {
            return rows;
        }
        return rows.filter((row) =>
            activeFilters.every(([key, value]) => {
                const normalizedFilter = normalizePriceHistoryFilterText(value);
                if (!normalizedFilter) return true;
                const columnValue = row?.filterTexts?.[key] ?? '';
                const normalizedColumn = normalizePriceHistoryFilterText(columnValue);
                return window.adminTextMatches(normalizedColumn,normalizedFilter);
            })
        );
    };

    const applyPriceHistorySort = (rows) => {
        if (!Array.isArray(rows) || !rows.length) {
            return [];
        }
        const { sort } = priceHistoryTableState;
        const sortKey = sort?.key || '';
        if (!sortKey) {
            return rows.slice();
        }
        const sortDirection = sort?.direction === 'desc' ? 'desc' : 'asc';
        const multiplier = sortDirection === 'desc' ? -1 : 1;
        return rows
            .slice()
            .sort((a, b) => {
                const valueA = a?.sortValues?.[sortKey];
                const valueB = b?.sortValues?.[sortKey];
                if (Number.isFinite(valueA) || Number.isFinite(valueB)) {
                    const safeA = Number.isFinite(valueA) ? valueA : Number.NEGATIVE_INFINITY;
                    const safeB = Number.isFinite(valueB) ? valueB : Number.NEGATIVE_INFINITY;
                    if (safeA === safeB) {
                        const indexA = Number.isFinite(a?.originalIndex) ? a.originalIndex : 0;
                        const indexB = Number.isFinite(b?.originalIndex) ? b.originalIndex : 0;
                        return indexA - indexB;
                    }
                    return safeA > safeB ? multiplier : -multiplier;
                }
                const textA = String(valueA ?? '').trim();
                const textB = String(valueB ?? '').trim();
                const comparison = textA.localeCompare(textB, 'pt-BR', {
                    sensitivity: 'base',
                    numeric: true,
                });
                if (comparison === 0) {
                    const indexA = Number.isFinite(a?.originalIndex) ? a.originalIndex : 0;
                    const indexB = Number.isFinite(b?.originalIndex) ? b.originalIndex : 0;
                    return indexA - indexB;
                }
                return comparison * multiplier;
            });
    };

    const updatePriceHistorySortButtons = () => {
        const activeKey = priceHistoryTableState.sort?.key || '';
        const activeDirection = priceHistoryTableState.sort?.direction === 'desc' ? 'desc' : 'asc';

        priceHistorySortHeaders.forEach((header, key) => {
            if (!header) return;
            if (key === activeKey && activeKey) {
                header.setAttribute('aria-sort', activeDirection === 'desc' ? 'descending' : 'ascending');
            } else {
                header.removeAttribute('aria-sort');
            }
        });

        priceHistorySortButtonsMeta.forEach((meta, button) => {
            if (!button) return;
            const isActive = activeKey && meta.key === activeKey && meta.direction === activeDirection;
            button.classList.toggle('text-primary', isActive);
            button.classList.toggle('border-primary/60', isActive);
            button.classList.toggle('bg-primary/10', isActive);
            button.setAttribute('aria-pressed', isActive ? 'true' : 'false');
        });
    };

    const setPriceHistoryColumnFilterValue = (key, value, { updateInput = false } = {}) => {
        if (!key) return;
        const normalizedValue = value || '';
        priceHistoryTableState.columnFilters[key] = normalizedValue;
        if (updateInput) {
            const input = priceHistoryColumnFilterInputs.get(key);
            if (input && input.value !== normalizedValue) {
                input.value = normalizedValue;
            }
        }
        renderPriceHistoryTable();
    };

    const setPriceHistorySort = (key, direction, { silent = false } = {}) => {
        if (key) {
            priceHistoryTableState.sort = {
                key,
                direction: direction === 'desc' ? 'desc' : 'asc',
            };
        } else {
            priceHistoryTableState.sort = { ...PRICE_HISTORY_DEFAULT_SORT };
        }
        updatePriceHistorySortButtons();
        if (!silent) {
            renderPriceHistoryTable();
        }
    };

    const initializePriceHistoryTableInteractions = () => {
        priceHistoryColumnFilterInputs.clear();
        priceHistorySortButtonsMeta.clear();
        priceHistorySortHeaders.clear();

        document.querySelectorAll('[data-price-history-filter]').forEach((input) => {
            const key = input?.dataset?.priceHistoryFilter;
            if (!key) return;
            priceHistoryColumnFilterInputs.set(key, input);
            if (!(key in priceHistoryTableState.columnFilters)) {
                priceHistoryTableState.columnFilters[key] = input.value || '';
            }
            input.addEventListener('input', (event) => {
                setPriceHistoryColumnFilterValue(key, event.target.value || '');
            });
        });

        document.querySelectorAll('[data-price-history-sort]').forEach((button) => {
            const key = button?.dataset?.priceHistorySort;
            if (!key) return;
            const direction = button.dataset.sortDirection === 'desc' ? 'desc' : 'asc';
            const header = button.closest('th');
            priceHistorySortButtonsMeta.set(button, { key, direction });
            if (header && !priceHistorySortHeaders.has(key)) {
                priceHistorySortHeaders.set(key, header);
            }
            button.addEventListener('click', (event) => {
                event.preventDefault();
                setPriceHistorySort(key, direction);
            });
        });

        updatePriceHistorySortButtons();
    };

    initializePriceHistoryTableInteractions();

    const resetPriceHistoryFilters = () => {
        priceHistoryFilters.search = '';
        priceHistoryFilters.campo = 'all';
        priceHistoryFilters.tela = 'all';
        priceHistoryFilters.autor = 'all';
        if (priceHistorySearchInput) priceHistorySearchInput.value = '';
        if (priceHistoryFieldFilter) priceHistoryFieldFilter.value = 'all';
        if (priceHistoryScreenFilter) priceHistoryScreenFilter.value = 'all';
        if (priceHistoryAuthorFilter) priceHistoryAuthorFilter.value = 'all';
    };

    const resetPriceHistoryState = (
        productIdentifier = null,
        { preserveUserState = false, forceResetFilters = false } = {},
    ) => {
        const previousProductId = lastPriceHistoryProductId;
        const nextProductId = productIdentifier ? String(productIdentifier) : null;
        const isSameProduct = previousProductId === nextProductId;
        const shouldPreserveUserState = preserveUserState && isSameProduct && !forceResetFilters;

        priceHistoryEntries = [];
        lastPriceHistoryProductId = nextProductId;

        if (!shouldPreserveUserState) {
            resetPriceHistoryFilters();
            priceHistoryColumnFilterInputs.forEach((input, key) => {
                if (input) {
                    input.value = '';
                }
                priceHistoryTableState.columnFilters[key] = '';
            });
            priceHistoryTableState.sort = { ...PRICE_HISTORY_DEFAULT_SORT };
        }

        updatePriceHistorySortButtons();

        if (priceHistoryTableBody) {
            priceHistoryTableBody.innerHTML = '';
        }
        setPriceHistoryLoadingState(false);
        updatePriceHistoryErrorState('', false);
        if (priceHistoryEmptyState) {
            priceHistoryEmptyState.textContent = nextProductId
                ? priceHistoryDefaultEmptyMessage
                : 'Salve o produto para visualizar o histórico de preços.';
            priceHistoryEmptyState.classList.add('hidden');
        }
    };

    const populatePriceHistoryFilterSelect = (selectElement, items, defaultLabel, filterKey) => {
        if (!selectElement || !filterKey) return;
        const previousValue = priceHistoryFilters[filterKey] || 'all';
        selectElement.innerHTML = '';

        const defaultOption = document.createElement('option');
        defaultOption.value = 'all';
        defaultOption.textContent = defaultLabel;
        selectElement.appendChild(defaultOption);

        items.forEach((item) => {
            const option = document.createElement('option');
            option.value = item.value;
            option.textContent = item.label;
            selectElement.appendChild(option);
        });

        const availableValues = items.map((item) => item.value);
        const nextValue = availableValues.includes(previousValue) ? previousValue : 'all';
        selectElement.value = nextValue;
        priceHistoryFilters[filterKey] = nextValue;
    };

    const populatePriceHistoryFiltersFromEntries = () => {
        if (!Array.isArray(priceHistoryEntries) || priceHistoryEntries.length === 0) {
            populatePriceHistoryFilterSelect(priceHistoryFieldFilter, [], 'Todos', 'campo');
            populatePriceHistoryFilterSelect(priceHistoryScreenFilter, [], 'Todas', 'tela');
            populatePriceHistoryFilterSelect(priceHistoryAuthorFilter, [], 'Todos', 'autor');
            return;
        }

        const uniqueFieldsMap = new Map();
        priceHistoryEntries.forEach((entry) => {
            const key = (entry?.campoChave || entry?.campo || '').trim();
            if (!key) return;
            const label = (entry?.campo || key).trim();
            if (!uniqueFieldsMap.has(key)) {
                uniqueFieldsMap.set(key, label);
            }
        });
        const fieldOptions = Array.from(uniqueFieldsMap.entries())
            .map(([value, label]) => ({ value, label }))
            .sort((a, b) => a.label.localeCompare(b.label, 'pt-BR'));
        populatePriceHistoryFilterSelect(priceHistoryFieldFilter, fieldOptions, 'Todos', 'campo');

        const screenOptions = Array.from(
            new Set(
                priceHistoryEntries
                    .map((entry) => (typeof entry?.tela === 'string' ? entry.tela.trim() : ''))
                    .filter(Boolean),
            ),
        )
            .map((value) => ({ value, label: value }))
            .sort((a, b) => a.label.localeCompare(b.label, 'pt-BR'));
        populatePriceHistoryFilterSelect(priceHistoryScreenFilter, screenOptions, 'Todas', 'tela');

        const authorOptions = Array.from(
            new Set(
                priceHistoryEntries
                    .map((entry) => getPriceHistoryAuthor(entry))
                    .filter(Boolean),
            ),
        )
            .map((value) => ({ value, label: value }))
            .sort((a, b) => a.label.localeCompare(b.label, 'pt-BR'));
        populatePriceHistoryFilterSelect(priceHistoryAuthorFilter, authorOptions, 'Todos', 'autor');
    };

    const renderPriceHistoryTable = () => {
        if (!priceHistoryTableBody) return;
        if (priceHistoryLoading) {
            priceHistoryTableBody.innerHTML = '';
            return;
        }

        const searchTerm = normalizeSearchText(priceHistoryFilters.search);
        const filteredEntries = priceHistoryEntries
            .map((entry, index) => ({ entry, index }))
            .filter(({ entry }) => {
                const fieldKey = (entry?.campoChave || entry?.campo || '').trim();
                if (priceHistoryFilters.campo !== 'all' && fieldKey !== priceHistoryFilters.campo) {
                    return false;
                }
                const screenValue = typeof entry?.tela === 'string' ? entry.tela.trim() : '';
            if (priceHistoryFilters.tela !== 'all' && screenValue !== priceHistoryFilters.tela) {
                return false;
            }
            const authorValue = getPriceHistoryAuthor(entry);
            if (priceHistoryFilters.autor !== 'all' && authorValue !== priceHistoryFilters.autor) {
                return false;
            }
            if (searchTerm) {
                const haystack = normalizeSearchText([
                    entry?.cod || '',
                    entry?.descricao || '',
                    entry?.campo || '',
                    screenValue,
                    authorValue,
                ].join(' '));
                if (!window.adminTextMatches(haystack,searchTerm)) {
                    return false;
                }
            }
            return true;
        });

        const derivedRows = filteredEntries.map(({ entry, index }) => buildPriceHistoryRowData(entry, index));
        const columnFilteredRows = applyPriceHistoryColumnFilters(derivedRows);
        const sortedRows = applyPriceHistorySort(columnFilteredRows);

        updatePriceHistorySortButtons();

        if (sortedRows.length === 0) {
            const hasEntries = priceHistoryEntries.length > 0;
            const emptyMessage = hasEntries
                ? 'Nenhum registro encontrado para os filtros selecionados.'
                : priceHistoryDefaultEmptyMessage;
            updatePriceHistoryEmptyState(emptyMessage, true);
            priceHistoryTableBody.innerHTML = '';
            return;
        }

        updatePriceHistoryEmptyState('', false);
        updatePriceHistoryErrorState('', false);

        const rowsHtml = sortedRows.map((row) => {
            const displays = row?.displays || {};
            return `
                <tr>
                    <td class="whitespace-nowrap px-3 py-2 align-top text-gray-700">${escapeHtml(displays.cod || '-')}</td>
                    <td class="px-3 py-2 align-top text-gray-700">${escapeHtml(displays.descricao || '-')}</td>
                    <td class="whitespace-nowrap px-3 py-2 align-top text-gray-700">${escapeHtml(displays.dataAlteracao || '-')}</td>
                    <td class="whitespace-nowrap px-3 py-2 align-top text-gray-700">${escapeHtml(displays.tela || '-')}</td>
                    <td class="whitespace-nowrap px-3 py-2 align-top text-gray-700">${escapeHtml(displays.autor || '-')}</td>
                    <td class="whitespace-nowrap px-3 py-2 align-top text-right font-semibold text-gray-700">${escapeHtml(displays.valorAnterior || '-')}</td>
                    <td class="whitespace-nowrap px-3 py-2 align-top text-right font-semibold text-gray-700">${escapeHtml(displays.valorNovo || '-')}</td>
                    <td class="px-3 py-2 align-top text-gray-700">${escapeHtml(displays.campo || '-')}</td>
                </tr>
            `;
        }).join('');

        priceHistoryTableBody.innerHTML = rowsHtml;
    };

    const fetchPriceHistoryEntries = async () => {
        if (!priceHistoryModal) return;
        if (!isEditMode || !productId) {
            setPriceHistoryLoadingState(false);
            priceHistoryEntries = [];
            if (priceHistoryTableBody) {
                priceHistoryTableBody.innerHTML = '';
            }
            updatePriceHistoryErrorState('', false);
            updatePriceHistoryEmptyState('Salve o produto para visualizar o histórico de preços.', true);
            return;
        }

        updatePriceHistoryErrorState('', false);
        updatePriceHistoryEmptyState('', false);
        setPriceHistoryLoadingState(true);
        if (priceHistoryTableBody) {
            priceHistoryTableBody.innerHTML = '';
        }

        const token = getAuthToken();
        if (!token) {
            setPriceHistoryLoadingState(false);
            updatePriceHistoryErrorState('Sessão expirada. Faça login novamente para consultar o histórico.', true);
            updatePriceHistoryEmptyState(priceHistoryDefaultEmptyMessage, false);
            return;
        }

        try {
            const response = await fetch(`${API_CONFIG.BASE_URL}/products/${productId}/price-history`, {
                headers: {
                    Authorization: `Bearer ${token}`,
                },
            });

            if (!response.ok) {
                throw new Error('Falha ao carregar o histórico de preços.');
            }

            const payload = await response.json();
            const items = Array.isArray(payload?.items)
                ? payload.items
                : Array.isArray(payload)
                    ? payload
                    : [];

            priceHistoryEntries = items.map((entry) => ({ ...entry }));
            populatePriceHistoryFiltersFromEntries();
            setPriceHistoryLoadingState(false);
            renderPriceHistoryTable();

            if (priceHistoryEntries.length === 0) {
                updatePriceHistoryEmptyState(priceHistoryDefaultEmptyMessage, true);
            }
        } catch (error) {
            console.error('Erro ao carregar histórico de preços do produto.', error);
            priceHistoryEntries = [];
            updatePriceHistoryErrorState(error?.message || 'Não foi possível carregar o histórico de preços. Tente novamente.', true);
            updatePriceHistoryEmptyState(priceHistoryDefaultEmptyMessage, false);
        } finally {
            setPriceHistoryLoadingState(false);
        }
    };

    const openPriceHistoryModal = async () => {
        if (!priceHistoryModal) return;
        priceHistoryModal.classList.remove('hidden');
        priceHistoryModal.dataset.modalOpen = 'true';
        priceHistoryModal.setAttribute('aria-hidden', 'false');

        resetPriceHistoryState(productId, { forceResetFilters: true });

        await fetchPriceHistoryEntries();
    };

    const closePriceHistoryModal = () => {
        if (!priceHistoryModal) return;
        priceHistoryModal.classList.add('hidden');
        priceHistoryModal.dataset.modalOpen = 'false';
        priceHistoryModal.setAttribute('aria-hidden', 'true');
    };

    const pickFirstNonEmptyValue = (...values) => {
        for (const value of values) {
            if (value === null || value === undefined) continue;
            if (typeof value === 'string') {
                const trimmed = value.trim();
                if (trimmed) return trimmed;
            } else if (typeof value === 'number' && Number.isFinite(value)) {
                return String(value);
            }
        }
        return '';
    };

    const isProductSearchModalOpen = () => productSearchModal?.dataset?.modalOpen === 'true';

    const showProductSearchFeedback = (message = PRODUCT_SEARCH_DEFAULT_MESSAGE, tone = 'muted') => {
        if (!productSearchResultsBody) return;
        const toneClasses = {
            error: 'text-red-500',
            info: 'text-gray-600',
            loading: 'text-primary',
            muted: 'text-gray-500',
        };
        const row = document.createElement('tr');
        const cell = document.createElement('td');
        cell.colSpan = PRODUCT_SEARCH_RESULTS_COLUMNS;
        cell.className = `px-4 py-6 text-center text-[11px] ${toneClasses[tone] || toneClasses.muted}`;
        cell.textContent = message || '';
        row.appendChild(cell);
        productSearchResultsBody.innerHTML = '';
        productSearchResultsBody.appendChild(row);
    };

    const resetProductSearchResults = () => {
        productSearchTableState.results = [];
        productSearchOriginalOrder = new WeakMap();
        showProductSearchFeedback(PRODUCT_SEARCH_DEFAULT_MESSAGE, 'muted');
    };

    const parseProductSearchNumber = (rawValue) => {
        if (rawValue === null || rawValue === undefined || rawValue === '') {
            return null;
        }
        if (typeof rawValue === 'number') {
            return Number.isFinite(rawValue) ? rawValue : null;
        }
        if (typeof rawValue === 'string') {
            const normalized = rawValue.replace(/\./g, '').replace(',', '.');
            const parsed = Number(normalized);
            return Number.isFinite(parsed) ? parsed : null;
        }
        return null;
    };

    const formatProductSearchCurrency = (value) => {
        const parsed = parseProductSearchNumber(value);
        return parsed === null ? '—' : productSearchCurrencyFormatter.format(parsed);
    };

    const getProductSearchId = (product = {}) => {
        if (!product || typeof product !== 'object') {
            return '';
        }
        for (const key of PRODUCT_SEARCH_ID_KEYS) {
            if (!key) continue;
            const value = product?.[key];
            if (value === null || value === undefined) continue;
            if (typeof value === 'string') {
                const trimmed = value.trim();
                if (trimmed) return trimmed;
            } else if (typeof value === 'number' && Number.isFinite(value)) {
                return String(value);
            }
        }
        return '';
    };

    const getProductSearchCode = (product = {}) => pickFirstNonEmptyValue(
        product?.cod,
        product?.codigoInterno,
        product?.codigo,
        product?.sku,
        product?.codigoProduto,
        product?.codigoReferencia,
    );

    const getProductSearchBarcode = (product = {}) => pickFirstNonEmptyValue(
        product?.codbarras,
        product?.codigoBarras,
        product?.barcode,
        product?.ean,
        product?.gtin,
        product?.codigoDeBarras,
    );

    const getProductSearchDescription = (product = {}) => pickFirstNonEmptyValue(
        product?.nome,
        product?.descricao,
        product?.description,
    ) || 'Produto sem nome';

    const getProductSearchNumericFromKeys = (product = {}, keys = []) => {
        if (!product || typeof product !== 'object' || !Array.isArray(keys)) {
            return null;
        }
        for (const key of keys) {
            if (!key) continue;
            const value = product?.[key];
            const parsed = parseProductSearchNumber(value);
            if (parsed !== null) {
                return parsed;
            }
        }
        return null;
    };

    const getProductSearchCostNumber = (product = {}) => getProductSearchNumericFromKeys(product, PRODUCT_SEARCH_COST_KEYS);

    const getProductSearchSaleNumber = (product = {}) => getProductSearchNumericFromKeys(product, PRODUCT_SEARCH_SALE_KEYS);

    const getProductSearchFilterCandidates = (product = {}, key) => {
        switch (key) {
            case 'cod':
                return [getProductSearchCode(product) || ''];
            case 'descricao':
                return [getProductSearchDescription(product) || ''];
            case 'codbarras':
                return [getProductSearchBarcode(product) || ''];
            case 'custo': {
                const candidates = [];
                const costNumber = getProductSearchCostNumber(product);
                if (Number.isFinite(costNumber)) {
                    candidates.push(String(costNumber));
                    candidates.push(productSearchCurrencyFormatter.format(costNumber));
                }
                PRODUCT_SEARCH_COST_KEYS.forEach((propKey) => {
                    const value = product?.[propKey];
                    if (value !== null && value !== undefined && value !== '') {
                        candidates.push(String(value));
                    }
                });
                return candidates.length ? candidates : [''];
            }
            case 'venda': {
                const candidates = [];
                const saleNumber = getProductSearchSaleNumber(product);
                if (Number.isFinite(saleNumber)) {
                    candidates.push(String(saleNumber));
                    candidates.push(productSearchCurrencyFormatter.format(saleNumber));
                }
                PRODUCT_SEARCH_SALE_KEYS.forEach((propKey) => {
                    const value = product?.[propKey];
                    if (value !== null && value !== undefined && value !== '') {
                        candidates.push(String(value));
                    }
                });
                return candidates.length ? candidates : [''];
            }
            default:
                return [''];
        }
    };

    const hasActiveProductSearchFilters = () => Object.values(productSearchTableState.filters || {})
        .some((value) => typeof value === 'string' && value.trim() !== '');

    const escapeProductSearchRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    const buildProductSearchFilterRegex = (rawValue) => {
        const normalizedFilter = normalizeSearchText(rawValue || '');
        if (!normalizedFilter) {
            return null;
        }
        const pattern = normalizedFilter
            .split('+').map(branch => branch.trim()).filter(branch => branch.replace(/[\s*]/g, ''))
            .map(branch => branch.split('*')
            .map((segment) => escapeProductSearchRegex(segment))
            .join('.*')).join('|');
        if (!pattern) {
            return null;
        }
        try {
            return new RegExp(pattern, 'i');
        } catch (error) {
            console.warn('Filtro inválido ignorado na busca de produtos.', error);
            return null;
        }
    };

    const matchesProductSearchFilter = (product, key, filterValue) => {
        if (!key) return true;
        const regex = buildProductSearchFilterRegex(filterValue);
        if (!regex) return true;
        const candidates = getProductSearchFilterCandidates(product, key);
        return candidates.some((candidate) => regex.test(normalizeSearchText(candidate)));
    };

    const filterProductsBySearchTerm = (products, rawTerm) => {
        const list = Array.isArray(products) ? products : [];
        const normalizedTerm = normalizeSearchText(rawTerm || '');
        if (!normalizedTerm) return list.slice();
        const hasWildcard = /[*+]/.test(normalizedTerm);
        const regex = hasWildcard ? buildProductSearchFilterRegex(rawTerm) : null;
        const terms = hasWildcard
            ? []
            : normalizedTerm.split(/\s+/).map((term) => term.trim()).filter(Boolean);
        if (hasWildcard && !regex) return list.slice();
        if (!hasWildcard && !terms.length) return list.slice();
        return list.filter((product) => {
            const candidates = [
                ...getProductSearchFilterCandidates(product, 'cod'),
                ...getProductSearchFilterCandidates(product, 'descricao'),
                ...getProductSearchFilterCandidates(product, 'codbarras'),
            ];
            if (hasWildcard) {
                return candidates.some((candidate) => regex.test(normalizeSearchText(candidate)));
            }
            const combined = normalizeSearchText(candidates.join(' '));
            return terms.every((term) => combined.includes(term));
        });
    };

    const applyProductSearchFilters = (products) => {
        const list = Array.isArray(products) ? products : [];
        const filters = productSearchTableState.filters || {};
        const activeFilters = Object.entries(filters)
            .filter(([, value]) => typeof value === 'string' && value.trim() !== '');
        if (!activeFilters.length) {
            return list.slice();
        }
        return list.filter((product) => activeFilters
            .every(([key, value]) => matchesProductSearchFilter(product, key, value)));
    };

    const getProductSearchOriginalPosition = (product) => {
        if (!product || typeof product !== 'object') {
            return 0;
        }
        return productSearchOriginalOrder.get(product) ?? 0;
    };

    const getProductSearchSortValue = (product = {}, key) => {
        switch (key) {
            case 'cod':
                return getProductSearchCode(product) || '';
            case 'descricao':
                return getProductSearchDescription(product) || '';
            case 'codbarras':
                return getProductSearchBarcode(product) || '';
            case 'custo':
                return getProductSearchCostNumber(product);
            case 'venda':
                return getProductSearchSaleNumber(product);
            default:
                return '';
        }
    };

    const applyProductSearchSort = (products) => {
        const list = Array.isArray(products) ? products : [];
        const { key, direction } = productSearchTableState.sort || {};
        const sortKey = key || '';
        if (!sortKey) {
            return list.slice();
        }
        const multiplier = direction === 'desc' ? -1 : 1;
        return list.slice().sort((a, b) => {
            const valueA = getProductSearchSortValue(a, sortKey);
            const valueB = getProductSearchSortValue(b, sortKey);
            const missingA = valueA === null || valueA === undefined || valueA === '';
            const missingB = valueB === null || valueB === undefined || valueB === '';
            if (missingA && missingB) {
                return getProductSearchOriginalPosition(a) - getProductSearchOriginalPosition(b);
            }
            if (missingA) return 1;
            if (missingB) return -1;
            if (typeof valueA === 'number' && typeof valueB === 'number') {
                if (valueA === valueB) {
                    return getProductSearchOriginalPosition(a) - getProductSearchOriginalPosition(b);
                }
                return valueA > valueB ? multiplier : -multiplier;
            }
            const textA = normalizeSearchText(valueA);
            const textB = normalizeSearchText(valueB);
            const comparison = textA.localeCompare(textB, 'pt-BR', {
                sensitivity: 'base',
                numeric: true,
            });
            if (comparison === 0) {
                return getProductSearchOriginalPosition(a) - getProductSearchOriginalPosition(b);
            }
            return comparison * multiplier;
        });
    };

    const updateProductSearchSortButtons = () => {
        const { key: activeKey, direction: activeDirectionRaw } = productSearchTableState.sort || {};
        const activeDirection = activeDirectionRaw === 'desc' ? 'desc' : 'asc';
        productSearchSortHeaders.forEach((header, headerKey) => {
            if (!header) return;
            if (activeKey && headerKey === activeKey) {
                header.setAttribute('aria-sort', activeDirection === 'desc' ? 'descending' : 'ascending');
            } else {
                header.removeAttribute('aria-sort');
            }
        });
        productSearchSortButtonsMeta.forEach((meta, button) => {
            if (!button) return;
            const isActive = Boolean(activeKey)
                && meta.key === activeKey
                && meta.direction === activeDirection;
            button.classList.toggle('text-primary', isActive);
            button.classList.toggle('border-primary/60', isActive);
            button.classList.toggle('bg-primary/10', isActive);
            button.setAttribute('aria-pressed', isActive ? 'true' : 'false');
        });
    };

    const renderProductSearchTable = () => {
        if (!productSearchResultsBody) return;
        if (!Array.isArray(productSearchTableState.results) || !productSearchTableState.results.length) {
            showProductSearchFeedback('Nenhum produto encontrado para a pesquisa informada.', 'info');
            updateProductSearchSortButtons();
            return;
        }
        const filtered = applyProductSearchFilters(productSearchTableState.results);
        if (!filtered.length) {
            showProductSearchFeedback('Nenhum produto encontrado com os filtros aplicados.', 'info');
            updateProductSearchSortButtons();
            return;
        }
        const sorted = applyProductSearchSort(filtered);
        updateProductSearchSortButtons();

        const fragment = document.createDocumentFragment();
        sorted.forEach((product) => {
            const row = document.createElement('tr');
            row.className = 'border-b border-gray-100 last:border-0 hover:bg-primary/10 transition-colors';
            const productIdValue = getProductSearchId(product);
            if (productIdValue) {
                row.dataset.productId = productIdValue;
                row.dataset.productSelectable = 'true';
                row.tabIndex = 0;
                row.setAttribute('role', 'button');
                row.classList.add(
                    'cursor-pointer',
                    'focus-visible:outline-none',
                    'focus-visible:ring-2',
                    'focus-visible:ring-primary/40',
                    'focus-visible:ring-offset-1',
                );
            }

            const codeCell = document.createElement('td');
            codeCell.className = 'px-4 py-3 text-xs font-semibold text-gray-700 whitespace-nowrap';
            codeCell.textContent = getProductSearchCode(product) || '—';

            const descriptionCell = document.createElement('td');
            descriptionCell.className = 'px-4 py-3 text-xs text-gray-700';
            descriptionCell.textContent = getProductSearchDescription(product);

            const barcodeCell = document.createElement('td');
            barcodeCell.className = 'px-4 py-3 text-xs text-gray-600 whitespace-nowrap';
            barcodeCell.textContent = getProductSearchBarcode(product) || '—';

            const costCell = document.createElement('td');
            costCell.className = 'px-4 py-3 text-xs text-right text-gray-700 whitespace-nowrap';
            const costNumber = getProductSearchCostNumber(product);
            costCell.textContent = Number.isFinite(costNumber)
                ? productSearchCurrencyFormatter.format(costNumber)
                : '—';

            const saleCell = document.createElement('td');
            saleCell.className = 'px-4 py-3 text-xs text-right font-semibold text-gray-800 whitespace-nowrap';
            const saleNumber = getProductSearchSaleNumber(product);
            saleCell.textContent = Number.isFinite(saleNumber)
                ? productSearchCurrencyFormatter.format(saleNumber)
                : '—';

            row.append(codeCell, descriptionCell, barcodeCell, costCell, saleCell);
            fragment.appendChild(row);
        });

        productSearchResultsBody.innerHTML = '';
        productSearchResultsBody.appendChild(fragment);
    };

    const renderProductSearchResults = (products = []) => {
        if (!productSearchResultsBody) return;
        const list = Array.isArray(products)
            ? products.filter((item) => item && typeof item === 'object')
            : [];
        if (!list.length) {
            productSearchTableState.results = [];
            productSearchOriginalOrder = new WeakMap();
            const hasFilters = hasActiveProductSearchFilters();
            showProductSearchFeedback(
                hasFilters
                    ? 'Nenhum produto encontrado com os filtros aplicados.'
                    : 'Nenhum produto encontrado para a pesquisa informada.',
                'info',
            );
            updateProductSearchSortButtons();
            return;
        }

        productSearchOriginalOrder = new WeakMap();
        list.forEach((product, index) => {
            if (product && typeof product === 'object') {
                productSearchOriginalOrder.set(product, index);
            }
        });
        productSearchTableState.results = list.slice();
        renderProductSearchTable();
    };

    const selectProductFromSearchRow = async (row) => {
        if (!row || !(row instanceof HTMLElement)) return;
        if (row.dataset.loading === 'true') return;
        const isSelectable = row.dataset.productSelectable === 'true';
        if (!isSelectable) return;

        const productIdValue = typeof row.dataset.productId === 'string'
            ? row.dataset.productId.trim()
            : '';
        if (!productIdValue) {
            if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
                window.showToast('Não foi possível identificar o produto selecionado.', 'warning', 3500);
            }
            return;
        }

        row.dataset.loading = 'true';
        row.setAttribute('aria-busy', 'true');
        row.classList.add('pointer-events-none', 'opacity-60');

        try {
            await loadProductForEditing(productIdValue);
            lastSkuInputValue = skuInput?.value || '';
            closeProductSearchModal();
            if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
                window.showToast('Produto carregado para edição.', 'success', 3200);
            }
        } catch (error) {
            console.error('Erro ao carregar produto selecionado na busca:', error);
            showModal({
                title: 'Erro',
                message: error?.message || 'Não foi possível carregar o produto selecionado.',
                confirmText: 'Entendi',
            });
            window.setTimeout(() => {
                if (row && row.isConnected) {
                    row.focus();
                }
            }, 120);
        } finally {
            row.dataset.loading = 'false';
            row.removeAttribute('aria-busy');
            row.classList.remove('pointer-events-none', 'opacity-60');
        }
    };

    const setProductSearchFilter = (key, value) => {
        if (!key) return;
        const nextValue = typeof value === 'string' ? value : '';
        const currentValue = productSearchTableState.filters[key] || '';
        if (currentValue === nextValue) {
            return;
        }
        productSearchTableState.filters[key] = nextValue;
        renderProductSearchTable();
    };

    const setProductSearchSort = (key, direction) => {
        if (!key) return;
        const nextDirection = direction === 'desc' ? 'desc' : 'asc';
        const { key: currentKey, direction: currentDirection } = productSearchTableState.sort || {};
        if (currentKey === key && currentDirection === nextDirection) {
            productSearchTableState.sort = { key: '', direction: 'asc' };
        } else {
            productSearchTableState.sort = { key, direction: nextDirection };
        }
        updateProductSearchSortButtons();
        renderProductSearchTable();
    };

    const setupProductSearchTableControls = () => {
        if (productSearchTableControlsInitialized) return;
        productSearchTableControlsInitialized = true;

        document.querySelectorAll('[data-product-search-filter]').forEach((input) => {
            const key = input.dataset.productSearchFilter;
            if (!key) return;
            productSearchFilterInputs.set(key, input);
            const currentValue = productSearchTableState.filters[key] || '';
            if (input.value !== currentValue) {
                input.value = currentValue;
            }
            input.addEventListener('input', (event) => {
                setProductSearchFilter(key, event.target.value || '');
            });
        });

        document.querySelectorAll('[data-product-search-sort]').forEach((button) => {
            const key = button.dataset.productSearchSort;
            if (!key) return;
            const direction = button.dataset.sortDirection === 'desc' ? 'desc' : 'asc';
            productSearchSortButtonsMeta.set(button, { key, direction });
            const header = button.closest('[data-product-search-sort-header]');
            if (header && !productSearchSortHeaders.has(key)) {
                productSearchSortHeaders.set(key, header);
            }
            button.addEventListener('click', (event) => {
                event.preventDefault();
                setProductSearchSort(key, direction);
            });
        });

        updateProductSearchSortButtons();
    };

    const fetchProductSearchResults = async (term) => {
        const normalizedTerm = typeof term === 'string' ? term.trim() : '';
        if (!productSearchResultsBody) return;

        if (!normalizedTerm) {
            resetProductSearchResults();
            return;
        }

        if (productSearchAbortController) {
            productSearchAbortController.abort();
        }
        const activeAbortController = new AbortController();
        productSearchAbortController = activeAbortController;
        showProductSearchFeedback('Buscando produtos...', 'loading');

        const token = getAuthToken();
        const headers = {};
        if (token) {
            headers.Authorization = `Bearer ${token}`;
        }

        try {
            const params = new URLSearchParams({
                q: normalizedTerm,
                includeHidden: 'true',
                audience: 'admin',
                limit: '5000',
            });
            const response = await fetch(`${API_CONFIG.BASE_URL}/products/search?${params.toString()}`, {
                headers,
                signal: activeAbortController.signal,
            });

            if (!response.ok) {
                const errorMessage = response.status === 401
                    ? 'Sessão expirada. Faça login novamente para buscar produtos.'
                    : 'Não foi possível buscar os produtos informados.';
                throw new Error(errorMessage);
            }

            const payload = await response.json();
            const products = Array.isArray(payload?.products)
                ? payload.products
                : Array.isArray(payload)
                    ? payload
                    : [];

            if (activeAbortController.signal.aborted) {
                return;
            }

            renderProductSearchResults(products);
        } catch (error) {
            if (error.name === 'AbortError') {
                return;
            }
            console.error('Erro ao buscar produtos para o modal de pesquisa:', error);
            showProductSearchFeedback(error?.message || 'Não foi possível buscar os produtos informados.', 'error');
        } finally {
            if (productSearchAbortController === activeAbortController) {
                productSearchAbortController = null;
            }
        }
    };
    const openProductSearchModal = ({ initialTerm = '' } = {}) => {
        if (!productSearchModal) return;

        if (productSearchAbortController) {
            productSearchAbortController.abort();
            productSearchAbortController = null;
        }

        const normalizedInitial = typeof initialTerm === 'string' ? initialTerm.trim() : '';
        productSearchModal.classList.remove('hidden');
        productSearchModal.dataset.modalOpen = 'true';
        productSearchModal.setAttribute('aria-hidden', 'false');

        if (productSearchInput) {
            productSearchInput.value = normalizedInitial;
        }

        resetProductSearchResults();

        window.setTimeout(() => {
            if (productSearchInput) {
                productSearchInput.focus();
                const cursorPosition = productSearchInput.value.length;
                productSearchInput.setSelectionRange(cursorPosition, cursorPosition);
            }
        }, 50);
    };

    const closeProductSearchModal = () => {
        if (!productSearchModal) return;

        if (productSearchAbortController) {
            productSearchAbortController.abort();
            productSearchAbortController = null;
        }

        productSearchModal.classList.add('hidden');
        productSearchModal.dataset.modalOpen = 'false';
        productSearchModal.setAttribute('aria-hidden', 'true');

        if (productSearchInput) {
            productSearchInput.value = '';
        }
        resetProductSearchResults();

        window.setTimeout(() => {
            if (skuInput) {
                skuInput.focus();
                const cursorPosition = skuInput.value.length;
                skuInput.setSelectionRange(cursorPosition, cursorPosition);
            }
        }, 50);
    };

    const handleSkuKeydownForProductSearch = (event) => {
        if (!skuInput || !productSearchModal) return;
        if (isProductSearchModalOpen()) return;
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key.length !== 1) return;
        if (!letterInputPattern.test(event.key)) return;

        lastSkuInputValue = skuInput.value || '';
        event.preventDefault();
        const initialTerm = event.key || '';
        window.setTimeout(() => {
            openProductSearchModal({ initialTerm });
        }, 0);
    };

    const handleSkuInputForProductSearch = () => {
        if (!skuInput || !productSearchModal) return;
        const currentValue = skuInput.value || '';
        if (isProductSearchModalOpen()) {
            lastSkuInputValue = currentValue;
            return;
        }

        if (!currentValue) {
            lastSkuInputValue = '';
            return;
        }

        if (letterInputPattern.test(currentValue)) {
            const letters = (currentValue.match(letterGlobalPattern) || []).join('');
            const sanitizedValue = currentValue.replace(letterGlobalPattern, '');
            skuInput.value = sanitizedValue;
            lastSkuInputValue = skuInput.value || '';
            window.setTimeout(() => {
                openProductSearchModal({ initialTerm: letters });
            }, 0);
            return;
        }

        lastSkuInputValue = currentValue;
    };

    const formatDocument = (value) => {
        const digits = digitsOnly(value);
        if (digits.length === 14) {
            return digits.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5');
        }
        if (digits.length === 11) {
            return digits.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4');
        }
        return digits;
    };

    const formatPhone = (value) => {
        const digits = digitsOnly(value);
        if (digits.length === 11) {
            return digits.replace(/(\d{2})(\d{1})(\d{4})(\d{4})/, '($1) $2$3-$4');
        }
        if (digits.length === 10) {
            return digits.replace(/(\d{2})(\d{4})(\d{4})/, '($1) $2-$3');
        }
        if (digits.length === 9) {
            return digits.replace(/(\d{5})(\d{4})/, '$1-$2');
        }
        if (digits.length === 8) {
            return digits.replace(/(\d{4})(\d{4})/, '$1-$2');
        }
        return digits;
    };

    const hideImageOrderStatus = () => {
        if (!imageOrderStatus) return;
        imageOrderStatus.classList.add('hidden');
        imageOrderStatus.textContent = '';
    };

    const showImageOrderStatus = ({ message = '', tone = 'info', persistent = false } = {}) => {
        if (!imageOrderStatus) return;
        if (imageOrderStatusTimeoutId) {
            clearTimeout(imageOrderStatusTimeoutId);
            imageOrderStatusTimeoutId = null;
        }

        const toneClasses = {
            info: 'text-gray-500',
            saving: 'text-primary',
            success: 'text-emerald-600',
            error: 'text-red-600',
        };

        imageOrderStatus.classList.remove('hidden', 'text-gray-500', 'text-primary', 'text-emerald-600', 'text-red-600');
        imageOrderStatus.classList.add(toneClasses[tone] || toneClasses.info);
        imageOrderStatus.textContent = message;

        if (!persistent) {
            imageOrderStatusTimeoutId = window.setTimeout(() => {
                imageOrderStatus?.classList.add('hidden');
            }, 3500);
        }
    };

    const getAbsoluteImageUrl = (imagePath = '') => {
        if (typeof imagePath !== 'string') return '';
        if (/^https?:\/\//i.test(imagePath)) return imagePath;
        return `${API_CONFIG.SERVER_URL}${imagePath}`;
    };

    const renderExistingImages = () => {
        if (!existingImagesGrid) return;

        if (!Array.isArray(currentImages) || currentImages.length === 0) {
            existingImagesGrid.innerHTML = '<p class="text-sm text-gray-500">Nenhuma imagem cadastrada até o momento.</p>';
            hideImageOrderStatus();
            return;
        }

        const allowDrag = currentImages.length > 1;

        existingImagesGrid.innerHTML = currentImages
            .map((imgUrl, index) => {
                const safeUrl = escapeHtml(imgUrl);
                const absoluteUrl = escapeHtml(getAbsoluteImageUrl(imgUrl));
                const positionLabel = `#${index + 1}`;
                return `
                    <div class="group relative rounded-md border border-gray-200 bg-white shadow-sm transition hover:shadow-md focus-within:ring-2 focus-within:ring-primary/70" draggable="${allowDrag ? 'true' : 'false'}" data-index="${index}" data-image-url="${safeUrl}">
                        <span class="pointer-events-none absolute left-1 top-1 z-10 rounded-full bg-black/60 px-2 py-0.5 text-xs font-semibold text-white">${positionLabel}</span>
                        <img src="${absoluteUrl}" alt="Imagem do produto" class="h-24 w-full rounded-md object-cover" draggable="false">
                        <div class="absolute inset-0 flex flex-col justify-between gap-2 bg-black/50 px-2 py-2 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                            <div class="flex items-center justify-between gap-2">
                                <button type="button" class="reorder-image-btn move-left inline-flex h-7 w-1/2 items-center justify-center rounded bg-white/90 px-2 text-xs font-semibold text-gray-700 shadow-sm transition hover:bg-white" data-direction="left" data-image-url="${safeUrl}">
                                    <
                                </button>
                                <button type="button" class="reorder-image-btn move-right inline-flex h-7 w-1/2 items-center justify-center rounded bg-white/90 px-2 text-xs font-semibold text-gray-700 shadow-sm transition hover:bg-white" data-direction="right" data-image-url="${safeUrl}">
                                    >
                                </button>
                            </div>
                            <div class="flex justify-end">
                                <button type="button" class="delete-image-btn rounded bg-red-600 px-2 py-1 text-xs font-semibold text-white shadow-sm transition hover:bg-red-700" data-image-url="${safeUrl}">Apagar</button>
                            </div>
                        </div>
                    </div>
                `;
            })
            .join('');
    };

    const syncCurrentImagesFromProductPayload = (productPayload) => {
        if (!productPayload || typeof productPayload !== 'object') return;
        const imagens = Array.isArray(productPayload.imagens)
            ? productPayload.imagens
                .map((url) => (typeof url === 'string' ? url.trim() : ''))
                .filter(Boolean)
            : null;
        if (!Array.isArray(imagens)) return;
        currentImages = imagens;
        renderExistingImages();
    };

    const uploadProductImages = async (targetProductId, files, token) => {
        const normalizedProductId = targetProductId ? String(targetProductId) : '';
        if (!normalizedProductId) {
            throw new Error('Não foi possível identificar o produto para enviar as imagens.');
        }
        if (!Array.isArray(files) || !files.length) {
            throw new Error('Nenhuma imagem foi selecionada.');
        }
        if (!token) {
            throw new Error('Sessão expirada. Faça login novamente.');
        }

        const imageFormData = new FormData();
        files.forEach((file) => imageFormData.append('imagens', file));

        const uploadResponse = await fetch(`${API_CONFIG.BASE_URL}/products/${normalizedProductId}/upload`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${token}`
            },
            body: imageFormData,
        });

        let uploadPayload = null;
        try {
            uploadPayload = await uploadResponse.json();
        } catch (_) {
            uploadPayload = null;
        }

        if (!uploadResponse.ok) {
            throw new Error(uploadPayload?.message || 'Falha ao enviar as imagens.');
        }

        return uploadPayload && typeof uploadPayload === 'object' ? uploadPayload : null;
    };

    const applyEditModeAfterSaveWithoutReset = (resolvedProductId, productPayload = null) => {
        const normalizedId = resolvedProductId ? String(resolvedProductId) : '';
        if (normalizedId) {
            productId = normalizedId;
            isEditMode = true;
            updatePersistedProductEditState({ productId: normalizedId });
            try {
                const currentUrl = new URL(window.location.href);
                currentUrl.searchParams.set('id', normalizedId);
                window.history.replaceState({}, '', currentUrl.toString());
            } catch (urlError) {
                console.warn('Não foi possível atualizar a URL após salvar o produto.', urlError);
            }
        }

        duplicateCheckInProgress = false;
        makeFieldEditable(skuInput);
        makeFieldEditable(nameInput);
        makeFieldEditable(barcodeInput);
        showDeleteButton();
        setSubmitButtonIdleText();
        syncCurrentImagesFromProductPayload(productPayload);

        if (imageUploadInput) {
            imageUploadInput.value = '';
        }
    };

    const toggleImageDragHighlight = (card, active) => {
        if (!card) return;
        card.classList.toggle('ring-2', active);
        card.classList.toggle('ring-primary/70', active);
        card.classList.toggle('ring-offset-2', active);
    };

    const clearImageDragIndicators = () => {
        if (!existingImagesGrid) return;
        existingImagesGrid.querySelectorAll('[data-index]').forEach((card) => {
            card.classList.remove('ring-2', 'ring-primary/70', 'ring-offset-2', 'opacity-60');
        });
    };

    const getCardIndexFromElement = (element) => {
        if (!element || typeof element.closest !== 'function') return null;
        const card = element.closest('[data-index]');
        if (!card) return null;
        const parsedIndex = Number(card.dataset.index);
        return Number.isFinite(parsedIndex) ? parsedIndex : null;
    };

    const persistImageOrder = async () => {
        if (!isEditMode || !productId) return;

        showImageOrderStatus({ message: 'Salvando nova ordem...', tone: 'saving', persistent: true });

        let token = null;
        try {
            token = JSON.parse(localStorage.getItem('loggedInUser') || 'null')?.token || null;
        } catch (storageError) {
            console.error('Erro ao recuperar o token para reordenar imagens:', storageError);
        }

        if (!token) {
            const error = new Error('Sessão expirada. Faça login novamente.');
            showImageOrderStatus({ message: error.message, tone: 'error' });
            throw error;
        }

        const response = await fetch(`${API_CONFIG.BASE_URL}/products/${productId}/images/order`, {
            method: 'PATCH',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${token}`
            },
            body: JSON.stringify({ imagens: currentImages })
        });

        let payload = null;
        try {
            payload = await response.json();
        } catch (parseError) {
            payload = null;
        }

        if (!response.ok) {
            const errorMessage = payload?.message || 'Não foi possível atualizar a ordem das imagens.';
            showImageOrderStatus({ message: errorMessage, tone: 'error' });
            const error = new Error(errorMessage);
            error.payload = payload;
            throw error;
        }

        if (Array.isArray(payload?.imagens)) {
            const sanitized = payload.imagens
                .map((url) => (typeof url === 'string' ? url.trim() : ''))
                .filter(Boolean);
            const differs = sanitized.length === currentImages.length
                ? sanitized.some((url, index) => url !== currentImages[index])
                : true;
            if (differs) {
                currentImages = sanitized;
                renderExistingImages();
            }
        }

        showImageOrderStatus({ message: 'Ordem salva com sucesso.', tone: 'success' });
    };

    const moveImageToPosition = async (fromIndex, toIndex) => {
        if (!Array.isArray(currentImages) || currentImages.length <= 1) return;
        if (!Number.isInteger(fromIndex) || !Number.isInteger(toIndex)) return;

        const clampedFrom = Math.max(0, Math.min(currentImages.length - 1, fromIndex));
        const clampedTo = Math.max(0, Math.min(currentImages.length - 1, toIndex));
        if (clampedFrom === clampedTo) return;

        const previousOrder = currentImages.slice();
        const [movedImage] = currentImages.splice(clampedFrom, 1);
        currentImages.splice(clampedTo, 0, movedImage);
        renderExistingImages();

        if (!isEditMode || !productId) {
            showImageOrderStatus({ message: 'A ordem será mantida após salvar o produto.', tone: 'info' });
            return;
        }

        try {
            await persistImageOrder();
        } catch (error) {
            currentImages = previousOrder;
            renderExistingImages();
            showModal({
                title: 'Erro',
                message: `Não foi possível atualizar a ordem das imagens: ${error.message}`,
                confirmText: 'OK'
            });
            console.error('Falha ao persistir a nova ordem das imagens:', error);
        }
    };

    const reorderImageByDirection = async (currentIndex, direction) => {
        if (!Number.isInteger(currentIndex)) return;
        const delta = direction === 'left' ? -1 : 1;
        const targetIndex = currentIndex + delta;
        if (targetIndex < 0 || targetIndex >= currentImages.length) return;
        await moveImageToPosition(currentIndex, targetIndex);
    };

    let dragSourceIndex = null;

    const handleImageDragStart = (event) => {
        if (!existingImagesGrid || currentImages.length <= 1) return;
        const card = event.target.closest('[data-index]');
        if (!card || card.getAttribute('draggable') === 'false') return;
        dragSourceIndex = getCardIndexFromElement(card);
        if (!Number.isInteger(dragSourceIndex)) return;
        if (event.dataTransfer) {
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('text/plain', String(dragSourceIndex));
        }
        card.classList.add('opacity-60');
    };

    const handleImageDragOver = (event) => {
        if (!Number.isInteger(dragSourceIndex)) return;
        event.preventDefault();
        const card = event.target.closest('[data-index]');
        if (card) {
            toggleImageDragHighlight(card, true);
        }
    };

    const handleImageDragLeave = (event) => {
        const card = event.target.closest('[data-index]');
        if (card) {
            toggleImageDragHighlight(card, false);
        }
    };

    const handleImageDrop = async (event) => {
        event.preventDefault();
        const card = event.target.closest('[data-index]');
        const targetIndex = getCardIndexFromElement(card);
        let sourceIndex = dragSourceIndex;
        if (!Number.isInteger(sourceIndex) && event.dataTransfer) {
            const parsed = Number(event.dataTransfer.getData('text/plain'));
            sourceIndex = Number.isFinite(parsed) ? parsed : null;
        }

        toggleImageDragHighlight(card, false);

        if (!Number.isInteger(sourceIndex)) {
            dragSourceIndex = null;
            clearImageDragIndicators();
            return;
        }

        const finalTarget = Number.isInteger(targetIndex) ? targetIndex : currentImages.length - 1;

        if (sourceIndex !== finalTarget) {
            await moveImageToPosition(sourceIndex, finalTarget);
        }

        dragSourceIndex = null;
        clearImageDragIndicators();
    };

    const handleImageDragEnd = () => {
        clearImageDragIndicators();
        dragSourceIndex = null;
    };


    const getSupplierDisplayName = (supplier) => {
        if (!supplier || typeof supplier !== 'object') return '';
        const fantasy = typeof supplier.fantasyName === 'string' ? supplier.fantasyName.trim() : '';
        const legal = typeof supplier.legalName === 'string' ? supplier.legalName.trim() : '';
        const generic = typeof supplier.name === 'string' ? supplier.name.trim() : '';
        return fantasy || legal || generic;
    };

    const getSupplierInitials = (supplier) => {
        const displayName = getSupplierDisplayName(supplier);
        if (!displayName) return 'F';
        const parts = displayName.trim().split(/\s+/).slice(0, 2);
        const initials = parts
            .map((part) => part.charAt(0).toUpperCase())
            .join('');
        return initials || displayName.charAt(0).toUpperCase();
    };

    const loadSupplierDirectory = async () => {
        try {
            let token = null;
            try {
                token = JSON.parse(localStorage.getItem('loggedInUser') || 'null')?.token || null;
            } catch (storageError) {
                console.error('Erro ao recuperar token do usuário logado:', storageError);
            }

            const headers = token ? { Authorization: `Bearer ${token}` } : {};
            const response = await fetch(`${API_CONFIG.BASE_URL}/suppliers`, { headers });
            if (!response.ok) {
                const error = new Error(
                    response.status === 401
                        ? 'Sua sessão expirou. Faça login novamente para carregar os fornecedores.'
                        : `Erro ao carregar fornecedores (${response.status})`,
                );
                error.status = response.status;
                throw error;
            }
            const payload = await response.json();
            const suppliers = Array.isArray(payload?.suppliers) ? payload.suppliers : [];
            supplierDirectoryState.items = suppliers;
            supplierDirectoryState.error = null;
            return suppliers;
        } catch (error) {
            supplierDirectoryState.items = [];
            supplierDirectoryState.error = error;
            throw error;
        }
    };

    const ensureSuppliersLoaded = async () => {
        if (supplierDirectoryState.items.length) return supplierDirectoryState.items;
        if (!supplierDirectoryState.loadingPromise) {
            supplierDirectoryState.loadingPromise = loadSupplierDirectory().finally(() => {
                supplierDirectoryState.loadingPromise = null;
            });
        }
        return supplierDirectoryState.loadingPromise;
    };

    const setSupplierInputExpanded = (expanded) => {
        if (!supplierNameInput) return;
        supplierNameInput.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    };

    const hideSupplierSuggestions = () => {
        if (!supplierSuggestionsContainer) return;
        supplierSuggestionsContainer.classList.add('hidden');
        supplierSuggestionsContainer.innerHTML = '';
        supplierDirectoryState.matches = [];
        setSupplierInputExpanded(false);
        supplierNameInput?.removeAttribute('aria-busy');
    };

    const showSupplierSuggestionsMessage = (message, { tone = 'info', actionLabel = null, onAction = null } = {}) => {
        if (!supplierSuggestionsContainer) return;
        supplierDirectoryState.matches = [];
        const iconClass = tone === 'error'
            ? 'fa-triangle-exclamation text-red-500'
            : tone === 'loading'
                ? 'fa-circle-notch fa-spin text-primary'
                : 'fa-circle-info text-primary';
        const textClass = tone === 'error' ? 'text-red-600' : 'text-gray-600';
        const actionHtml = actionLabel
            ? `<button type="button" class="mt-3 inline-flex items-center gap-2 rounded-full border border-gray-200 bg-white px-3 py-1 text-xs font-semibold text-gray-600 hover:border-primary hover:text-primary focus:outline-none focus:ring-2 focus:ring-primary/20" data-supplier-suggestions-action="primary">${escapeHtml(actionLabel)}</button>`
            : '';
        supplierSuggestionsContainer.innerHTML = `
            <div class="px-4 py-4 text-sm">
                <div class="flex items-start gap-3">
                    <i class="fas ${iconClass} mt-1"></i>
                    <div class="flex-1">
                        <p class="${textClass}">${message}</p>
                        ${actionHtml ? `<div class="flex flex-wrap gap-2">${actionHtml}</div>` : ''}
                    </div>
                </div>
            </div>
        `;
        supplierSuggestionsContainer.classList.remove('hidden');
        setSupplierInputExpanded(true);
        if (tone === 'loading') {
            supplierNameInput?.setAttribute('aria-busy', 'true');
        } else {
            supplierNameInput?.removeAttribute('aria-busy');
        }
        if (actionHtml && typeof onAction === 'function') {
            const actionButton = supplierSuggestionsContainer.querySelector('[data-supplier-suggestions-action="primary"]');
            actionButton?.addEventListener('click', (event) => {
                event.preventDefault();
                onAction();
            });
        }
    };

    const filterSupplierDirectory = (term, { allowEmpty = false } = {}) => {
        const trimmed = typeof term === 'string' ? term.trim() : '';
        if (!trimmed) {
            return allowEmpty ? supplierDirectoryState.items.slice(0, 6) : [];
        }
        const normalizedTerm = normalizeSearchText(trimmed);
        const digitsTerm = digitsOnly(trimmed);
        const hasText = normalizedTerm.length > 0;
        const hasDigits = digitsTerm.length > 0;
        if (!hasText && !hasDigits) return [];
        const matches = supplierDirectoryState.items.filter((supplier) => {
            let matched = false;
            if (hasText) {
                const candidates = [
                    supplier?.legalName,
                    supplier?.fantasyName,
                    supplier?.name,
                    supplier?.contact?.responsible,
                    supplier?.address?.cidade,
                    supplier?.address?.bairro,
                ];
                matched = candidates.some((field) => normalizeSearchText(field).includes(normalizedTerm));
            }
            if (!matched && hasDigits) {
                const digitCandidates = [
                    supplier?.cnpj,
                    supplier?.contact?.phone,
                    supplier?.contact?.mobile,
                    supplier?.contact?.secondaryPhone,
                    supplier?.codeNumber,
                    supplier?.code,
                ];
                matched = digitCandidates.some((field) => digitsOnly(field).includes(digitsTerm));
            }
            return matched;
        });
        return matches.slice(0, 8);
    };

    const handleSupplierButtonKeydown = (event) => {
        const target = event.currentTarget;
        if (!(target instanceof HTMLElement)) return;
        if (event.key === 'ArrowDown') {
            event.preventDefault();
            const next = target.nextElementSibling;
            if (next instanceof HTMLElement) {
                next.focus();
            } else {
                supplierNameInput?.focus();
            }
        } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            const previous = target.previousElementSibling;
            if (previous instanceof HTMLElement) {
                previous.focus();
            } else {
                supplierNameInput?.focus();
            }
        } else if (event.key === 'Escape') {
            event.preventDefault();
            hideSupplierSuggestions();
            supplierNameInput?.focus();
        }
    };

    const selectSupplierSuggestion = (index) => {
        const supplier = supplierDirectoryState.matches[index];
        if (!supplier || !supplierNameInput) return;
        const displayName = getSupplierDisplayName(supplier) || supplier.fornecedor || supplier.nome || '';
        supplierNameInput.value = displayName;
        if (supplier?._id) {
            supplierNameInput.dataset.selectedSupplierId = supplier._id;
        } else {
            delete supplierNameInput.dataset.selectedSupplierId;
        }
        if (supplier?.cnpj) {
            supplierNameInput.dataset.selectedSupplierDocument = digitsOnly(supplier.cnpj);
        } else {
            delete supplierNameInput.dataset.selectedSupplierDocument;
        }
        supplierNameInput.removeAttribute('aria-busy');
        hideSupplierSuggestions();
        supplierNameInput.focus();
    };

    const renderSupplierSuggestionCards = (results, term) => {
        if (!supplierSuggestionsContainer) return;
        supplierDirectoryState.matches = results;
        if (!results.length) {
            const message = term
                ? `Nenhum fornecedor encontrado para "${escapeHtml(term)}".`
                : 'Cadastre fornecedores para vinculá-los aos produtos.';
            showSupplierSuggestionsMessage(message, { tone: 'info' });
            return;
        }
        const cards = results
            .map((supplier, index) => {
                const displayName = getSupplierDisplayName(supplier) || 'Fornecedor sem nome';
                const documentLabel = supplier?.cnpj ? formatDocument(supplier.cnpj) : '';
                const supplierCode = supplier?.code
                    || (typeof supplier?.codeNumber === 'number' ? String(supplier.codeNumber).padStart(4, '0') : '');
                const locationParts = [supplier?.address?.cidade, supplier?.address?.uf]
                    .map((part) => (typeof part === 'string' ? part.trim() : ''))
                    .filter(Boolean);
                const locationLabel = locationParts.join(' - ');
                const contactBits = [];
                if (supplier?.contact?.responsible) {
                    contactBits.push(`<span class="inline-flex items-center gap-1"><i class="fas fa-user text-[10px]"></i>${escapeHtml(supplier.contact.responsible)}</span>`);
                }
                const phoneLabel = supplier?.contact?.mobile || supplier?.contact?.phone || '';
                if (phoneLabel) {
                    contactBits.push(`<span class="inline-flex items-center gap-1"><i class="fas fa-phone text-[10px]"></i>${escapeHtml(formatPhone(phoneLabel))}</span>`);
                }
                if (supplier?.contact?.email) {
                    contactBits.push(`<span class="inline-flex items-center gap-1"><i class="fas fa-envelope text-[10px]"></i>${escapeHtml(supplier.contact.email)}</span>`);
                }
                const badges = [];
                if (supplier?.flags?.inactive) {
                    badges.push('<span class="rounded-full bg-gray-100 px-2 py-0.5 text-[11px] font-semibold text-gray-500">Inativo</span>');
                }
                if (supplier?.flags?.ong) {
                    badges.push('<span class="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">ONG</span>');
                }
                if (supplier?.flags?.bankSupplier) {
                    badges.push('<span class="rounded-full bg-sky-100 px-2 py-0.5 text-[11px] font-semibold text-sky-700">Fornecedor bancário</span>');
                }
                const badgesLine = badges.length ? `<div class="mt-1 flex flex-wrap items-center gap-2">${badges.join('')}</div>` : '';
                const metadata = [];
                if (documentLabel) {
                    metadata.push(`<span class="inline-flex items-center gap-1"><i class="fas fa-id-card text-[10px]"></i>${escapeHtml(documentLabel)}</span>`);
                }
                if (supplierCode) {
                    metadata.push(`<span class="inline-flex items-center gap-1"><i class="fas fa-hashtag text-[10px]"></i>${escapeHtml(supplierCode)}</span>`);
                }
                const metadataLine = metadata.length
                    ? `<div class="mt-1 flex flex-wrap items-center gap-3 text-xs text-gray-500">${metadata.join('<span class="text-gray-300">|</span>')}</div>`
                    : '';
                const locationLine = locationLabel
                    ? `<div class="mt-1 text-[11px] text-gray-500"><i class="fas fa-location-dot text-[10px] mr-1"></i>${escapeHtml(locationLabel)}</div>`
                    : '';
                const contactLine = contactBits.length
                    ? `<div class="mt-2 flex flex-wrap items-center gap-3 text-[11px] text-gray-500">${contactBits.join('<span class="text-gray-300">|</span>')}</div>`
                    : '';
                const initials = getSupplierInitials(supplier);
                return `
                    <button type="button" class="supplier-suggestion flex w-full items-start gap-3 px-4 py-3 text-left transition hover:bg-primary/5 focus:bg-primary/10 focus:outline-none" data-supplier-index="${index}" role="option" aria-selected="false">
                        <span class="mt-1 flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-sm font-semibold text-primary">${escapeHtml(initials)}</span>
                        <span class="flex-1 min-w-0">
                            <span class="block text-sm font-semibold text-gray-800 truncate">${escapeHtml(displayName)}</span>
                            ${metadataLine}
                            ${badgesLine}
                            ${locationLine}
                            ${contactLine}
                        </span>
                    </button>
                `;
            })
            .join('');
        supplierSuggestionsContainer.innerHTML = cards;
        supplierSuggestionsContainer.classList.remove('hidden');
        setSupplierInputExpanded(true);
        supplierNameInput?.removeAttribute('aria-busy');
        const buttons = supplierSuggestionsContainer.querySelectorAll('[data-supplier-index]');
        buttons.forEach((button) => {
            button.addEventListener('click', () => {
                const index = Number(button.dataset.supplierIndex);
                selectSupplierSuggestion(Number.isFinite(index) ? index : 0);
            });
            button.addEventListener('keydown', handleSupplierButtonKeydown);
        });
    };

    const requestSupplierSuggestions = async (term, { allowEmpty = false } = {}) => {
        const value = typeof term === 'string' ? term : '';
        const trimmed = value.trim();
        if (!trimmed && !allowEmpty) {
            hideSupplierSuggestions();
            return;
        }
        if (!supplierDirectoryState.items.length) {
            showSupplierSuggestionsMessage('Carregando fornecedores cadastrados...', { tone: 'loading' });
            try {
                await ensureSuppliersLoaded();
            } catch (error) {
                console.error('Erro ao carregar fornecedores para sugestão:', error);
                const unauthorized = Number(error?.status) === 401;
                showSupplierSuggestionsMessage(
                    unauthorized
                        ? 'Sua sessão expirou. Faça login novamente para buscar fornecedores.'
                        : 'Não foi possível carregar os fornecedores cadastrados. Tente novamente.',
                    {
                        tone: 'error',
                        actionLabel: unauthorized ? 'Ir para login' : 'Tentar novamente',
                        onAction: unauthorized
                            ? () => {
                                window.location.href = '/pages/login.html';
                            }
                            : () => requestSupplierSuggestions(term, { allowEmpty }),
                    },
                );
                return;
            }
        }
        if (!supplierDirectoryState.items.length) {
            showSupplierSuggestionsMessage('Cadastre fornecedores para vinculá-los aos produtos.', { tone: 'info' });
            return;
        }
        const results = filterSupplierDirectory(trimmed, { allowEmpty });
        if (!results.length) {
            if (trimmed || !allowEmpty) {
                showSupplierSuggestionsMessage(`Nenhum fornecedor encontrado para "${escapeHtml(trimmed)}".`, { tone: 'info' });
            } else {
                showSupplierSuggestionsMessage('Cadastre fornecedores para vinculá-los aos produtos.', { tone: 'info' });
            }
            return;
        }
        renderSupplierSuggestionCards(results, trimmed);
    };

    const makeFieldEditable = (input) => {
        if (!input) return;
        input.disabled = false;
        input.classList.remove('bg-gray-100', 'cursor-not-allowed');
    };

    const deleteButtonIdleContent = deleteProductButton ? deleteProductButton.innerHTML : 'Excluir Produto';

    const setDeleteButtonIdleState = () => {
        if (!deleteProductButton) return;
        deleteProductButton.disabled = false;
        deleteProductButton.innerHTML = deleteButtonIdleContent;
        deleteProductButton.classList.remove('opacity-60', 'cursor-not-allowed');
    };

    const setDeleteButtonLoadingState = () => {
        if (!deleteProductButton) return;
        deleteProductButton.disabled = true;
        deleteProductButton.innerHTML = '<i class="fas fa-spinner fa-spin"></i><span>Excluindo...</span>';
        deleteProductButton.classList.add('opacity-60', 'cursor-not-allowed');
    };

    const hideDeleteButton = () => {
        if (!deleteProductButton) return;
        setDeleteButtonIdleState();
        deleteProductButton.classList.add('hidden');
    };

    const showDeleteButton = () => {
        if (!deleteProductButton) return;
        setDeleteButtonIdleState();
        deleteProductButton.classList.remove('hidden');
    };

    const getSubmitButtonIdleLabel = () => (isEditMode ? 'Salvar Alterações' : 'Cadastrar Produto');

    const setSubmitButtonIdleText = () => {
        if (!submitButton) return;
        submitButton.innerHTML = `<i class="fas fa-save"></i><span>${getSubmitButtonIdleLabel()}</span>`;
    };

    setSubmitButtonIdleText();

    imageUploadInput?.addEventListener('change', (event) => {
        event.preventDefault();
        event.stopPropagation();
        imageInputInteractionAt = Date.now();
        handleImmediateImageUpload(imageUploadInput.files);
    });

    imageUploadInput?.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        // Evita submit do formulário ao interagir com o input de arquivos.
        event.preventDefault();
        event.stopPropagation();
    });

    if (imageUploadDropzone) {
        ['dragenter', 'dragover'].forEach((eventName) => {
            imageUploadDropzone.addEventListener(eventName, (event) => {
                event.preventDefault();
                setImageDropzoneHighlight(true);
            });
        });
        ['dragleave', 'dragend', 'drop'].forEach((eventName) => {
            imageUploadDropzone.addEventListener(eventName, (event) => {
                event.preventDefault();
                if (eventName !== 'drop') {
                    setImageDropzoneHighlight(false);
                }
            });
        });
        imageUploadDropzone.addEventListener('drop', (event) => {
            setImageDropzoneHighlight(false);
            if (!event.dataTransfer) return;
            handleImmediateImageUpload(event.dataTransfer.files);
        });
    }

    const ensureDepositEntry = (depositId) => {
        if (!depositStockMap.has(depositId)) {
            depositStockMap.set(depositId, { quantidade: null, unidade: getSelectedProductUnit() });
        }
    };

    const updateDepositTotalDisplay = () => {
        if (!depositTotalDisplay) return;
        let total = 0;
        depositStockMap.forEach((entry) => {
            const value = Number(entry?.quantidade);
            if (Number.isFinite(value)) {
                total += value;
            }
        });
        depositTotalDisplay.textContent = total.toLocaleString('pt-BR', {
            minimumFractionDigits: 0,
            maximumFractionDigits: 3,
        });
    };

    const renderDepositStockRows = () => {
        if (!depositTableBody) return;
        const selectedUnit = getSelectedProductUnit();

        if (!Array.isArray(allDeposits) || allDeposits.length === 0) {
            depositTableBody.innerHTML = `
                <tr>
                    <td colspan="3" class="px-4 py-6 text-center text-xs text-gray-500">
                        Nenhum depósito vinculado até o momento.
                    </td>
                </tr>
            `;
            depositEmptyState?.classList.remove('hidden');
            depositTableWrapper?.classList.remove('hidden');
            updateDepositTotalDisplay();
            return;
        }

        depositEmptyState?.classList.add('hidden');
        depositTableWrapper?.classList.remove('hidden');
        depositTableBody.innerHTML = '';

        allDeposits.forEach((deposit) => {
            const depositId = deposit._id;
            ensureDepositEntry(depositId);
            const entry = depositStockMap.get(depositId) || { quantidade: null, unidade: selectedUnit };
            const normalizedUnit = (entry?.unidade || '').trim() || selectedUnit;

            const tr = document.createElement('tr');
            tr.innerHTML = `
                <td class="px-4 py-3 text-gray-700">
                    <div class="font-medium text-gray-800">${escapeHtml(deposit.nome)}</div>
                    <div class="text-xs text-gray-500">${escapeHtml(deposit.codigo)}${deposit?.empresa?.nome ? ` - ${escapeHtml(deposit.empresa.nome)}` : ''}</div>
                </td>
                <td class="px-4 py-3">
                    <input type="number" step="0.001" class="block w-full rounded-md border-gray-300 shadow-sm focus:border-primary focus:ring-primary" data-deposit-id="${depositId}" data-deposit-field="quantidade">
                </td>
                <td class="px-4 py-3">
                    <input type="text" class="block w-full rounded-md border-gray-300 shadow-sm focus:border-primary focus:ring-primary" data-deposit-id="${depositId}" data-deposit-field="unidade" placeholder="Ex.: UN, CX">
                </td>
            `;

            const qtyInput = tr.querySelector('input[data-deposit-field="quantidade"]');
            const unitInput = tr.querySelector('input[data-deposit-field="unidade"]');

            depositStockMap.set(depositId, {
                quantidade: entry?.quantidade ?? null,
                unidade: normalizedUnit,
            });

            if (qtyInput) {
                qtyInput.setAttribute('aria-label', `Estoque em ${deposit.nome}`);
                const quantityValue = entry?.quantidade;
                qtyInput.value = quantityValue === null || quantityValue === undefined ? '' : quantityValue;
                qtyInput.addEventListener('input', (event) => {
                    const rawValue = event.target.value;
                    const parsed = rawValue === '' ? null : Number(rawValue);
                    const current = depositStockMap.get(depositId) || { quantidade: null, unidade: selectedUnit };
                    const currentUnit = (current?.unidade || '').trim() || selectedUnit;
                    depositStockMap.set(depositId, {
                        quantidade: rawValue === '' ? null : (Number.isFinite(parsed) ? parsed : current.quantidade),
                        unidade: currentUnit,
                    });
                    updateDepositTotalDisplay();
                    markProductAsModified();
                });
            }

            if (unitInput) {
                unitInput.setAttribute('aria-label', `Unidade em ${deposit.nome}`);
                unitInput.value = normalizedUnit;
                unitInput.addEventListener('input', (event) => {
                    const current = depositStockMap.get(depositId) || { quantidade: null, unidade: selectedUnit };
                    depositStockMap.set(depositId, {
                        quantidade: current.quantidade,
                        unidade: event.target.value.trim(),
                    });
                    markProductAsModified();
                });
            }

            const fractionalLocked = isFractionalFeatureEnabled();
            if (qtyInput) {
                qtyInput.disabled = fractionalLocked;
                qtyInput.classList.toggle('bg-gray-100', fractionalLocked);
                qtyInput.classList.toggle('cursor-not-allowed', fractionalLocked);
                if (fractionalLocked) {
                    qtyInput.setAttribute('title', 'O estoque do produto pai é calculado automaticamente pelos produtos filhos fracionados.');
                } else {
                    qtyInput.removeAttribute('title');
                }
            }
            if (unitInput) {
                unitInput.disabled = fractionalLocked;
                unitInput.classList.toggle('bg-gray-100', fractionalLocked);
                unitInput.classList.toggle('cursor-not-allowed', fractionalLocked);
                if (fractionalLocked) {
                    unitInput.setAttribute('title', 'O estoque do produto pai é calculado automaticamente pelos produtos filhos fracionados.');
                } else {
                    unitInput.removeAttribute('title');
                }
            }

            depositTableBody.appendChild(tr);
        });

        updateDepositTotalDisplay();
        lastSelectedProductUnit = getSelectedProductUnit();
    };

    const applyDepositsFromProduct = (product) => {
        depositStockMap.clear();
        if (Array.isArray(allDeposits)) {
            allDeposits.forEach((deposit) => {
                depositStockMap.set(deposit._id, { quantidade: null, unidade: getSelectedProductUnit() });
            });
        }

        if (Array.isArray(product?.estoques)) {
            product.estoques.forEach((estoque) => {
                const depositId = estoque?.deposito?._id || estoque?.deposito;
                if (!depositId) return;
                const quantidadeNumber = Number(estoque?.quantidade);
                depositStockMap.set(depositId, {
                    quantidade: Number.isFinite(quantidadeNumber) ? quantidadeNumber : null,
                    unidade: (estoque?.unidade || '').trim() || getSelectedProductUnit(),
                });
            });
        }

        renderDepositStockRows();
    };

    const resetSupplierForm = () => {
        if (supplierNameInput) {
            supplierNameInput.value = '';
            delete supplierNameInput.dataset.selectedSupplierId;
            delete supplierNameInput.dataset.selectedSupplierDocument;
        }
        if (supplierProductNameInput) supplierProductNameInput.value = '';
        if (supplierProductCodeInput) supplierProductCodeInput.value = '';
        if (supplierEntryUnitSelect) supplierEntryUnitSelect.value = '';
        if (supplierCalcTypeSelect) supplierCalcTypeSelect.value = '';
        if (supplierCalcValueInput) supplierCalcValueInput.value = '';
        hideSupplierSuggestions();
    };

    const renderSupplierEntries = () => {
        if (!supplierListContainer) return;
        supplierListContainer.innerHTML = '';

        if (!supplierEntries.length) {
            supplierListContainer.innerHTML = '<p class="text-sm text-gray-500">Nenhum fornecedor adicional adicionado.</p>';
            return;
        }

        supplierEntries.forEach((entry, index) => {
            const wrapper = document.createElement('div');
            wrapper.className = 'border border-gray-200 rounded-md p-4 bg-gray-50';

            const title = document.createElement('div');
            title.className = 'flex items-start justify-between gap-4';

            const infoContainer = document.createElement('div');
            infoContainer.className = 'space-y-1 text-sm text-gray-700';

            const supplierLine = document.createElement('p');
            const supplierName = escapeHtml(entry.fornecedor || '—');
            const supplierDocument = entry.documentoFornecedor ? formatDocument(entry.documentoFornecedor) : '';
            const supplierDocumentHtml = supplierDocument
                ? ` <span class="ml-2 inline-flex items-center gap-1 text-xs text-gray-500"><i class="fas fa-id-card text-[10px]"></i>${escapeHtml(supplierDocument)}</span>`
                : '';
            supplierLine.innerHTML = `<span class="font-semibold">Fornecedor:</span> ${supplierName}${supplierDocumentHtml}`;
            const productNameLine = document.createElement('p');
            productNameLine.innerHTML = `<span class="font-semibold">Nome do produto no fornecedor:</span> ${escapeHtml(entry.nomeProdutoFornecedor || '—')}`;
            const codeLine = document.createElement('p');
            codeLine.innerHTML = `<span class="font-semibold">Código do produto:</span> ${escapeHtml(entry.codigoProduto || '—')}`;
            const unitLine = document.createElement('p');
            unitLine.innerHTML = `<span class="font-semibold">Unidade de entrada:</span> ${escapeHtml(entry.unidadeEntrada || '—')}`;
            const calcLine = document.createElement('p');
            const valorCalculo = Number.isFinite(entry.valorCalculo) ? entry.valorCalculo : '—';
            const calcLabel = escapeHtml(entry.tipoCalculo || '—');
            const calcValueLabel = valorCalculo !== '—' ? ` (${valorCalculo})` : '';
            calcLine.innerHTML = `<span class="font-semibold">Cálculo:</span> ${calcLabel}${calcValueLabel}`;

            infoContainer.appendChild(supplierLine);
            infoContainer.appendChild(productNameLine);
            infoContainer.appendChild(codeLine);
            infoContainer.appendChild(unitLine);
            infoContainer.appendChild(calcLine);

            const removeBtn = document.createElement('button');
            removeBtn.type = 'button';
            removeBtn.className = 'text-xs font-semibold text-red-600 hover:text-red-700';
            removeBtn.textContent = 'Remover';
            removeBtn.addEventListener('click', () => {
                supplierEntries.splice(index, 1);
                renderSupplierEntries();
                markProductAsModified();
            });

            title.appendChild(infoContainer);
            title.appendChild(removeBtn);
            wrapper.appendChild(title);
            supplierListContainer.appendChild(wrapper);
        });
    };

    // --- CAMPOS RELACIONADOS A PRECOS ---
    const costInput = document.getElementById('custo');
    const saleInput = document.getElementById('venda');
    const markupInput = document.getElementById('markup');
    let isUpdatingFromMarkup = false;
    let isUpdatingFromPrice = false;

    const parseLocalizedNumberInput = (rawValue) => {
        if (rawValue === null || rawValue === undefined) return null;
        const normalized = typeof rawValue === 'string' ? rawValue.trim() : String(rawValue);
        if (!normalized) return null;

        const usesComma = normalized.includes(',');
        const sanitized = usesComma
            ? normalized.replace(/\./g, '').replace(',', '.')
            : normalized;

        const parsed = Number(sanitized);
        return Number.isFinite(parsed) ? parsed : null;
    };

    const updateMarkupFromValues = () => {
        if (!costInput || !saleInput || !markupInput || isUpdatingFromMarkup) return;
        const cost = parseLocalizedNumberInput(costInput.value);
        const sale = parseLocalizedNumberInput(saleInput.value);
        const marginInput = form.querySelector('#lucro');
        if (marginInput) marginInput.value = Number.isFinite(cost) && Number.isFinite(sale) && sale > 0
            ? (((sale - cost) / sale) * 100).toFixed(2) : '';

        if (!Number.isFinite(cost) || cost <= 0 || !Number.isFinite(sale)) {
            markupInput.value = '';
            return;
        }

        const markup = ((sale - cost) / cost) * 100;
        isUpdatingFromPrice = true;
        markupInput.value = Number.isFinite(markup) ? markup.toFixed(2) : '';
        isUpdatingFromPrice = false;
    };

    const updateSaleFromMarkup = (options = {}) => {
        if (!costInput || !saleInput || !markupInput || isUpdatingFromPrice) return;
        const { shouldNormalizeMarkup = true } = options;
        const cost = parseLocalizedNumberInput(costInput.value);
        const markup = parseLocalizedNumberInput(markupInput.value);

        if (!Number.isFinite(cost) || cost < 0 || !Number.isFinite(markup)) return;

        const sale = cost * (1 + (markup / 100));
        isUpdatingFromMarkup = true;
        saleInput.value = Number.isFinite(sale) ? sale.toFixed(2) : '';
        const marginInput = form.querySelector('#lucro');
        if (marginInput) marginInput.value = sale > 0 ? (((sale - cost) / sale) * 100).toFixed(2) : '';
        isUpdatingFromMarkup = false;
        if (shouldNormalizeMarkup) {
            updateMarkupFromValues();
        }
    };

    costInput?.addEventListener('input', updateMarkupFromValues);
    saleInput?.addEventListener('input', updateMarkupFromValues);
    markupInput?.addEventListener('input', () => {
        updateSaleFromMarkup({ shouldNormalizeMarkup: false });
    });
    markupInput?.addEventListener('change', () => {
        updateSaleFromMarkup();
    });

    const fractionalCurrencyFormatter = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
    const fractionalNumberFormatter = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 4 });

    const isFractionalFeatureEnabled = () => Boolean(fractionedCheckbox?.checked);

    const hideFractionalSuggestions = () => {
        if (!fractionChildSuggestions) return;
        fractionChildSuggestions.innerHTML = '';
        fractionChildSuggestions.classList.add('hidden');
    };

    const ensureFractionalTabVisibility = () => {
        if (!fractionTabTrigger || !fractionTabPanel) return;
        const shouldShow = isFractionalFeatureEnabled();
        fractionTabTrigger.classList.toggle('hidden', !shouldShow);
        if (shouldShow) {
            fractionTabTrigger.removeAttribute('aria-hidden');
        } else {
            fractionTabTrigger.setAttribute('aria-hidden', 'true');
            fractionTabTrigger.setAttribute('tabindex', '-1');
            const isActive = fractionTabTrigger.classList.contains('text-primary');
            fractionTabPanel.classList.add('hidden');
            fractionTabPanel.setAttribute('aria-hidden', 'true');
            if (isActive) {
                activateProductTab('#tab-config');
            }
            hideFractionalSuggestions();
        }
    };

    const toggleFractionalCostLock = () => {
        if (!costInput) return;
        costInput.readOnly = false;
        costInput.classList.remove('bg-gray-50');
        costInput.classList.remove('cursor-not-allowed');
        costInput.removeAttribute('aria-readonly');
        costInput.removeAttribute('title');
    };

    const formatFractionCurrency = (value) => {
        if (!Number.isFinite(value)) return fractionalCurrencyFormatter.format(0);
        return fractionalCurrencyFormatter.format(value);
    };

    const formatFractionNumber = (value) => {
        if (!Number.isFinite(value)) return '0';
        return fractionalNumberFormatter.format(value);
    };

    const normalizeFractionalStockValue = (value) => {
        if (!Number.isFinite(value) || value <= 0) return 0;
        return Math.floor(value);
    };

    const ensureUniformFractionalBaseQuantity = () => {
        if (!Array.isArray(fractionalChildren) || fractionalChildren.length === 0) {
            return 1;
        }

        let reference = null;
        fractionalChildren.forEach((child) => {
            const baseValue = Number(child?.quantidadeOrigem);
            if (Number.isFinite(baseValue) && baseValue > 0 && reference === null) {
                reference = baseValue;
            }
        });

        if (!Number.isFinite(reference) || reference <= 0) {
            reference = 1;
        }

        fractionalChildren.forEach((child) => {
            child.quantidadeOrigem = reference;
        });

        return reference;
    };

    const getParentCostForFraction = () => {
        if (costInput) {
            const parsed = parseLocalizedNumberInput(costInput.value);
            if (Number.isFinite(parsed) && parsed > 0) {
                return parsed;
            }
        }

        const snapshotCost = Number(currentProductSnapshot?.custo);
        if (Number.isFinite(snapshotCost) && snapshotCost > 0) {
            return snapshotCost;
        }

        return 0;
    };

    const computeFractionChildMetrics = (child = {}) => {
        const rawBase = Number(child?.quantidadeOrigem);
        const rawFraction = Number(child?.quantidadeFracionada);
        const normalizedBase = Number.isFinite(rawBase) && rawBase > 0 ? rawBase : 1;
        const normalizedFraction = Number.isFinite(rawFraction) && rawFraction > 0 ? rawFraction : 0;
        const childStock = Number(child?.stock);
        const ratio = normalizedFraction > 0 && normalizedBase > 0
            ? (normalizedBase / normalizedFraction)
            : 0;
        const equivalentStock = ratio > 0 && Number.isFinite(childStock)
            ? childStock * ratio
            : 0;

        return {
            baseQuantity: normalizedBase,
            fractionQuantity: normalizedFraction,
            costPerFraction: 0,
            equivalentStock: Number.isFinite(equivalentStock) ? equivalentStock : 0,
            equivalentStockFloor: normalizeFractionalStockValue(equivalentStock),
            childStock: Number.isFinite(childStock) ? childStock : 0,
            ratio: Number.isFinite(ratio) && ratio > 0 ? ratio : 0,
        };
    };
    const calculateFractionalSummary = () => {
        const baseQuantity = ensureUniformFractionalBaseQuantity();
        if (!Array.isArray(fractionalChildren) || fractionalChildren.length === 0) {
            return {
                cost: 0,
                stock: 0,
                normalizedStock: 0,
                baseQuantity,
                metricsList: [],
            };
        }

        const parentCost = getParentCostForFraction();
        const metricsList = fractionalChildren.map((child, index) => ({
            index,
            childId: child?.productId ? String(child.productId) : null,
            metrics: computeFractionChildMetrics(child),
        }));

        const totalFractionQuantity = metricsList
            .map((entry) => Number(entry.metrics.fractionQuantity))
            .filter((value) => Number.isFinite(value) && value > 0)
            .reduce((sum, value) => sum + value, 0);

        const costPerFraction = Number.isFinite(parentCost) && parentCost > 0 && Number.isFinite(totalFractionQuantity)
            && totalFractionQuantity > 0
            ? parentCost / totalFractionQuantity
            : 0;

        metricsList.forEach((entry, index) => {
            const resolvedCost = Number.isFinite(costPerFraction) ? costPerFraction : 0;
            metricsList[index].metrics.costPerFraction = resolvedCost;
        });

        const stockCandidates = metricsList
            .map((entry) => Number(entry.metrics.equivalentStock))
            .filter((value) => Number.isFinite(value) && value >= 0);
        const rawStock = stockCandidates.length
            ? Math.min(...stockCandidates)
            : 0;
        const normalizedStock = normalizeFractionalStockValue(rawStock);

        return {
            cost: Number.isFinite(costPerFraction) ? costPerFraction : 0,
            stock: Number.isFinite(rawStock) ? rawStock : 0,
            normalizedStock,
            baseQuantity,
            totalFractionQuantity: Number.isFinite(totalFractionQuantity) ? totalFractionQuantity : 0,
            parentCost: Number.isFinite(parentCost) ? parentCost : 0,
            metricsList,
        };
    };

    const normalizeFiscalSnapshot = (value) => {
        if (!value || typeof value !== 'object') return {};
        const clone = cloneDeep(value);
        return clone && typeof clone === 'object' ? clone : {};
    };

    const collectBaseProductPayloadForFractionChild = () => {
        const baseResult = buildProductUpdatePayload({ ignoreFractionalErrors: true });
        if (baseResult?.updateData) {
            const payload = cloneDeep(baseResult.updateData);
            if (!payload || typeof payload !== 'object') {
                return null;
            }
            payload.fornecedores = [];
            payload.fracionado = { ativo: false, itens: [] };
            if (!Array.isArray(payload.estoques)) {
                payload.estoques = [];
            }
            if (!Array.isArray(payload.codigosComplementares)) {
                payload.codigosComplementares = [];
            }
            if (payload.fiscalPorEmpresa instanceof Map) {
                payload.fiscalPorEmpresa = Object.fromEntries(payload.fiscalPorEmpresa.entries());
            }
            payload.fiscalPorEmpresa = normalizeFiscalSnapshot(payload.fiscalPorEmpresa);
            payload.fiscal = normalizeFiscalSnapshot(payload.fiscal);
            payload.stock = Number(payload.stock) || 0;
            return payload;
        }

        if (!currentProductSnapshot) {
            return null;
        }

        const snapshot = cloneDeep(currentProductSnapshot);
        if (!snapshot || typeof snapshot !== 'object') {
            return null;
        }

        const categorias = Array.isArray(snapshot.categorias)
            ? snapshot.categorias
                .map((cat) => {
                    if (!cat) return null;
                    if (typeof cat === 'string') return cat;
                    if (typeof cat === 'object' && cat !== null) {
                        return cat._id || cat.id || null;
                    }
                    return null;
                })
                .filter(Boolean)
            : [];

        const estoques = Array.isArray(snapshot.estoques)
            ? snapshot.estoques
                .map((entry) => {
                    if (!entry) return null;
                    const deposito = entry?.deposito?.toString
                        ? entry.deposito.toString()
                        : entry?.deposito?._id
                            || entry?.depositoId
                            || entry?.depositId
                            || entry?.deposito;
                    if (!deposito) return null;
                    const quantidade = Number(entry?.quantidade);
                    const unidade = entry?.unidade || snapshot.unidade || '';
                    return {
                        deposito,
                        quantidade: Number.isFinite(quantidade) ? quantidade : 0,
                        unidade,
                    };
                })
                .filter(Boolean)
            : [];

        const codigosComplementares = Array.isArray(snapshot.codigosComplementares)
            ? snapshot.codigosComplementares.filter(Boolean)
            : [];

        const fiscalPorEmpresa = {};
        if (snapshot.fiscalPorEmpresa && typeof snapshot.fiscalPorEmpresa === 'object') {
            Object.entries(snapshot.fiscalPorEmpresa).forEach(([key, value]) => {
                if (!key) return;
                fiscalPorEmpresa[key] = normalizeFiscalSnapshot(value);
            });
        }

        return {
            nome: snapshot.nome || '',
            cod: '',
            codbarras: '',
            descricao: snapshot.descricao || '',
            marca: snapshot.marca || '',
            unidade: snapshot.unidade || '',
            referencia: snapshot.referencia || '',
            custo: snapshot.custo ?? 0,
            venda: snapshot.venda ?? 0,
            precoClube: snapshot.precoClube ?? null,
            categorias,
            fornecedores: [],
            especificacoes: snapshot.especificacoes || {},
            codigosComplementares,
            fiscal: normalizeFiscalSnapshot(snapshot.fiscal),
            fiscalPorEmpresa,
            naoMostrarNoSite: snapshot.naoMostrarNoSite !== undefined
                ? Boolean(snapshot.naoMostrarNoSite)
                : true,
            enviarParaIfood: snapshot.enviarParaIfood !== undefined
                ? Boolean(snapshot.enviarParaIfood)
                : false,
            inativo: Boolean(snapshot.inativo),
            semGtin: Boolean(snapshot.semGtin),
            dataCadastro: snapshot.dataCadastro || snapshot.createdAt || null,
            dataVigencia: snapshot.dataVigencia || snapshot.vigencia || snapshot.updatedAt || null,
            peso: snapshot.peso ?? null,
            iat: snapshot.iat || '',
            tipoProduto: snapshot.tipoProduto || '',
            ncm: snapshot.ncm || '',
            estoques,
            stock: Number(snapshot.stock) || (estoques.length
                ? estoques.reduce((sum, entry) => sum + (Number(entry.quantidade) || 0), 0)
                : 0),
            fracionado: { ativo: false, itens: [] },
        };
    };

    const setFractionChildCreateButtonLoading = (isLoading) => {
        if (!fractionChildCreateButton) return;
        fractionChildCreateButton.disabled = isLoading;
        if (isLoading) {
            fractionChildCreateButton.innerHTML = '<i class="fas fa-spinner fa-spin"></i><span> Adicionando...</span>';
        } else {
            fractionChildCreateButton.innerHTML = fractionChildCreateButtonDefaultHtml;
        }
    };

    const updateFractionalSummary = (precomputedSummary = null) => {
        const summary = precomputedSummary && typeof precomputedSummary === 'object'
            ? precomputedSummary
            : calculateFractionalSummary();
        const normalizedStock = Number.isFinite(summary?.normalizedStock)
            ? summary.normalizedStock
            : normalizeFractionalStockValue(summary?.stock);
        const firstChildCost = summary?.metricsList?.length
            ? summary.metricsList[0]?.metrics?.costPerFraction
            : null;
        const resolvedSummaryCost = Number.isFinite(firstChildCost)
            ? firstChildCost
            : Number.isFinite(summary?.cost)
                ? summary.cost
                : 0;

        if (fractionSummaryCost) {
            fractionSummaryCost.textContent = formatFractionCurrency(resolvedSummaryCost);
        }
        if (fractionSummaryStock) {
            fractionSummaryStock.textContent = formatFractionNumber(Number.isFinite(normalizedStock) ? normalizedStock : 0);
        }
        if (isFractionalFeatureEnabled() && depositTotalDisplay) {
            depositTotalDisplay.textContent = formatFractionNumber(Number.isFinite(normalizedStock) ? normalizedStock : 0);
        }
        return {
            ...summary,
            normalizedStock,
            resolvedSummaryCost,
        };
    };

    const showFractionalSuggestionMessage = (message) => {
        if (!fractionChildSuggestions) return;
        fractionChildSuggestions.innerHTML = `<p class="px-3 py-2 text-[11px] text-gray-500">${escapeHtml(message)}</p>`;
        fractionChildSuggestions.classList.remove('hidden');
    };

    const renderFractionChildren = () => {
        if (!fractionChildTableBody) return;

        const summary = calculateFractionalSummary();
        const normalizedStock = Number.isFinite(summary.normalizedStock)
            ? summary.normalizedStock
            : normalizeFractionalStockValue(summary.stock);
        const baseQuantity = Number.isFinite(summary.baseQuantity) && summary.baseQuantity > 0
            ? summary.baseQuantity
            : 1;

        fractionChildTableBody.innerHTML = '';
        if (!Array.isArray(fractionalChildren) || fractionalChildren.length === 0) {
            fractionChildEmptyState?.classList.remove('hidden');
            updateFractionalSummary(summary);
            return;
        }
        fractionChildEmptyState?.classList.add('hidden');

        fractionalChildren.forEach((child, index) => {
            const metrics = summary.metricsList[index]?.metrics || computeFractionChildMetrics(child);
            child.quantidadeOrigem = baseQuantity;
            child.quantidadeFracionada = metrics.fractionQuantity > 0 ? metrics.fractionQuantity : 1;
            child.custoCalculado = Number.isFinite(metrics.costPerFraction) ? metrics.costPerFraction : 0;
            const nameLabel = child?.nome ? escapeHtml(child.nome) : 'Produto sem nome';
            const codeParts = [];
            if (child?.cod) codeParts.push(escapeHtml(child.cod));
            if (child?.unidade) codeParts.push(escapeHtml(child.unidade));
            const codeLabel = codeParts.length ? codeParts.join(' · ') : '&nbsp;';

            const row = document.createElement('tr');
            row.className = 'bg-white';
            row.innerHTML = `
                <td class="whitespace-nowrap px-3 py-2 align-top">
                    <div class="text-xs font-semibold text-gray-800">${nameLabel}</div>
                    <div class="text-[11px] text-gray-500">${codeLabel}</div>
                </td>
                <td class="px-3 py-2 text-center align-middle">
                    <input type="number" min="0" step="0.0001" class="w-full rounded border border-gray-200 px-2 py-1 text-xs focus:border-primary focus:ring-1 focus:ring-primary/20" data-fraction-index="${index}" data-fraction-field="fraction" value="${metrics.fractionQuantity > 0 ? metrics.fractionQuantity : ''}">
                </td>
                <td class="px-3 py-2 text-center align-middle">
                    <input type="number" min="0" step="0.0001" class="w-full rounded border border-gray-200 px-2 py-1 text-xs focus:border-primary focus:ring-1 focus:ring-primary/20" data-fraction-index="${index}" data-fraction-field="base" value="${baseQuantity}">
                </td>
                <td class="px-3 py-2 text-center align-middle text-[11px] text-gray-600">${formatFractionNumber(metrics.childStock)}</td>
                <td class="px-3 py-2 text-center align-middle text-[11px] font-semibold text-gray-700">${formatFractionNumber(Number.isFinite(normalizedStock) ? normalizedStock : metrics.equivalentStockFloor)}</td>
                <td class="px-3 py-2 text-center align-middle text-[11px] font-semibold text-gray-700">${formatFractionCurrency(metrics.costPerFraction)}</td>
                <td class="px-3 py-2 text-right align-middle">
                    <button type="button" class="inline-flex items-center gap-1 rounded-full border border-red-200 px-3 py-1 text-[11px] font-semibold text-red-600 transition hover:bg-red-50" data-fraction-remove="${index}"><i class="fas fa-times"></i> Remover</button>
                </td>
            `;

            fractionChildTableBody.appendChild(row);

            const baseInput = row.querySelector('input[data-fraction-field="base"]');
            const fractionInput = row.querySelector('input[data-fraction-field="fraction"]');
            const removeBtn = row.querySelector('[data-fraction-remove]');

            baseInput?.addEventListener('change', (event) => {
                const parsedValue = Number(event.target.value);
                if (!Number.isFinite(parsedValue) || parsedValue <= 0) {
                    showToastMessage('Informe uma quantidade utilizada maior que zero.', 'warning');
                    event.target.value = baseQuantity;
                    return;
                }
                fractionalChildren.forEach((entry) => {
                    entry.quantidadeOrigem = parsedValue;
                });
                renderFractionChildren();
                markProductAsModified();
            });

            fractionInput?.addEventListener('change', (event) => {
                const parsedValue = Number(event.target.value);
                if (!Number.isFinite(parsedValue) || parsedValue <= 0) {
                    showToastMessage('Informe a quantidade após fracionamento maior que zero.', 'warning');
                    event.target.value = metrics.fractionQuantity > 0 ? metrics.fractionQuantity : '';
                    return;
                }
                fractionalChildren[index].quantidadeFracionada = parsedValue;
                renderFractionChildren();
                markProductAsModified();
            });

            removeBtn?.addEventListener('click', () => {
                fractionalChildren.splice(index, 1);
                renderFractionChildren();
                markProductAsModified();
            });
        });

        updateFractionalSummary(summary);
    };

    const addFractionChild = (product) => {
        if (!product || !product.productId) return;
        if (productId && String(product.productId) === String(productId)) {
            showToastMessage('Não é possível vincular o próprio produto como filho.', 'warning');
            return;
        }
        if (fractionalChildren.some((child) => String(child.productId) === String(product.productId))) {
            showToastMessage('Este produto já está vinculado como filho.', 'warning');
            return;
        }
        fractionalChildren.push({
            productId: String(product.productId),
            nome: product.nome || '',
            cod: product.cod || '',
            unidade: product.unidade || '',
            custo: Number(product.custo) || 0,
            stock: Number(product.stock) || 0,
            quantidadeOrigem: 1,
            quantidadeFracionada: 1,
        });
        renderFractionChildren();
        markProductAsModified();
        if (isFractionalFeatureEnabled()) {
            activateProductTab('#tab-fraction');
        }
    };

    const handleFractionChildCreation = async () => {
        if (!fractionChildCreateButton) return;
        if (!isEditMode || !productId) {
            showToastMessage('Salve o produto pai antes de criar produtos filhos automaticamente.', 'warning');
            return;
        }

        const description = (fractionChildCreateDescriptionInput?.value || '').trim();
        if (!description) {
            showToastMessage('Informe a descrição do produto filho.', 'warning');
            fractionChildCreateDescriptionInput?.focus();
            return;
        }

        const unit = (fractionChildCreateUnitSelect?.value || '').trim();
        if (!unit) {
            showToastMessage('Selecione a unidade do produto filho.', 'warning');
            fractionChildCreateUnitSelect?.focus();
            return;
        }

        const barcode = (fractionChildCreateBarcodeInput?.value || '').trim();

        const basePayload = collectBaseProductPayloadForFractionChild();
        if (!basePayload) {
            showToastMessage('Não foi possível preparar os dados para criar o produto filho.', 'error');
            return;
        }

        basePayload.nome = description;
        basePayload.cod = '';
        basePayload.unidade = unit;
        basePayload.codbarras = barcode;
        basePayload.fornecedores = [];
        basePayload.fracionado = { ativo: false, itens: [] };
        basePayload.stock = Number(basePayload.stock) || 0;
        if (!Array.isArray(basePayload.estoques)) {
            basePayload.estoques = [];
        }

        const token = getAuthToken();
        if (!token) {
            showToastMessage('Faça login novamente para criar produtos filhos.', 'warning');
            return;
        }

        setFractionChildCreateButtonLoading(true);
        hideFractionalSuggestions();

        try {
            const response = await fetch(`${API_CONFIG.BASE_URL}/products`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`,
                },
                body: JSON.stringify(basePayload),
            });

            let payload = null;
            try {
                payload = await response.json();
            } catch (_) {
                payload = null;
            }

            if (!response.ok) {
                const errorMessage = payload?.message || 'Não foi possível criar o produto filho.';
                throw new Error(errorMessage);
            }

            const createdProduct = payload?.product || payload;
            const createdId = createdProduct?._id || createdProduct?.id;
            if (!createdId) {
                throw new Error('Produto criado, mas não foi possível identificar o identificador retornado.');
            }

            addFractionChild({
                productId: createdId,
                nome: createdProduct?.nome || description,
                cod: createdProduct?.cod || '',
                unidade: createdProduct?.unidade || unit,
                custo: Number(createdProduct?.custo) || Number(basePayload.custo) || 0,
                stock: Number(createdProduct?.stock) || 0,
            });

            showToastMessage('Produto filho criado e vinculado com sucesso!', 'success');
            if (fractionChildCreateDescriptionInput) {
                fractionChildCreateDescriptionInput.value = '';
                fractionChildCreateDescriptionInput.focus();
            }
            if (fractionChildCreateBarcodeInput) {
                fractionChildCreateBarcodeInput.value = '';
            }
        } catch (error) {
            console.error('Erro ao criar produto filho automaticamente:', error);
            showToastMessage(error?.message || 'Não foi possível criar o produto filho.', 'error');
        } finally {
            setFractionChildCreateButtonLoading(false);
        }
    };

    const renderFractionalSuggestions = (items = [], { term = '' } = {}) => {
        if (!fractionChildSuggestions) return;
        if (!items.length) {
            showFractionalSuggestionMessage(term
                ? `Nenhum produto encontrado para "${escapeHtml(term)}".`
                : 'Nenhum produto disponível para seleção.');
            return;
        }
        const fragment = document.createDocumentFragment();
        items.forEach((item) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-xs text-gray-700 transition hover:bg-primary/10';
            button.dataset.fractionSuggestion = item.productId;
            const codeParts = [];
            if (item.cod) codeParts.push(escapeHtml(item.cod));
            if (item.unidade) codeParts.push(escapeHtml(item.unidade));
            button.innerHTML = `
                <span class="flex flex-col">
                    <span class="font-semibold text-gray-800">${escapeHtml(item.nome || 'Produto sem nome')}</span>
                    <span class="text-[11px] text-gray-500">${codeParts.length ? codeParts.join(' · ') : '&nbsp;'}</span>
                </span>
                <span class="text-[11px] font-semibold text-gray-700">${formatFractionCurrency(Number(item.custo) || 0)}</span>
            `;
            button.addEventListener('click', () => {
                addFractionChild(item);
                hideFractionalSuggestions();
                if (fractionChildSearchInput) {
                    fractionChildSearchInput.value = '';
                    fractionChildSearchInput.focus();
                }
            });
            fragment.appendChild(button);
        });
        fractionChildSuggestions.innerHTML = '';
        fractionChildSuggestions.appendChild(fragment);
        fractionChildSuggestions.classList.remove('hidden');
    };

    const fetchFractionalSuggestions = async (term) => {
        const normalizedTerm = typeof term === 'string' ? term.trim() : '';
        if (!fractionChildSuggestions) return;
        if (!normalizedTerm || normalizedTerm.length < 2) {
            hideFractionalSuggestions();
            return;
        }

        const token = getAuthToken();
        if (!token) {
            showFractionalSuggestionMessage('Faça login para buscar produtos.');
            return;
        }

        if (fractionalSearchAbortController) {
            fractionalSearchAbortController.abort();
        }
        fractionalSearchAbortController = new AbortController();

        try {
            showFractionalSuggestionMessage('Buscando produtos...');
            const params = new URLSearchParams({
                search: normalizedTerm,
                limit: '10',
                includeHidden: 'true',
            });
            const response = await fetch(`${API_CONFIG.BASE_URL}/products?${params.toString()}`, {
                headers: { Authorization: `Bearer ${token}` },
                signal: fractionalSearchAbortController.signal,
            });
            if (!response.ok) {
                throw new Error('Não foi possível buscar os produtos informados.');
            }
            const payload = await response.json();
            const products = Array.isArray(payload?.products) ? payload.products : [];
            const filtered = products
                .map((item) => ({
                    productId: item?._id || item?.id || '',
                    nome: item?.nome || '',
                    cod: item?.cod || '',
                    unidade: item?.unidade || '',
                    custo: Number(item?.custo) || 0,
                    stock: Number(item?.stock) || 0,
                }))
                .filter((entry) => entry.productId
                    && (!productId || String(entry.productId) !== String(productId))
                    && !fractionalChildren.some((child) => String(child.productId) === String(entry.productId)));

            renderFractionalSuggestions(filtered, { term: normalizedTerm });
        } catch (error) {
            if (error.name === 'AbortError') return;
            console.error('Erro ao buscar produtos fracionados:', error);
            showFractionalSuggestionMessage(error.message || 'Não foi possível buscar os produtos informados.');
        } finally {
            fractionalSearchAbortController = null;
        }
    };

    const handleFractionSearchInput = (event) => {
        const term = (event?.target?.value ?? fractionChildSearchInput?.value ?? '').trim();
        if (fractionalSearchTimeoutId) {
            clearTimeout(fractionalSearchTimeoutId);
            fractionalSearchTimeoutId = null;
        }
        if (!term || term.length < 2) {
            hideFractionalSuggestions();
            return;
        }
        fractionalSearchTimeoutId = window.setTimeout(() => {
            fractionalSearchTimeoutId = null;
            fetchFractionalSuggestions(term);
        }, 300);
    };

    preventAutoSaveForElement(productSearchInput);
    preventAutoSaveForElement(fractionChildCreateDescriptionInput);
    preventAutoSaveForElement(fractionChildCreateUnitSelect);
    preventAutoSaveForElement(fractionChildCreateBarcodeInput);

    fractionChildCreateButton?.addEventListener('click', handleFractionChildCreation);

    fractionChildSearchInput?.addEventListener('input', handleFractionSearchInput);
    fractionChildSearchInput?.addEventListener('focus', () => {
        const term = fractionChildSearchInput.value.trim();
        if (term.length >= 2) {
            fetchFractionalSuggestions(term);
        }
    });
    fractionChildSearchInput?.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
            event.preventDefault();
            const firstSuggestion = fractionChildSuggestions?.querySelector('button[data-fraction-suggestion]');
            if (firstSuggestion) {
                firstSuggestion.click();
            }
        } else if (event.key === 'Escape') {
            hideFractionalSuggestions();
        }
    });

    document.addEventListener('click', (event) => {
        if (!fractionChildSuggestions || fractionChildSuggestions.classList.contains('hidden')) return;
        if (fractionChildSuggestions.contains(event.target) || fractionChildSearchInput?.contains(event.target)) return;
        hideFractionalSuggestions();
    });

    fractionedCheckbox?.addEventListener('change', () => {
        ensureFractionalTabVisibility();
        toggleFractionalCostLock();
        renderDepositStockRows();
        updateFractionalSummary();
        if (!fractionedCheckbox.checked) {
            updateDepositTotalDisplay();
        }
        if (fractionedCheckbox.checked) {
            activateProductTab('#tab-fraction');
            if (!fractionalChildren.length) {
                showToastMessage('Adicione ao menos um produto filho para completar o fracionamento.', 'info');
            }
        }
        markProductAsModified();
    });

    renderFractionChildren();
    ensureFractionalTabVisibility();
    toggleFractionalCostLock();

    const loadImportedProductDraft = () => {
        if (typeof sessionStorage === 'undefined') return null;
        try {
            const raw = sessionStorage.getItem(PRODUCT_DRAFT_STORAGE_KEY);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object') return null;
            return parsed;
        } catch (error) {
            console.warn('Não foi possível recuperar o rascunho importado da NF-e.', error);
            return null;
        }
    };

    const applyNfeDraftIfAvailable = () => {
        if (urlParams.get('from') !== 'nfe-import') return false;
        const draft = loadImportedProductDraft();
        if (!draft || typeof draft !== 'object' || !draft.item) return false;

        pendingImportedProductDraft = draft;

        const item = draft.item || {};
        const supplier = draft.supplier || {};
        const extractedPackaging = extractDraftFactorAndWeightKgFromName(item.description || '');

        if (pageTitle) {
            const itemTitle = typeof item.description === 'string' && item.description.trim()
                ? item.description.trim()
                : 'Produto importado';
            pageTitle.textContent = `Cadastrar produto: ${itemTitle}`;
        }

        if (pageDescription) {
            const descriptor = [];
            if (draft.nfe?.number) descriptor.push(`NF-e ${draft.nfe.number}`);
            if (draft.nfe?.serie) descriptor.push(`Série ${draft.nfe.serie}`);
            if (supplier.name) descriptor.push(supplier.name);
            const suffix = descriptor.length ? ` (${descriptor.join(' · ')})` : '';
            pageDescription.textContent = `Revise os dados preenchidos automaticamente a partir do XML autorizado${suffix}.`;
        }

        if (skuInput) {
            skuInput.disabled = true;
            skuInput.classList.add('bg-gray-100', 'cursor-not-allowed');
            skuInput.placeholder = 'Gerado automaticamente após salvar';
            skuInput.value = '';
        }

        if (nameInput) {
            nameInput.value = item.description || '';
        }
        applyInferredSpecificationCheckboxesFromName(item.description || '');
        applySupplierImportRulesFromDraft(item.description || '', draft);

        const primaryBarcodeCandidate = Array.isArray(item.barcodeCandidates)
            ? item.barcodeCandidates.find((code) => typeof code === 'string' && code.trim())
            : null;
        const sanitizeDraftBarcode = (value) => {
            if (typeof value !== 'string') return '';
            const trimmed = value.trim();
            if (!trimmed) return '';
            return /sem\s*gtin/i.test(trimmed) ? '' : trimmed;
        };
        if (barcodeInput) {
            const candidateValue = sanitizeDraftBarcode(primaryBarcodeCandidate || '');
            const displayValue = sanitizeDraftBarcode(item.barcodeDisplay || '');
            barcodeInput.value = candidateValue || displayValue;
        }

        if (detailedDescriptionInput) {
            const lines = [];
            if (item.description) lines.push(item.description);
            const fiscalInfo = [];
            if (item.cfop) fiscalInfo.push(`CFOP ${item.cfop}`);
            if (item.ncm) fiscalInfo.push(`NCM ${item.ncm}`);
            if (fiscalInfo.length) lines.push(fiscalInfo.join(' · '));
            if (draft.accessKey) lines.push(`Origem: XML NF-e ${draft.accessKey}`);
            detailedDescriptionInput.value = lines.join('\n');
        }

        if (unitSelect) {
            const unitValue = item.unit || item.unitTrib || '';
            if (unitValue) {
                unitSelect.value = unitValue;
                lastSelectedProductUnit = getSelectedProductUnit();
            }
        }

        const referenciaInput = form.querySelector('#referencia');
        if (referenciaInput) {
            referenciaInput.value = item.supplierCode || '';
        }

        const ncmInput = form.querySelector('#ncm');
        if (ncmInput) {
            ncmInput.value = item.ncm || '';
        }

        const parsedUnitPrice = Number(item.unitPrice);
        if (costInput) {
            costInput.value = Number.isFinite(parsedUnitPrice) && parsedUnitPrice >= 0 ? parsedUnitPrice : '';
        }
        if (saleInput) {
            saleInput.value = Number.isFinite(parsedUnitPrice) && parsedUnitPrice >= 0 ? parsedUnitPrice : '';
        }
        updateMarkupFromValues();

        if (supplierNameInput) supplierNameInput.value = supplier.name || '';
        if (supplierProductNameInput) supplierProductNameInput.value = item.description || '';
        if (supplierProductCodeInput) supplierProductCodeInput.value = item.supplierCode || '';
        if (supplierEntryUnitSelect) {
            const unitValue = item.unit || item.unitTrib || '';
            supplierEntryUnitSelect.value = unitValue || '';
        }
        if (supplierCalcTypeSelect) supplierCalcTypeSelect.value = '';
        if (supplierCalcValueInput) {
            const conversion = Number(item.conversion);
            const prefilledFactor = Number.isFinite(extractedPackaging.factor) && extractedPackaging.factor > 0
                ? extractedPackaging.factor
                : Number.isFinite(conversion) && conversion > 0
                    ? conversion
                    : null;
            supplierCalcValueInput.value = Number.isFinite(prefilledFactor) ? prefilledFactor : '';
        }

        const pesoInput = form.querySelector('#peso');
        if (pesoInput) {
            const prefilledWeight = Number.isFinite(extractedPackaging.weightKg) && extractedPackaging.weightKg > 0
                ? extractedPackaging.weightKg
                : null;
            pesoInput.value = Number.isFinite(prefilledWeight) ? prefilledWeight : '';
        }

        applyDefaultIatAndProductType();

        supplierEntries = [];
        if (supplier.name) {
            supplierEntries.push({
                fornecedor: supplier.name,
                fornecedorId: supplier.id || null,
                documentoFornecedor: supplier.document || '',
                nomeProdutoFornecedor: item.description || '',
                codigoProduto: item.supplierCode || '',
                unidadeEntrada: item.unit || item.unitTrib || '',
                tipoCalculo: '',
                valorCalculo: Number.isFinite(extractedPackaging.factor) && extractedPackaging.factor > 0
                    ? extractedPackaging.factor
                    : Number.isFinite(item.conversion) && item.conversion > 0
                        ? item.conversion
                        : null,
            });
        }
        renderSupplierEntries();
        resetSupplierForm();

        const dataCadastroInput = form.querySelector('#data-cadastro');
        if (dataCadastroInput) {
            const normalizedDate = normalizeDateToInputValue(draft.nfe?.emissionDate || '');
            if (normalizedDate) {
                dataCadastroInput.value = normalizedDate;
            }
        }

        const dataVigenciaInput = form.querySelector('#data-vigencia');
        if (dataVigenciaInput) {
            dataVigenciaInput.value = getTodayDateString();
        }

        if (fiscalInputs.cfop?.nfe?.interno) {
            setInputValue(fiscalInputs.cfop.nfe.interno, item.cfop || '');
        }
        if (fiscalInputs.cst) {
            setInputValue(fiscalInputs.cst, item.cst || '');
        }
        if (fiscalInputs.pis?.aliquota) {
            const pisRate = Number(item.pisRate);
            setInputValue(fiscalInputs.pis.aliquota, Number.isFinite(pisRate) ? pisRate : '');
        }
        if (fiscalInputs.cofins?.aliquota) {
            const cofinsRate = Number(item.cofinsRate);
            setInputValue(fiscalInputs.cofins.aliquota, Number.isFinite(cofinsRate) ? cofinsRate : '');
        }
        if (fiscalInputs.ipi?.aliquota) {
            const ipiRate = Number(item.ipiRate);
            setInputValue(fiscalInputs.ipi.aliquota, Number.isFinite(ipiRate) ? ipiRate : '');
        }
        if (fiscalInputs.ipi?.cst) {
            setInputValue(fiscalInputs.ipi.cst, item.ipiCst || '');
        }

        return true;
    };

    // --- FUNCOES DE LOGICA ---
    const renderCategoryTags = (categories) => {
        categoryTagsContainer.innerHTML = '';
        if (categories.length === 0) {
            categoryTagsContainer.innerHTML = `<span class="text-sm text-gray-500">Nenhuma categoria associada.</span>`;
            return;
        }
        categories.forEach(cat => {
            const tag = document.createElement('span');
            tag.className = "inline-flex items-center bg-gray-200 text-gray-700 text-xs font-medium px-2 py-1 rounded-full";
            tag.textContent = cat.nome;
            categoryTagsContainer.appendChild(tag);
        });
    };

    const normalizeCategorySearchTerm = (value = '') => String(value || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();

    const categoryMatchesSearch = (name, normalizedTerm) => {
        if (!normalizedTerm) return true;
        return normalizeCategorySearchTerm(name).includes(normalizedTerm);
    };

    const filterCategoryTreeBySearch = (categories, normalizedTerm) => {
        if (!Array.isArray(categories) || !categories.length) return [];
        if (!normalizedTerm) return categories;

        const walk = (nodes) => nodes
            .map((node) => {
                const children = Array.isArray(node?.children) ? node.children : [];
                const selfMatch = categoryMatchesSearch(node?.nome || '', normalizedTerm);
                if (selfMatch) {
                    // Mantém todos os filhos quando o próprio grupo corresponde ao termo.
                    return { ...node, children };
                }
                const filteredChildren = walk(children);
                if (filteredChildren.length) {
                    // Mantém o caminho pai -> filho quando só o descendente corresponde.
                    return { ...node, children: filteredChildren };
                }
                return null;
            })
            .filter(Boolean);

        return walk(categories);
    };

    const collectSelectedCategoryIdsFromTree = () => {
        if (!categoryTreeContainer) return [];
        return Array.from(categoryTreeContainer.querySelectorAll('input[type="checkbox"]:checked'))
            .map((input) => input.value)
            .filter(Boolean);
    };

    const populateCategoryTree = (categories, selectedIds, options = {}) => {
        const selectedSet = new Set((Array.isArray(selectedIds) ? selectedIds : []).map((id) => String(id)));
        const normalizedTerm = normalizeCategorySearchTerm(options.searchTerm || '');
        const filteredCategories = filterCategoryTreeBySearch(categories, normalizedTerm);

        const createList = (categories, depth = 0) => {
            const ul = document.createElement('ul');
            if (depth > 0) ul.className = 'pl-5';
            
            categories.forEach(cat => {
                const li = document.createElement('li');
                li.className = 'mb-2';
                
                const label = document.createElement('label');
                label.className = 'inline-flex items-center space-x-2';
                
                const checkbox = document.createElement('input');
                checkbox.type = 'checkbox';
                checkbox.value = cat._id;
                checkbox.checked = selectedSet.has(String(cat._id));
                
                const span = document.createElement('span');
                span.textContent = cat.nome;
                
                label.appendChild(checkbox);
                label.appendChild(span);
                li.appendChild(label);

                if (cat.children && cat.children.length > 0) {
                    li.appendChild(createList(cat.children, depth + 1));
                }

                ul.appendChild(li);
            });
            return ul;
        };
        categoryTreeContainer.innerHTML = '';
        if (!filteredCategories.length) {
            categoryTreeContainer.innerHTML = '<p class="text-xs text-gray-500">Nenhuma categoria encontrada para o termo informado.</p>';
            return;
        }
        categoryTreeContainer.appendChild(createList(filteredCategories));
    };

    const prepareFormForCreation = () => {
        hasPendingChanges = false;
        loadedInventory = null;
        loadedFraction = null;
        productLoadSequence += 1;
        setSaveStatus('Novo produto: preencha os dados e use Cadastrar.');
        duplicateCheckInProgress = false;
        currentProductSnapshot = null;
        form?.reset();
        pageTitle.textContent = 'Cadastrar Produto';
        if (pageDescription) {
            pageDescription.textContent = 'Preencha os dados do novo produto abaixo.';
        }

        makeFieldEditable(skuInput);
        makeFieldEditable(nameInput);
        makeFieldEditable(barcodeInput);
        hideDeleteButton();

        updatePersistedProductEditState({ productId: null });

        if (skuInput) skuInput.value = '';
        if (nameInput) nameInput.value = '';
        if (barcodeInput) barcodeInput.value = '';
        setProductBarcodeList([]);
        if (detailedDescriptionInput) detailedDescriptionInput.value = '';
        if (imageUploadInput) imageUploadInput.value = '';
        const promoPriceInput = form?.querySelector('#promo-preco');
        if (promoPriceInput) {
            promoPriceInput.value = '';
        }

        productCategories = [];
        renderCategoryTags([]);

        supplierEntries = [];
        renderSupplierEntries();
        resetSupplierForm();

        fiscalByCompany = new Map();
        fiscalByCompany.set(FISCAL_GENERAL_KEY, getDefaultFiscalSnapshot());
        activeFiscalCompanyKey = FISCAL_GENERAL_KEY;
        fiscalRuleSelectionByStore.clear();
        populateFiscalCompanySelect(FISCAL_GENERAL_KEY);
        populateFiscalFields(fiscalByCompany.get(FISCAL_GENERAL_KEY));
        updateFiscalCompanySummary();
        loadFiscalRulesForCompany(activeFiscalCompanyKey);

        depositStockMap.clear();
        renderDepositStockRows();
        updateDepositTotalDisplay();
        lastSelectedProductUnit = getSelectedProductUnit();

        currentImages = [];
        hideImageOrderStatus();
        if (existingImagesGrid) {
            existingImagesGrid.innerHTML = '<p class="text-sm text-gray-500">Nenhuma imagem cadastrada até o momento.</p>';
        }

        if (fractionChildCreateUnitSelect) {
            fractionChildCreateUnitSelect.value = '';
        }
        if (fractionChildCreateDescriptionInput) {
            fractionChildCreateDescriptionInput.value = '';
        }
        if (fractionChildCreateBarcodeInput) {
            fractionChildCreateBarcodeInput.value = '';
        }

        document.querySelectorAll('input[name="spec-idade"], input[name="spec-pet"], input[name="spec-porte"], input[name="spec-tipo"], input[name="spec-castracao"]').forEach((input) => {
            if (input instanceof HTMLInputElement) {
                input.checked = false;
            }
        });

        if (hideOnSiteCheckbox) {
            hideOnSiteCheckbox.checked = true;
        }
        if (sendToIfoodCheckbox) {
            sendToIfoodCheckbox.checked = false;
        }

        if (vigenciaInput) {
            vigenciaInput.value = getTodayDateString();
        }

        applyDefaultIatAndProductType();

        updateMarkupFromValues();
        setSubmitButtonIdleText();
        resetPriceHistoryState(null);
        if (priceHistoryModal?.dataset?.modalOpen === 'true') {
            fetchPriceHistoryEntries();
        }
    };

    const fetchProductSummaryByIdentifier = async (identifierType, identifierValue) => {
        const params = new URLSearchParams();
        params.set(identifierType, identifierValue);
        const response = await fetch(`${API_CONFIG.BASE_URL}/products/check-unique?${params.toString()}`);
        if (!response.ok) {
            throw new Error('Não foi possível verificar o produto informado.');
        }
        const payload = await response.json();
        if (!payload?.exists || !payload?.product) {
            return null;
        }
        return payload.product;
    };

    const loadProductForEditing = async (targetProductId) => {
        if (!allowDiscardChanges()) return;
        const sequence = ++productLoadSequence;
        if (!targetProductId) {
            throw new Error('Produto não informado.');
        }
        loadingProduct = true;
        form.inert = true;
        submitButton.disabled = true;
        try {
            const productResponse = await fetch(`${API_CONFIG.BASE_URL}/products/${targetProductId}`);
            if (!productResponse.ok) throw new Error('Não foi possível carregar o produto selecionado.');
            const productPayload = await productResponse.json();
            if (sequence !== productLoadSequence || savingProduct) return;
            populateForm(productPayload);
        } finally {
            loadingProduct = false;
            form.inert = false;
            submitButton.disabled = false;
        }
    };

    const handleDuplicateIdentifier = (identifierType) => async () => {
        if (duplicateCheckInProgress) return;

        const inputRef = identifierType === 'cod' ? skuInput : barcodeInput;
        const rawValue = inputRef?.value ?? '';
        const trimmedValue = rawValue.trim();
        if (!trimmedValue) return;

        duplicateCheckInProgress = true;

        try {
            const productSummary = await fetchProductSummaryByIdentifier(identifierType, trimmedValue);
            if (!productSummary) {
                if (identifierType === 'cod') {
                    if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
                        window.showToast('Produto não foi encontrado.', 'warning', 4000);
                    }
                    if (inputRef) {
                        inputRef.value = '';
                        inputRef.focus();
                    }
                }
                return;
            }

            const currentProductId = productId ? String(productId) : null;
            const duplicateProductId = productSummary?._id ? String(productSummary._id) : null;
            if (currentProductId && duplicateProductId && currentProductId === duplicateProductId) {
                return;
            }

            await showModal({
                title: 'Produto já cadastrado',
                message: `O produto "${productSummary.nome}" já está cadastrado. Deseja visualizá-lo?`,
                confirmText: 'Sim',
                cancelText: 'Não',
                onConfirm: async () => {
                    try {
                        await loadProductForEditing(productSummary._id);
                    } catch (error) {
                        console.error('Falha ao carregar produto existente:', error);
                        showModal({ title: 'Erro', message: error.message || 'Não foi possível carregar o produto selecionado.', confirmText: 'Entendi' });
                    }
                },
                onCancel: () => {
                    // Cancelar a consulta não deve apagar o produto em edição.
                },
            });
        } catch (error) {
            console.error('Erro ao verificar duplicidade de produto:', error);
            showModal({ title: 'Erro', message: error.message || 'Não foi possível verificar o produto informado.', confirmText: 'Entendi' });
        } finally {
            duplicateCheckInProgress = false;
        }
    };

    const populateForm = (product) => {
        loadedInventory = null;
        loadedFraction = null;
        hasPendingChanges = false;
        setSaveStatus('Produto carregado. Use Salvar para confirmar alterações.');
        duplicateCheckInProgress = false;
        makeFieldEditable(skuInput);
        makeFieldEditable(nameInput);
        makeFieldEditable(barcodeInput);
        setSubmitButtonIdleText();
        showDeleteButton();
        currentProductSnapshot = cloneDeep(product);
        const resolvedProductId = product?._id || product?.id;
        if (resolvedProductId) {
            productId = String(resolvedProductId);
            isEditMode = true;
            updatePersistedProductEditState({ productId });
            try {
                const currentUrl = new URL(window.location.href);
                currentUrl.searchParams.set('id', productId);
                window.history.replaceState({}, '', currentUrl.toString());
            } catch (error) {
                console.warn('Não foi possível registrar o produto atual na URL.', error);
            }
        }
        resetPriceHistoryState(productId, { preserveUserState: true });
        if (priceHistoryModal?.dataset?.modalOpen === 'true') {
            fetchPriceHistoryEntries();
        }
        pageTitle.textContent = `Editar Produto: ${product.nome}`;
        if (pageDescription) {
            pageDescription.textContent = 'Altere os dados do produto abaixo.';
        }
        form.querySelector('#nome').value = product.nome || '';
        form.querySelector('#marca').value = product.marca || '';
        form.querySelector('#cod').value = product.cod || '';
        form.querySelector('#codbarras').value = product.codbarras || '';
        form.querySelector('#descricao').value = product.descricao || '';
        setInputValue(inactiveCheckbox, product.inativo);
        setInputValue(semGtinCheckbox, product.semGtin);
        setInputValue(
            hideOnSiteCheckbox,
            product.naoMostrarNoSite !== undefined ? product.naoMostrarNoSite : true,
        );
        setInputValue(
            sendToIfoodCheckbox,
            product.enviarParaIfood !== undefined ? product.enviarParaIfood : false,
        );
        if (unitSelect) {
            unitSelect.value = product.unidade || '';
            lastSelectedProductUnit = getSelectedProductUnit();
        }
        if (fractionChildCreateUnitSelect) {
            fractionChildCreateUnitSelect.value = product.unidade || '';
        }
        if (form.querySelector('#referencia')) {
            form.querySelector('#referencia').value = product.referencia || '';
        }
        const dataCadastroInput = form.querySelector('#data-cadastro');
        if (dataCadastroInput) {
            const normalizedDate = normalizeDateToInputValue(product.dataCadastro || product.createdAt || '');
            dataCadastroInput.value = normalizedDate;
        }
        const dataVigenciaInput = form.querySelector('#data-vigencia');
        if (dataVigenciaInput) {
            const normalizedVigencia = normalizeDateToInputValue(
                product.dataVigencia
                || product.vigencia
                || product.dataAtualizacao
                || product.updatedAt
                || ''
            );
            dataVigenciaInput.value = normalizedVigencia || getTodayDateString();
        }
        const pesoInput = form.querySelector('#peso');
        if (pesoInput) {
            const pesoValue = Number(product.peso);
            pesoInput.value = Number.isFinite(pesoValue) ? pesoValue : '';
        }
        const iatSelect = form.querySelector('#iat');
        if (iatSelect) {
            iatSelect.value = product.iat || '';
        }
        const tipoProdutoSelect = form.querySelector('#tipo-produto');
        if (tipoProdutoSelect) {
            tipoProdutoSelect.value = product.tipoProduto || '';
        }
        const ncmInput = form.querySelector('#ncm');
        if (ncmInput) {
            ncmInput.value = product.ncm || '';
        }

        const preferredCompanyKey = fiscalCompanySelect?.value || activeFiscalCompanyKey || FISCAL_GENERAL_KEY;
        fiscalByCompany = new Map();
        fiscalByCompany.set(FISCAL_GENERAL_KEY, cloneFiscalObject(product.fiscal || {}));
        fiscalRuleSelectionByStore.clear();
        if (product.fiscalPorEmpresa && typeof product.fiscalPorEmpresa === 'object') {
            Object.entries(product.fiscalPorEmpresa).forEach(([storeId, fiscalData]) => {
                fiscalByCompany.set(storeId, cloneFiscalObject(fiscalData || {}));
                if (!storeNameMap.has(storeId)) {
                    storeNameMap.set(storeId, `Empresa não encontrada (${storeId})`);
                }
            });
        }

        populateFiscalCompanySelect(preferredCompanyKey);
        const activeFiscalData = fiscalByCompany.get(activeFiscalCompanyKey) || getDefaultFiscalSnapshot();
        populateFiscalFields(activeFiscalData);
        updateFiscalCompanySummary();
        loadFiscalRulesForCompany(activeFiscalCompanyKey);
        supplierEntries = Array.isArray(product.fornecedores)
            ? product.fornecedores.map((item) => ({
                fornecedor: item.fornecedor || '',
                fornecedorId: item.fornecedorId || item.supplierId || null,
                documentoFornecedor: item.documentoFornecedor || item.cnpjFornecedor || item.cnpj || '',
                nomeProdutoFornecedor: item.nomeProdutoFornecedor || '',
                codigoProduto: item.codigoProduto || item.codigo || '',
                unidadeEntrada: item.unidadeEntrada || item.unidade || '',
                tipoCalculo: item.tipoCalculo || '',
                valorCalculo: Number.isFinite(Number(item.valorCalculo)) ? Number(item.valorCalculo) : null,
            }))
            : [];
        renderSupplierEntries();
        resetSupplierForm();
        applyDepositsFromProduct(product);
        setProductBarcodeList([
            product.codbarras,
            ...(Array.isArray(product.codigosComplementares) ? product.codigosComplementares : []),
        ]);
        const custoNumber = Number(product.custo);
        const vendaNumber = Number(product.venda);
        const promoPriceInput = form.querySelector('#promo-preco');
        const promoPriceNumber = Number(product.precoClube);
        form.querySelector('#custo').value = Number.isFinite(custoNumber) ? custoNumber.toFixed(2) : '';
        form.querySelector('#venda').value = Number.isFinite(vendaNumber) ? vendaNumber.toFixed(2) : '';
        if (promoPriceInput) {
            promoPriceInput.value = product.precoClube != null && Number.isFinite(promoPriceNumber) ? promoPriceNumber.toFixed(2) : '';
        }
        form.querySelector('#promo-inicio').value = normalizeDateToInputValue(product.promocao?.periodoInicio || '');
        form.querySelector('#promo-validade').value = normalizeDateToInputValue(product.promocao?.periodoFim || '');
        if (markupInput) {
            const cost = parseFloat(costInput?.value || '0');
            const sale = parseFloat(saleInput?.value || '0');
            if (Number.isFinite(cost) && cost > 0 && Number.isFinite(sale)) {
                const markup = ((sale - cost) / cost) * 100;
                markupInput.value = Number.isFinite(markup) ? markup.toFixed(2) : '';
            } else {
                markupInput.value = '';
            }
        }

        const categoriasAtuais = Array.isArray(product.categorias) ? product.categorias : [];
        productCategories = categoriasAtuais.map(cat => cat._id);
        renderCategoryTags(categoriasAtuais);

        const imagens = Array.isArray(product.imagens)
            ? product.imagens
                .map((url) => (typeof url === 'string' ? url.trim() : ''))
                .filter(Boolean)
            : [];
        currentImages = imagens;
        renderExistingImages();

        if (fractionedCheckbox) {
            const fractionalConfig = product?.fracionado || {};
            fractionedCheckbox.checked = Boolean(fractionalConfig.ativo);
            const items = Array.isArray(fractionalConfig.itens) ? fractionalConfig.itens : [];
            fractionalChildren = items
                .map((entry) => {
                    const rawProduct = entry?.produto;
                    const productKey = rawProduct?._id || rawProduct?.id || entry?.produto || entry?.productId || '';
                    if (!productKey) return null;
                    const costReference = Number(rawProduct?.custo ?? entry?.custoCalculado ?? entry?.custoReferencia);
                    const stockReference = Number(rawProduct?.stock ?? entry?.estoqueAtualFilho ?? entry?.estoqueGerado);
                    return {
                        productId: String(productKey),
                        nome: rawProduct?.nome || entry?.nome || '',
                        cod: rawProduct?.cod || '',
                        unidade: rawProduct?.unidade || '',
                        custo: Number.isFinite(costReference) ? costReference : 0,
                        stock: Number.isFinite(stockReference) ? stockReference : 0,
                        quantidadeOrigem: Number(entry?.quantidadeOrigem) > 0 ? Number(entry.quantidadeOrigem) : 1,
                        quantidadeFracionada: Number(entry?.quantidadeFracionada) > 0 ? Number(entry.quantidadeFracionada) : 1,
                    };
                })
                .filter(Boolean);
        } else {
            fractionalChildren = [];
        }
        renderFractionChildren();
        ensureFractionalTabVisibility();
        toggleFractionalCostLock();
        renderDepositStockRows();
        updateFractionalSummary();

        // --- Especificações ---
        const espec = product.especificacoes || {};
        const normalizeSpecList = (value) => {
            if (Array.isArray(value)) {
                return value.map((item) => String(item || '').trim()).filter(Boolean);
            }
            if (typeof value === 'string' && value.trim()) {
                return [value.trim()];
            }
            return [];
        };
        // Idade
        document.querySelectorAll('input[name="spec-idade"]').forEach(cb => {
            cb.checked = Array.isArray(espec.idade) ? espec.idade.includes(cb.value) : false;
        });
        // Tipo (usa especificacoes.tipo e fallback legado em especificacoes.pet)
        const selectedTypes = normalizeSpecList(espec.tipo);
        if (selectedTypes.length === 0) {
            selectedTypes.push(...normalizeSpecList(espec.pet));
        }
        document.querySelectorAll('input[name="spec-tipo"]').forEach(cb => {
            cb.checked = selectedTypes.includes(cb.value);
        });
        // Castrado
        const selectedCastracoes = normalizeSpecList(espec.castracao);
        document.querySelectorAll('input[name="spec-castracao"]').forEach(cb => {
            cb.checked = selectedCastracoes.includes(cb.value);
        });
        // Porte Raça
        document.querySelectorAll('input[name="spec-porte"]').forEach(cb => {
            cb.checked = Array.isArray(espec.porteRaca) ? espec.porteRaca.includes(cb.value) : false;
        });
        // Apresentação
        const apInput = document.getElementById('spec-apresentacao');
        if (apInput) apInput.value = espec.apresentacao || '';
        updateMarkupFromValues();
        const loadedPayload = buildProductUpdatePayload().updateData;
        loadedInventory = JSON.stringify({ stock: loadedPayload.stock, estoques: loadedPayload.estoques });
        loadedFraction = JSON.stringify(loadedPayload.fracionado);
    };

    const getBrandFromCategories = (selectedCategoryObjects) => {
        if (!selectedCategoryObjects?.length || !allFlatCategories?.length) return '';
        const categoryMap = new Map(allFlatCategories.map(cat => [cat._id.toString(), cat]));
        for (const selectedCat of selectedCategoryObjects) {
            let current = selectedCat;
            while (current && current.parent) {
                const parent = categoryMap.get(current.parent.toString());
                if (parent && parent.nome === 'Marcas') {
                    return selectedCat.nome;
                }
                current = parent;
            }
        }
        return '';
    };

    const initializePage = async () => {
        loadingProduct = true;
        form.inert = true;
        submitButton.disabled = true;
        try {
            const token = getAuthToken();
            const fetchers = [
                fetch(`${API_CONFIG.BASE_URL}/categories/hierarchical`),
                fetch(`${API_CONFIG.BASE_URL}/categories`),
                fetch(`${API_CONFIG.BASE_URL}/deposits`),
                fetch(`${API_CONFIG.BASE_URL}/stores/allowed`, {
                    headers: token ? { Authorization: `Bearer ${token}` } : {},
                }),
            ];

            let productPromise = null;
            if (isEditMode && productId) {
                productPromise = fetch(`${API_CONFIG.BASE_URL}/products/${productId}`);
                fetchers.unshift(productPromise);
            }

            const responses = await Promise.all(fetchers);

            let index = 0;
            let productResponse = null;
            if (isEditMode && productId) {
                productResponse = responses[index++];
            }

            const hierarchicalRes = responses[index++];
            const flatRes = responses[index++];
            const depositsRes = responses[index++];
            const storesRes = responses[index++];

            if (isEditMode && productId && productResponse?.status === 404) {
                console.warn('Produto não encontrado. A página será aberta para cadastro de um novo item.');
                isEditMode = false;
                productId = null;
                productResponse = null;
            }

            const hasErrored =
                !hierarchicalRes.ok ||
                !flatRes.ok ||
                !depositsRes.ok ||
                !storesRes.ok ||
                (isEditMode && productId && !productResponse?.ok);

            if (hasErrored) {
                throw new Error('Falha ao carregar os dados iniciais da página.');
            }

            allHierarchicalCategories = await hierarchicalRes.json();
            allFlatCategories = await flatRes.json();
            const depositsPayload = await depositsRes.json();
            allDeposits = Array.isArray(depositsPayload?.deposits)
                ? depositsPayload.deposits
                : Array.isArray(depositsPayload)
                    ? depositsPayload
                    : [];
            const storesPayload = await storesRes.json();
            storesList = Array.isArray(storesPayload?.stores)
                ? storesPayload.stores
                : Array.isArray(storesPayload)
                    ? storesPayload
                    : [];
            storeNameMap = new Map(storesList.map((store) => [store._id, getStoreDisplayName(store)]));

            if (isEditMode && productId && productResponse) {
                const product = await productResponse.json();
                populateForm(product);
            } else {
                prepareFormForCreation();
                applyNfeDraftIfAvailable();
            }

            ensureFiscalRulesTable();
            populateCategoryTree(allHierarchicalCategories, productCategories);
            loadingProduct = false;
            form.inert = false;
            submitButton.disabled = false;

        } catch (error) {
            setSaveStatus('Carregamento incompleto. Recarregue a tela antes de editar.', 'error');
            console.error('Erro ao inicializar a página:', error);
            showModal({ title: 'Erro', message: error.message, confirmText: 'Voltar', onConfirm: () => window.location.href = 'admin-produtos.html' });
        }

    };
    
    // --- EVENT LISTENERS ---
    fiscalCompanySelect?.addEventListener('change', () => {
        persistActiveFiscalData();
        const selectedKey = fiscalCompanySelect.value || FISCAL_GENERAL_KEY;
        activeFiscalCompanyKey = isKnownCompanyKey(selectedKey) ? selectedKey : FISCAL_GENERAL_KEY;
        if (!storeNameMap.has(activeFiscalCompanyKey) && activeFiscalCompanyKey !== FISCAL_GENERAL_KEY) {
            storeNameMap.set(activeFiscalCompanyKey, `Empresa não encontrada (${activeFiscalCompanyKey})`);
        }
        const nextFiscalData = fiscalByCompany.get(activeFiscalCompanyKey) || getDefaultFiscalSnapshot();
        populateFiscalFields(nextFiscalData);
        updateFiscalCompanySummary();
        loadFiscalRulesForCompany(activeFiscalCompanyKey);
    });

    [fiscalInputs.statusNfe, fiscalInputs.statusNfce].forEach((statusInput) => {
        statusInput?.addEventListener('change', () => {
            persistActiveFiscalData();
            updateFiscalCompanySummary();
        });
    });

    fiscalRuleSelect?.addEventListener('change', () => {
        applySelectedRuleToActiveCompany();
    });

    const refreshCategoryTreeWithSearch = (term = '') => {
        const currentSelectedIds = collectSelectedCategoryIdsFromTree();
        const selectedIds = currentSelectedIds.length ? currentSelectedIds : productCategories;
        populateCategoryTree(allHierarchicalCategories, selectedIds, { searchTerm: term });
    };

    addCategoryBtn.addEventListener('click', () => {
        if (categorySearchInput) {
            categorySearchInput.value = '';
        }
        populateCategoryTree(allHierarchicalCategories, productCategories, { searchTerm: '' });
        categoryModal.classList.remove('hidden');
    });
    cancelCategoryModalBtn.addEventListener('click', () => categoryModal.classList.add('hidden'));
    closeCategoryModalBtn.addEventListener('click', () => categoryModal.classList.add('hidden'));

    categorySearchInput?.addEventListener('input', () => {
        refreshCategoryTreeWithSearch(categorySearchInput.value || '');
    });

    const debounceSupplierSuggestions = (value, allowEmpty) => {
        if (supplierSearchDebounce) {
            clearTimeout(supplierSearchDebounce);
        }
        supplierSearchDebounce = window.setTimeout(() => {
            requestSupplierSuggestions(value, { allowEmpty });
        }, 180);
    };

    const handleSupplierInputEvent = () => {
        if (!supplierNameInput) return;
        delete supplierNameInput.dataset.selectedSupplierId;
        delete supplierNameInput.dataset.selectedSupplierDocument;
        debounceSupplierSuggestions(supplierNameInput.value || '', false);
    };

    const handleAddSupplier = () => {
        const fornecedor = supplierNameInput?.value.trim();
        const nomeProdutoFornecedor = supplierProductNameInput?.value.trim();
        const codigoProduto = supplierProductCodeInput?.value.trim();
        const unidadeEntrada = supplierEntryUnitSelect?.value;
        const tipoCalculo = supplierCalcTypeSelect?.value;
        const valorCalculoRaw = supplierCalcValueInput?.value.trim();

        const fornecedorId = supplierNameInput?.dataset?.selectedSupplierId || null;
        const documentoFornecedor = supplierNameInput?.dataset?.selectedSupplierDocument || '';

        if (!fornecedor) {
            alert('Informe o nome do fornecedor.');
            return;
        }
        if (!unidadeEntrada) {
            alert('Selecione a unidade de entrada.');
            return;
        }
        if (!tipoCalculo) {
            alert('Selecione o tipo de cálculo.');
            return;
        }

        let valorCalculo = null;
        if (valorCalculoRaw) {
            const parsed = Number(valorCalculoRaw);
            if (!Number.isFinite(parsed)) {
                alert('Informe um valor de cálculo válido.');
                return;
            }
            valorCalculo = parsed;
        }

        supplierEntries.push({
            fornecedor,
            fornecedorId,
            documentoFornecedor,
            nomeProdutoFornecedor,
            codigoProduto,
            unidadeEntrada,
            tipoCalculo,
            valorCalculo,
        });
        renderSupplierEntries();
        resetSupplierForm();
        markProductAsModified();
    };

    supplierNameInput?.addEventListener('input', handleSupplierInputEvent);
    supplierNameInput?.addEventListener('focus', () => {
        if (!supplierNameInput) return;
        debounceSupplierSuggestions(supplierNameInput.value || '', true);
    });
    supplierNameInput?.addEventListener('keydown', (event) => {
        if (event.key === 'ArrowDown') {
            const firstOption = supplierSuggestionsContainer?.querySelector('[data-supplier-index="0"]');
            if (firstOption instanceof HTMLElement) {
                event.preventDefault();
                firstOption.focus();
            }
        } else if (event.key === 'Escape') {
            hideSupplierSuggestions();
        }
    });
    supplierNameInput?.addEventListener('blur', () => {
        window.setTimeout(() => {
            const active = document.activeElement;
            if (supplierSuggestionsContainer && supplierSuggestionsContainer.contains(active)) {
                return;
            }
            hideSupplierSuggestions();
        }, 120);
    });

    supplierSuggestionsContainer?.addEventListener('focusout', () => {
        window.setTimeout(() => {
            const active = document.activeElement;
            if (supplierSuggestionsContainer &&
                supplierSuggestionsContainer.contains(active)) {
                return;
            }
            if (active === supplierNameInput) return;
            hideSupplierSuggestions();
        }, 120);
    });

    document.addEventListener('click', (event) => {
        if (!supplierSuggestionsContainer || !supplierNameInput) return;
        const target = event.target;
        if (!(target instanceof Node)) return;
        if (supplierSuggestionsContainer.contains(target) || target === supplierNameInput) {
            return;
        }
        hideSupplierSuggestions();
    });

    document.addEventListener('click', (event) => {
        if (!fiscalRulesTableControls.activeDropdown) return;
        const target = event.target;
        if (target instanceof Node && fiscalRulesTableControls.activeDropdown.contains(target)) {
            return;
        }
        closeFiscalRuleFilterDropdown();
    });

    priceHistorySearchInput?.addEventListener('input', () => {
        priceHistoryFilters.search = priceHistorySearchInput.value || '';
        renderPriceHistoryTable();
    });

    priceHistoryFieldFilter?.addEventListener('change', () => {
        priceHistoryFilters.campo = priceHistoryFieldFilter.value || 'all';
        renderPriceHistoryTable();
    });

    priceHistoryScreenFilter?.addEventListener('change', () => {
        priceHistoryFilters.tela = priceHistoryScreenFilter.value || 'all';
        renderPriceHistoryTable();
    });

    priceHistoryAuthorFilter?.addEventListener('change', () => {
        priceHistoryFilters.autor = priceHistoryAuthorFilter.value || 'all';
        renderPriceHistoryTable();
    });

    priceHistoryButton?.addEventListener('click', () => {
        openPriceHistoryModal();
    });

    priceHistoryModalCloseButtons.forEach((button) => {
        button.addEventListener('click', () => closePriceHistoryModal());
    });

    priceHistoryModal?.addEventListener('click', (event) => {
        const target = event.target;
        if (!(target instanceof HTMLElement)) return;
        if (target === priceHistoryModal || target.hasAttribute('data-close-price-history-modal')) {
            closePriceHistoryModal();
        }
    });

    productSearchCloseButtons.forEach((button) => {
        button.addEventListener('click', () => closeProductSearchModal());
    });

    productSearchModal?.addEventListener('click', (event) => {
        const target = event.target;
        if (!(target instanceof HTMLElement)) return;
        if (target.hasAttribute('data-close-product-search-modal')) {
            closeProductSearchModal();
        }
    });

    productSearchResultsBody?.addEventListener('click', async (event) => {
        const target = event.target;
        if (!(target instanceof HTMLElement)) return;
        const row = target.closest('tr[data-product-selectable="true"]');
        if (!row) return;
        event.preventDefault();
        await selectProductFromSearchRow(row);
    });

    productSearchResultsBody?.addEventListener('keydown', async (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        const target = event.target;
        if (!(target instanceof HTMLElement)) return;
        const row = target.closest('tr[data-product-selectable="true"]');
        if (!row) return;
        event.preventDefault();
        await selectProductFromSearchRow(row);
    });

    setupProductSearchTableControls();

    if (productSearchResultsBody) {
        resetProductSearchResults();
    }

    productSearchInput?.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
            event.preventDefault();
            fetchProductSearchResults(productSearchInput.value || '');
        }
    });

    productSearchButton?.addEventListener('click', () => {
        fetchProductSearchResults(productSearchInput?.value || '');
    });

    skuInput?.addEventListener('keydown', handleSkuKeydownForProductSearch);
    skuInput?.addEventListener('input', handleSkuInputForProductSearch);

    document.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape') return;
        let handled = false;
        if (priceHistoryModal && !priceHistoryModal.classList.contains('hidden')) {
            closePriceHistoryModal();
            handled = true;
        }
        if (isProductSearchModalOpen()) {
            closeProductSearchModal();
            handled = true;
        }
        if (handled) {
            event.preventDefault();
        }
    });

    addSupplierBtn?.addEventListener('click', handleAddSupplier);

    skuInput?.addEventListener('blur', handleDuplicateIdentifier('cod'));
    barcodeInput?.addEventListener('blur', handleDuplicateIdentifier('codbarras'));

    barcodeAddButton?.addEventListener('click', () => {
        addBarcodeToProductList(barcodeMainInput?.value || '');
        if (barcodeMainInput) {
            barcodeMainInput.value = '';
            barcodeMainInput.focus();
        }
    });
    barcodeMainInput?.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        addBarcodeToProductList(barcodeMainInput?.value || '');
        if (barcodeMainInput) {
            barcodeMainInput.value = '';
        }
    });
    barcodeListBody?.addEventListener('click', (event) => {
        const target = event.target instanceof HTMLElement ? event.target.closest('button[data-barcode-index]') : null;
        if (!target) return;
        const index = Number(target.dataset.barcodeIndex);
        if (!Number.isInteger(index) || index < 0 || index >= productBarcodeList.length) return;
        productBarcodeList.splice(index, 1);
        renderProductBarcodeList();
        markProductAsModified();
    });

    clearFormButton?.addEventListener('click', () => {
        if (!allowDiscardChanges()) return;
        productId = null;
        isEditMode = false;
        duplicateCheckInProgress = false;
        prepareFormForCreation();
        try {
            const currentUrl = new URL(window.location.href);
            currentUrl.searchParams.delete('id');
            window.history.replaceState({}, '', currentUrl.toString());
        } catch (urlError) {
            console.warn('Não foi possível atualizar a URL ao limpar o formulário.', urlError);
        }
    });

    unitSelect?.addEventListener('change', () => {
        const newUnit = getSelectedProductUnit();
        depositStockMap.forEach((entry, depositId) => {
            const quantidade = entry?.quantidade ?? null;
            const currentUnit = (entry?.unidade || '').trim();
            if (!currentUnit || currentUnit === lastSelectedProductUnit) {
                depositStockMap.set(depositId, { quantidade, unidade: newUnit });
            } else {
                depositStockMap.set(depositId, { quantidade, unidade: currentUnit });
            }
        });
        lastSelectedProductUnit = newUnit;
        renderDepositStockRows();
        markProductAsModified();
    });

    const handleSaveCategories = () => {
        const selectedCheckboxes = categoryTreeContainer.querySelectorAll('input[type="checkbox"]:checked');
        productCategories = Array.from(selectedCheckboxes).map(cb => cb.value);

        const selectedCategoryObjects = allFlatCategories.filter(cat => productCategories.includes(cat._id));
        renderCategoryTags(selectedCategoryObjects);

        const brandName = getBrandFromCategories(selectedCategoryObjects);
        if (brandName) {
            form.querySelector('#marca').value = brandName;
        }

        markProductAsModified();
        categoryModal.classList.add('hidden');
    };

    const handleDeleteProduct = () => {
        if (!productId) {
            showModal({
                title: 'Produto não selecionado',
                message: 'Selecione um produto antes de tentar excluí-lo.',
                confirmText: 'Entendi'
            });
            return;
        }

        showModal({
            title: 'Excluir produto',
            message: 'Tem certeza de que deseja excluir este produto? A exclusão é definitiva e só será concluída caso não existam vendas vinculadas.',
            confirmText: 'Excluir',
            cancelText: 'Cancelar',
            onConfirm: async () => {
                setDeleteButtonLoadingState();

                try {
                    let loggedInUser = null;
                    try {
                        loggedInUser = JSON.parse(localStorage.getItem('loggedInUser'));
                    } catch (storageError) {
                        console.warn('Não foi possível ler os dados do usuário logado.', storageError);
                    }

                    const token = loggedInUser?.token;
                    if (!token) {
                        setDeleteButtonIdleState();
                        showModal({
                            title: 'Sessão expirada',
                            message: 'Faça login novamente para excluir produtos.',
                            confirmText: 'Ir para login',
                            onConfirm: () => {
                                window.location.href = '/pages/login.html';
                            },
                        });
                        return;
                    }

                    const response = await fetch(`${API_CONFIG.BASE_URL}/products/${productId}`, {
                        method: 'DELETE',
                        headers: {
                            'Content-Type': 'application/json',
                            'Authorization': `Bearer ${token}`
                        }
                    });

                    let payload = null;
                    try {
                        payload = await response.json();
                    } catch (_) {
                        payload = null;
                    }

                    if (response.status === 401 || response.status === 403) {
                        setDeleteButtonIdleState();
                        showModal({
                            title: 'Sessão expirada',
                            message: payload?.message || 'Faça login novamente para continuar.',
                            confirmText: 'Ir para login',
                            onConfirm: () => {
                                window.location.href = '/pages/login.html';
                            },
                        });
                        return;
                    }

                    if (response.status === 409) {
                        setDeleteButtonIdleState();
                        showModal({
                            title: 'Não foi possível excluir',
                            message: payload?.message || 'Este produto está vinculado a vendas e não pode ser removido.',
                            confirmText: 'Entendi'
                        });
                        return;
                    }

                    if (!response.ok) {
                        const errorMessage = payload?.message || 'Falha ao excluir o produto.';
                        throw new Error(errorMessage);
                    }

                    const successMessage = payload?.message || 'Produto removido com sucesso.';

                    productId = null;
                    isEditMode = false;
                    prepareFormForCreation();
                    if (Array.isArray(allHierarchicalCategories) && allHierarchicalCategories.length) {
                        populateCategoryTree(allHierarchicalCategories, productCategories);
                    }

                    try {
                        const currentUrl = new URL(window.location.href);
                        currentUrl.searchParams.delete('id');
                        window.history.replaceState({}, '', currentUrl.toString());
                    } catch (urlError) {
                        console.warn('Não foi possível atualizar a URL após excluir o produto.', urlError);
                    }

                    showModal({
                        title: 'Produto excluído',
                        message: successMessage,
                        confirmText: 'OK'
                    });
                } catch (error) {
                    console.error('Erro ao excluir produto:', error);
                    setDeleteButtonIdleState();
                    showModal({
                        title: 'Erro',
                        message: error?.message
                            ? `Não foi possível excluir o produto: ${error.message}`
                            : 'Não foi possível excluir o produto.',
                        confirmText: 'Entendi'
                    });
                } finally {
                    if (deleteProductButton && !deleteProductButton.classList.contains('hidden')) {
                        setDeleteButtonIdleState();
                    }
                }
            }
        });
    };

    saveCategoryModalBtn.addEventListener('click', handleSaveCategories);
    deleteProductButton?.addEventListener('click', handleDeleteProduct);

    if (form && vigenciaInput) {
        const handleFormMutation = (event) => {
            const target = event?.target;
            if (!target) return;
            if (target.closest('th') || target.matches('input[type="search"], [data-filter], [data-price-filter], [data-fiscal-filter]') || target === fiscalCompanySelect) return;
            if (
                target instanceof HTMLInputElement
                || target instanceof HTMLSelectElement
                || target instanceof HTMLTextAreaElement
            ) {
                if (target instanceof HTMLInputElement && target.type === 'file') {
                    updateVigenciaDateToToday();
                    return;
                }
                markProductAsModified();
            }
        };

        form.addEventListener('input', handleFormMutation, true);
        form.addEventListener('change', handleFormMutation, true);
    }

    form.addEventListener('invalid', (event) => {
        const panel = event.target.closest('[role="tabpanel"]');
        if (panel) activateProductTab(panel.id);
        setSaveStatus('Revise o campo indicado antes de salvar.', 'error');
    }, true);

    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (!submitButton || submitButton.disabled || savingProduct || loadingProduct) return;

        const submitter = event.submitter instanceof HTMLElement ? event.submitter : null;
        const isExplicitSaveClick = submitter === submitButton
            || (submitter && submitter.getAttribute('form') === 'edit-product-form');
        const isImageInteractionWindowActive =
            Date.now() - imageInputInteractionAt <= IMAGE_INPUT_SUBMIT_GUARD_MS;
        if (imageUploadInProgress || (isImageInteractionWindowActive && !isExplicitSaveClick)) {
            return;
        }

        submitButton.disabled = true;
        const loadingText = isEditMode ? 'Salvando...' : 'Cadastrando...';
        submitButton.innerHTML = `<i class="fas fa-spinner fa-spin"></i><span>${loadingText}</span>`;

        const { productName, updateData, fractionalErrors } = buildProductUpdatePayload();
        if (!productName) {
            nameInput?.focus();
            setSaveStatus('Informe o nome do produto.', 'error');
            showModal({
                title: 'Dados obrigatórios',
                message: 'Informe o nome do produto antes de salvar.',
                confirmText: 'Entendi',
            });
            submitButton.disabled = false;
            setSubmitButtonIdleText();
            return;
        }
        if (Array.isArray(fractionalErrors) && fractionalErrors.length) {
            activateProductTab('tab-fraction');
            setSaveStatus('Revise o fracionamento antes de salvar.', 'error');
            showModal({
                title: 'Fracionamento incompleto',
                message: fractionalErrors[0],
                confirmText: 'Entendi',
            });
            submitButton.disabled = false;
            setSubmitButtonIdleText();
            return;
        }
        if (!updateData) {
            showModal({
                title: 'Erro',
                message: 'Não foi possível coletar os dados do produto para salvar. Tente novamente.',
                confirmText: 'Ok'
            });
            submitButton.disabled = false;
            setSubmitButtonIdleText();
            return;
        }
        let responseJson = null;
        let createdProductId = null;
        let uploadedProductPayload = null;
        let imageWarning = '';
        if (isEditMode && ('stock' in updateData || 'estoques' in updateData || 'fracionado' in updateData)
            && !window.confirm('Este salvamento altera estoque ou fracionamento. Confirma os valores conferidos na aba Estoque/Fracionado?')) {
            submitButton.disabled = false;
            setSubmitButtonIdleText();
            return;
        }
        savingProduct = true;
        if (isEditMode && ('stock' in updateData || 'estoques' in updateData || 'fracionado' in updateData)) updateData._confirmInventory = true;
        form.inert = true;
        setSaveStatus('Salvando no sistema…', 'saving');

        try {
            const loggedInUser = JSON.parse(localStorage.getItem('loggedInUser'));
            const token = loggedInUser?.token;

            const endpoint = isEditMode
                ? `${API_CONFIG.BASE_URL}/products/${productId}`
                : `${API_CONFIG.BASE_URL}/products`;
            const method = isEditMode ? 'PUT' : 'POST';
            const headers = {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${token}`,
            };
            if (isEditMode) {
                headers[PRICE_HISTORY_SCREEN_HEADER] = PRICE_HISTORY_SCREEN_NAME;
            }

            const textResponse = await fetch(endpoint, {
                method,
                headers,
                body: JSON.stringify(updateData),
            });

            if (!textResponse.ok) {
                const failure = await textResponse.json().catch(() => ({}));
                const actionLabel = isEditMode ? 'salvar os dados do produto' : 'cadastrar o produto';
                throw new Error(failure.message || `Falha ao ${actionLabel}.`);
            }

            try {
                responseJson = await textResponse.json();
            } catch (parseError) {
                responseJson = null;
            }

            if (!isEditMode) {
                const extractedId = responseJson?.product?._id
                    || responseJson?.product?.id
                    || responseJson?._id
                    || responseJson?.id;
                createdProductId = extractedId || null;
                if (!createdProductId) {
                    const locationHeader = textResponse.headers.get('Location');
                    if (locationHeader) {
                        const segments = locationHeader.split('/').filter(Boolean);
                        createdProductId = segments[segments.length - 1] || null;
                    }
                }
            }

            const files = imageUploadInput?.files || [];
            const targetProductId = isEditMode ? productId : createdProductId;
            // A identidade do cadastro já existe, mesmo se o upload falhar.
            const savedSnapshot = responseJson?.product || responseJson;
            if (savedSnapshot?._id) currentProductSnapshot = cloneDeep(savedSnapshot);
            if (files.length > 0) {
                try {
                    const uploadPayload = await uploadProductImages(targetProductId, Array.from(files), token);
                    if (uploadPayload && typeof uploadPayload === 'object') uploadedProductPayload = uploadPayload;
                    imageUploadInput.value = '';
                } catch (error) {
                    imageWarning = `Produto salvo, mas as imagens não foram enviadas: ${error.message}. Selecione-as novamente e salve para tentar o envio.`;
                }
            }

            if (isEditMode) {
                if (isFromNfeImport || isEmbeddedIframeContext) {
                    const fallbackPayload =
                        responseJson?.product && typeof responseJson.product === 'object'
                            ? responseJson.product
                            : responseJson;
                    const payloadForVisualSync = uploadedProductPayload || fallbackPayload || null;
                    applyEditModeAfterSaveWithoutReset(productId, payloadForVisualSync);
                } else {
                    try {
                        const productRes = await fetch(`${API_CONFIG.BASE_URL}/products/${productId}`);
                        if (productRes.ok) {
                            const updatedProduct = await productRes.json();
                            populateForm(updatedProduct);
                        }
                    } catch (e) {
                        console.warn('Não foi possível recarregar o produto após salvar.', e);
                    }
                }

                showToastMessage('Produto salvo com sucesso.', 'success');
            } else {
                if (createdProductId) {
                    if (isFromNfeImport || isEmbeddedIframeContext) {
                        const fallbackPayload =
                            responseJson?.product && typeof responseJson.product === 'object'
                                ? responseJson.product
                                : responseJson;
                        const payloadForVisualSync = uploadedProductPayload || fallbackPayload || null;
                        applyEditModeAfterSaveWithoutReset(createdProductId, payloadForVisualSync);
                    } else {
                        productId = createdProductId;
                        isEditMode = true;
                        try {
                            const productRes = await fetch(`${API_CONFIG.BASE_URL}/products/${productId}`);
                            if (productRes.ok) {
                                const createdProduct = await productRes.json();
                                populateForm(createdProduct);
                            }
                        } catch (e) {
                            console.warn('Não foi possível carregar o produto recém-criado.', e);
                        }

                        try {
                            const currentUrl = new URL(window.location.href);
                            currentUrl.searchParams.set('id', productId);
                            window.history.replaceState({}, '', currentUrl.toString());
                        } catch (urlError) {
                            console.warn('Não foi possível atualizar a URL após o cadastro do produto.', urlError);
                        }
                    }
                } else {
                    console.warn('Produto criado, mas nenhum identificador foi retornado pela API.');
                }

                showToastMessage('Produto salvo com sucesso.', 'success');
                try {
                    if (typeof sessionStorage !== 'undefined') {
                        sessionStorage.removeItem(PRODUCT_DRAFT_STORAGE_KEY);
                    }
                } catch (storageError) {
                    console.warn('Não foi possível limpar o rascunho importado da NF-e.', storageError);
                }
                pendingImportedProductDraft = null;
            }

            hasPendingChanges = Boolean(imageWarning);
            setSaveStatus(imageWarning || 'Produto salvo no sistema.', imageWarning ? 'error' : 'saved');
        } catch (error) {
            hasPendingChanges = true;
            setSaveStatus(error.message || 'Não foi possível salvar. Tente novamente.', 'error');
            const baseMessage = isEditMode ? 'Não foi possível salvar' : 'Não foi possível cadastrar';
            showModal({ title: 'Erro', message: `${baseMessage}: ${error.message}`, confirmText: 'Tentar Novamente' });
        } finally {
            savingProduct = false;
            form.inert = false;
            submitButton.disabled = false;
            setSubmitButtonIdleText();
        }
    });

    if (existingImagesGrid) {
        existingImagesGrid.addEventListener('click', async (event) => {
            const deleteButton = event.target.closest('.delete-image-btn');
            if (deleteButton) {
                const card = deleteButton.closest('[data-index]');
                const imageIndex = getCardIndexFromElement(card);
                const imageUrlToDelete = deleteButton.dataset.imageUrl;

                showModal({
                    title: 'Confirmar Exclusão',
                    message: 'Tem certeza de que deseja apagar esta imagem? Esta ação não pode ser desfeita.',
                    confirmText: 'Apagar',
                    cancelText: 'Cancelar',
                    onConfirm: async () => {
                        try {
                            const loggedInUser = JSON.parse(localStorage.getItem('loggedInUser') || 'null');
                            const token = loggedInUser?.token;
                            if (!token) {
                                throw new Error('Sessão expirada. Faça login novamente.');
                            }

                            const response = await fetch(`${API_CONFIG.BASE_URL}/products/${productId}/images`, {
                                method: 'DELETE',
                                headers: {
                                    'Content-Type': 'application/json',
                                    'Authorization': `Bearer ${token}`
                                },
                                body: JSON.stringify({ imageUrl: imageUrlToDelete })
                            });

                            const result = await response.json().catch(() => ({}));
                            if (!response.ok) {
                                throw new Error(result?.message || 'Falha ao apagar a imagem.');
                            }

                            showModal({ title: 'Sucesso!', message: result?.message || 'Imagem removida com sucesso.', confirmText: 'OK' });
                            if (Number.isInteger(imageIndex)) {
                                currentImages.splice(imageIndex, 1);
                            } else if (imageUrlToDelete) {
                                currentImages = currentImages.filter((url) => url !== imageUrlToDelete);
                            }
                            renderExistingImages();
                        } catch (error) {
                            showModal({ title: 'Erro', message: `Não foi possível excluir a imagem: ${error.message}`, confirmText: 'OK' });
                        }
                    }
                });
                return;
            }

            const reorderButton = event.target.closest('.reorder-image-btn');
            if (reorderButton) {
                event.preventDefault();
                const direction = reorderButton.dataset.direction === 'left' ? 'left' : 'right';
                const card = reorderButton.closest('[data-index]');
                const currentIndex = getCardIndexFromElement(card);
                if (!Number.isInteger(currentIndex)) return;
                await reorderImageByDirection(currentIndex, direction);
            }
        });

        existingImagesGrid.addEventListener('dragstart', handleImageDragStart);
        existingImagesGrid.addEventListener('dragover', handleImageDragOver);
        existingImagesGrid.addEventListener('dragleave', handleImageDragLeave);
        existingImagesGrid.addEventListener('drop', handleImageDrop);
        existingImagesGrid.addEventListener('dragend', handleImageDragEnd);
    }

    initializePage();
});

