(function (win) {
  'use strict';

  if (!win || !win.document) return;

  var doc = win.document;

  function getToken() {
    try {
      var raw = win.localStorage.getItem('loggedInUser') || 'null';
      var parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && parsed.token) {
        return parsed.token;
      }
    } catch (err) {
      console.warn('cadastro-servicos/precos: token não disponível', err);
    }
    return '';
  }

  var E = {
    btnTabCadastro: doc.getElementById('tab-btn-cadastro'),
    btnTabClubinho: doc.getElementById('tab-btn-clubinho'),
    btnTabPrecos: doc.getElementById('tab-btn-precos'),
    tabCadastro: doc.getElementById('tab-cadastro'),
    tabClubinho: doc.getElementById('tab-clubinho'),
    tabPrecos: doc.getElementById('tab-precos'),
    cadastroActionBar: doc.getElementById('servicos-cadastro-action-bar'),
    clubinhoActionBar: doc.getElementById('servicos-clubinho-action-bar'),
    btnClubinhoDados: doc.getElementById('clubinho-subtab-btn-dados'),
    btnClubinhoServicos: doc.getElementById('clubinho-subtab-btn-servicos'),
    tabClubinhoDados: doc.getElementById('clubinho-subtab-dados'),
    tabClubinhoServicos: doc.getElementById('clubinho-subtab-servicos'),

    servInput: doc.getElementById('ap-serv-input'),
    servSug: doc.getElementById('ap-serv-sug'),
    servId: doc.getElementById('ap-serv-id'),
    servPorteInfo: doc.getElementById('ap-serv-porte-info'),

    tipo: doc.getElementById('ap-tipo'),
    porte: doc.getElementById('ap-porte'),
    store: doc.getElementById('ap-store'),

    replCusto: doc.getElementById('ap-repl-custo'),
    replCustoBtn: doc.getElementById('ap-repl-custo-btn'),
    replValor: doc.getElementById('ap-repl-valor'),
    replValorBtn: doc.getElementById('ap-repl-valor-btn'),

    gridBody: doc.getElementById('ap-grid-tbody'),
    gridEmpty: doc.getElementById('ap-grid-empty'),
    saveBtn: doc.getElementById('ap-save-btn')
  };

  var API_BASE = (
    (typeof API_CONFIG !== 'undefined' && API_CONFIG && API_CONFIG.BASE_URL) ||
    (win.API_CONFIG && win.API_CONFIG.BASE_URL) ||
    ''
  );

  var state = {
    catalog: null,
    searchTimer: null,
    eventsBound: false
  };

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function ensureArray(value) {
    return Array.isArray(value) ? value : [];
  }

  function pushUnique(list, value) {
    if (!list) return;
    if (list.indexOf(value) === -1) {
      list.push(value);
    }
  }

  function unique(list) {
    var result = [];
    for (var i = 0; i < list.length; i += 1) {
      var item = list[i];
      if (item !== undefined && item !== null && result.indexOf(item) === -1) {
        result.push(item);
      }
    }
    return result;
  }

  function clone(obj) {
    var copy = {};
    for (var key in obj) {
      if (hasOwn(obj, key)) {
        copy[key] = obj[key];
      }
    }
    return copy;
  }

  function stripDiacritics(value) {
    var text = String(value || '');
    if (!text) return '';
    var normalizer = ''.normalize;
    if (typeof normalizer === 'function') {
      text = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    } else {
      text = text
        .replace(/[ÁÀÂÃÄÅ]/gi, 'A')
        .replace(/[ÉÈÊË]/gi, 'E')
        .replace(/[ÍÌÎÏ]/gi, 'I')
        .replace(/[ÓÒÔÕÖ]/gi, 'O')
        .replace(/[ÚÙÛÜ]/gi, 'U')
        .replace(/[Ç]/gi, 'C')
        .replace(/[Ñ]/gi, 'N');
    }
    return text.trim().toLowerCase();
  }

  async function loadSpeciesMap() {
    try {
      state.catalog = await PetCatalog.load();
      populateTiposSelect();
    } catch (error) {
      console.warn('Cadastro de servicos: catalogo de racas indisponivel.', error);
    }
  }

  function populateTiposSelect() {
    if (!E.tipo) return;
    if (!E.tipo.options.length) E.tipo.add(new Option('Todos', 'todos'));
    if (state.catalog) PetCatalog.fillTypes(E.tipo, state.catalog);
  }

  function normalizePorteLabel(value) {
    var txt = String(value || '').trim();
    if (!txt) return '';
    var normalized = stripDiacritics(txt);
    switch (normalized) {
      case 'todos': return 'Todos';
      case 'mini': return 'Mini';
      case 'pequeno': return 'Pequeno';
      case 'medio':
      case 'medio ': return 'Médio';
      case 'grande': return 'Grande';
      case 'gigante': return 'Gigante';
      default: return txt;
    }
  }

  function setPorteOptionsFromService(service) {
    if (!E.porte) return;
    var porteList = Array.isArray(service && service.porte) ? service.porte : [];
    var all = ['Todos', 'Mini', 'Pequeno', 'Médio', 'Grande', 'Gigante'];
    var enabled = [];

    if (!porteList.length) {
      enabled = all.slice();
    } else {
      for (var i = 0; i < porteList.length; i += 1) {
        var label = normalizePorteLabel(porteList[i]);
        if (label && enabled.indexOf(label) === -1) {
          enabled.push(label);
        }
      }
      if (enabled.indexOf('Todos') !== -1) {
        enabled = all.slice();
      }
    }

    if (!enabled.length) {
      enabled = all.slice();
    }

    E.porte.innerHTML = '';
    for (var j = 0; j < all.length; j += 1) {
      var name = all[j];
      var option = doc.createElement('option');
      option.value = name;
      option.textContent = name;
      option.disabled = enabled.indexOf(name) === -1;
      E.porte.appendChild(option);
    }

    var value = enabled.indexOf('Todos') !== -1 ? 'Todos' : enabled[0];
    E.porte.value = value || 'Todos';

    if (E.servPorteInfo) {
      if (service) {
        E.servPorteInfo.textContent = 'Portes permitidos: ' + enabled.join(', ');
      } else {
        E.servPorteInfo.textContent = '';
      }
    }
  }

  function loadStores() {
    if (!E.store) return Promise.resolve([]);

    function applyList(items) {
      E.store.innerHTML = '';
      var list = Array.isArray(items) ? items : [];
      if (!list.length) {
        var optEmpty = doc.createElement('option');
        optEmpty.value = '';
        optEmpty.textContent = 'Nenhuma loja encontrada';
        optEmpty.disabled = true;
        E.store.appendChild(optEmpty);
        return list;
      }
      for (var i = 0; i < list.length; i += 1) {
        var store = list[i];
        if (store && typeof store === 'object') {
          var opt = doc.createElement('option');
          opt.value = store._id || '';
          opt.textContent = store.nome || store._id || 'Loja';
          E.store.appendChild(opt);
        }
      }
      if (E.store.options.length) {
        E.store.selectedIndex = 0;
      }
      return list;
    }

    return fetch(API_BASE + '/stores/allowed', { headers: { 'Authorization': 'Bearer ' + getToken() } })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (payload) {
        var list = (payload && payload.stores) ? payload.stores : payload;
        return applyList(list);
      })
      .catch(function (err) {
        console.warn('cadastro-servicos/precos: falha ao carregar lojas', err);
        applyList([]);
        return [];
      });
  }

  function clearSuggestions() {
    if (!E.servSug) return;
    E.servSug.innerHTML = '';
    if (E.servSug.classList) {
      E.servSug.classList.add('hidden');
    }
  }

  function renderSuggestions(list) {
    if (!E.servSug) return;
    clearSuggestions();
    var items = Array.isArray(list) ? list : [];
    if (!items.length) return;
    for (var i = 0; i < items.length; i += 1) {
      var item = items[i];
      if (!item) continue;
      var li = doc.createElement('li');
      li.className = 'px-3 py-2 hover:bg-gray-50 cursor-pointer';
      var label = String(item.nome || '');
      if (item.grupo && item.grupo.nome) {
        label += ' (' + item.grupo.nome + ')';
      }
      li.textContent = label;
      li.dataset.id = item._id || '';
      li.__item = item;
      E.servSug.appendChild(li);
    }
    if (E.servSug.classList) {
      E.servSug.classList.remove('hidden');
    }
  }

  function searchServices(term) {
    if (!term) return Promise.resolve([]);
    return fetch(
      API_BASE + '/func/servicos/buscar?q=' + encodeURIComponent(term) + '&limit=20',
      { headers: { 'Authorization': 'Bearer ' + getToken() } }
    )
      .then(function (res) {
        if (!res.ok) return [];
        return res.json();
      })
      .catch(function () { return []; });
  }

  function breedsForSelection(selectedTipo, porte, service) {
    if (!selectedTipo) return [];
    var servicePortes = ensureArray(service && service.porte);
    var anySize = !servicePortes.length || servicePortes.some(value => stripDiacritics(value) === 'todos');
    var size = selectedTipo !== 'todos' && !anySize && porte && porte !== 'Todos' ? stripDiacritics(porte) : '';
    return PetCatalog.names(state.catalog, selectedTipo, size);
  }

  function tiposForBreed(name) {
    var key = PetCatalog.normalize(name);
    return unique((state.catalog?.breeds || []).filter(row => PetCatalog.normalize(row.name) === key).map(row => row.type));
  }

  function groupItemsByTipo(items) {
    var map = new Map();
    if (!Array.isArray(items)) return map;
    for (var i = 0; i < items.length; i += 1) {
      var item = items[i];
      if (!item || !item.raca) continue;
      var tipos = tiposForBreed(item.raca);
      for (var j = 0; j < tipos.length; j += 1) {
        var tipo = tipos[j];
        if (!map.has(tipo)) {
          map.set(tipo, []);
        }
        map.get(tipo).push(clone(item));
      }
    }
    return map;
  }

  function loadPrices(serviceId, storeId, tipo) {
    if (!(serviceId && storeId)) return Promise.resolve([]);
    var url = API_BASE + '/admin/servicos/precos?serviceId=' + encodeURIComponent(serviceId) + '&storeId=' + encodeURIComponent(storeId);
    if (tipo && tipo !== 'todos') {
      url += '&tipo=' + encodeURIComponent(tipo);
    }
    return fetch(url, { headers: { 'Authorization': 'Bearer ' + getToken() } })
      .then(function (res) { return res.ok ? res.json() : []; })
      .catch(function () { return []; });
  }

  function savePrices(serviceId, storeId, tipo, items) {
    return fetch(API_BASE + '/admin/servicos/precos/bulk', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + getToken()
      },
      body: JSON.stringify({ serviceId: serviceId, storeId: storeId, tipo: tipo, items: items })
    }).then(function (res) {
      if (!res.ok) {
        return res.json().catch(function () { return {}; }).then(function (err) {
          throw new Error(err.message || 'Falha ao salvar');
        });
      }
      return res.json();
    });
  }

  function renderGrid(breeds, overrides) {
    if (!E.gridBody || !E.gridEmpty) return;
    E.gridBody.innerHTML = '';
    var list = Array.isArray(breeds) ? breeds : [];
    var map = {};
    var ovList = Array.isArray(overrides) ? overrides : [];
    for (var i = 0; i < ovList.length; i += 1) {
      var item = ovList[i];
      if (item && item.raca) {
        var key = stripDiacritics(item.raca);
        if (key) map[key] = item;
      }
    }

    if (!list.length) {
      if (E.gridEmpty.classList) {
        E.gridEmpty.classList.remove('hidden');
      }
      return;
    }

    if (E.gridEmpty.classList) {
      E.gridEmpty.classList.add('hidden');
    }

    for (var j = 0; j < list.length; j += 1) {
      var name = list[j];
      var override = map[stripDiacritics(name)] || { custo: '', valor: '' };
      var custo = override.custo;
      var valor = override.valor;

      if (custo !== '' && custo !== null && custo !== undefined) {
        custo = Number(custo);
        if (!isFinite(custo)) custo = '';
      } else {
        custo = '';
      }

      if (valor !== '' && valor !== null && valor !== undefined) {
        valor = Number(valor);
        if (!isFinite(valor)) valor = '';
      } else {
        valor = '';
      }

      var tr = doc.createElement('tr');
      tr.dataset.raca = name;

      var tdNome = doc.createElement('td');
      tdNome.className = 'px-3 py-2 text-gray-800';
      tdNome.textContent = name;
      tr.appendChild(tdNome);

      var tdCusto = doc.createElement('td');
      tdCusto.className = 'px-3 py-2';
      var inputCusto = doc.createElement('input');
      inputCusto.type = 'number';
      inputCusto.step = '0.01';
      inputCusto.className = 'w-32 rounded border-gray-300';
      inputCusto.value = custo;
      tdCusto.appendChild(inputCusto);
      tr.appendChild(tdCusto);

      var tdValor = doc.createElement('td');
      tdValor.className = 'px-3 py-2';
      var inputValor = doc.createElement('input');
      inputValor.type = 'number';
      inputValor.step = '0.01';
      inputValor.className = 'w-32 rounded border-gray-300';
      inputValor.value = valor;
      tdValor.appendChild(inputValor);
      tr.appendChild(tdValor);

      E.gridBody.appendChild(tr);
    }
  }

  function getGridItems() {
    var items = [];
    if (!E.gridBody) return items;
    var rows = E.gridBody.querySelectorAll('tr');
    for (var i = 0; i < rows.length; i += 1) {
      var row = rows[i];
      if (!row || !row.dataset) continue;
      var inputs = row.querySelectorAll('input');
      var custo = parseFloat((inputs[0] && inputs[0].value) || '0');
      var valor = parseFloat((inputs[1] && inputs[1].value) || '0');
      items.push({
        raca: row.dataset.raca || '',
        custo: isFinite(custo) ? custo : 0,
        valor: isFinite(valor) ? valor : 0
      });
    }
    return items;
  }

  function updatePorteState() {
    if (!E.porte) return;
    var currentTipo = (E.tipo && E.tipo.value) || 'todos';
    if (state.catalog?.breeds.some(row => row.type === currentTipo && row.size)) {
      E.porte.disabled = false;
    } else {
      E.porte.disabled = true;
      E.porte.value = 'Todos';
    }
  }

  function applyToAll(index, value) {
    if (!E.gridBody) return;
    var trimmed = String(value || '').trim();
    if (trimmed === '') return;
    var rows = E.gridBody.querySelectorAll('tr');
    for (var i = 0; i < rows.length; i += 1) {
      var inputs = rows[i].querySelectorAll('input');
      if (inputs[index]) {
        inputs[index].value = trimmed;
      }
    }
  }

  async function refreshGrid() {
    try {
      var serviceId = (E.servId && E.servId.value) || '';
      var storeId = (E.store && E.store.value) || '';
      var tipo = (E.tipo && E.tipo.value) || '';
      if (!(serviceId && storeId && tipo)) {
        renderGrid([], []);
        return;
      }
      var service = (E.servInput && E.servInput.__selectedService) || null;
      var porte = 'Todos';
      if (E.porte && !E.porte.disabled) {
        porte = E.porte.value || 'Todos';
      }
      var breeds = breedsForSelection(tipo, porte, service);
      var overrides = await loadPrices(serviceId, storeId, tipo);
      renderGrid(breeds, overrides);
    } catch (err) {
      console.error('cadastro-servicos/precos: falha ao atualizar grade', err);
    }
  }

  function bindEvents() {
    if (state.eventsBound) return;
    state.eventsBound = true;

    if (E.btnTabCadastro && E.btnTabPrecos && E.tabCadastro && E.tabPrecos) {
      var tabMap = {
        cadastro: { btn: E.btnTabCadastro, panel: E.tabCadastro },
        clubinho: { btn: E.btnTabClubinho, panel: E.tabClubinho },
        precos: { btn: E.btnTabPrecos, panel: E.tabPrecos }
      };

      function setTab(tabKey) {
        for (var key in tabMap) {
          if (!hasOwn(tabMap, key)) continue;
          var entry = tabMap[key];
          if (!entry || !entry.btn || !entry.panel) continue;
          var active = key === tabKey;
          entry.panel.classList.toggle('hidden', !active);
          entry.btn.classList.toggle('bg-primary', active);
          entry.btn.classList.toggle('text-white', active);
          entry.btn.classList.toggle('border', !active);
          entry.btn.classList.toggle('border-gray-300', !active);
          entry.btn.classList.toggle('text-gray-700', !active);
        }
        if (E.cadastroActionBar) {
          E.cadastroActionBar.classList.toggle('hidden', tabKey !== 'cadastro');
        }
        if (E.clubinhoActionBar) {
          E.clubinhoActionBar.classList.toggle('hidden', tabKey !== 'clubinho');
        }
      }

      E.btnTabCadastro.addEventListener('click', function () { setTab('cadastro'); });
      E.btnTabPrecos.addEventListener('click', function () { setTab('precos'); });
      if (E.btnTabClubinho && E.tabClubinho) {
        E.btnTabClubinho.addEventListener('click', function () { setTab('clubinho'); });
      }
    }

    if (E.btnClubinhoDados && E.btnClubinhoServicos && E.tabClubinhoDados && E.tabClubinhoServicos) {
      function setClubinhoSubTab(tabKey) {
        var isServicos = tabKey === 'servicos';

        E.tabClubinhoDados.classList.toggle('hidden', isServicos);
        E.tabClubinhoServicos.classList.toggle('hidden', !isServicos);

        E.btnClubinhoDados.classList.toggle('bg-primary', !isServicos);
        E.btnClubinhoDados.classList.toggle('text-white', !isServicos);
        E.btnClubinhoDados.classList.toggle('border', isServicos);
        E.btnClubinhoDados.classList.toggle('border-gray-300', isServicos);
        E.btnClubinhoDados.classList.toggle('bg-white', isServicos);
        E.btnClubinhoDados.classList.toggle('text-gray-700', isServicos);

        E.btnClubinhoServicos.classList.toggle('bg-primary', isServicos);
        E.btnClubinhoServicos.classList.toggle('text-white', isServicos);
        E.btnClubinhoServicos.classList.toggle('border', !isServicos);
        E.btnClubinhoServicos.classList.toggle('border-gray-300', !isServicos);
        E.btnClubinhoServicos.classList.toggle('bg-white', !isServicos);
        E.btnClubinhoServicos.classList.toggle('text-gray-700', !isServicos);
      }

      E.btnClubinhoDados.addEventListener('click', function () { setClubinhoSubTab('dados'); });
      E.btnClubinhoServicos.addEventListener('click', function () { setClubinhoSubTab('servicos'); });
      setClubinhoSubTab('dados');
    }

    if (E.servInput) {
      E.servInput.addEventListener('input', function () {
        var term = E.servInput.value.trim();
        if (E.servId) E.servId.value = '';
        if (E.servInput) E.servInput.__selectedService = null;
        setPorteOptionsFromService(null);
        updatePorteState();
        if (E.servPorteInfo) E.servPorteInfo.textContent = '';
        if (state.searchTimer) {
          clearTimeout(state.searchTimer);
          state.searchTimer = null;
        }
        if (!term) {
          clearSuggestions();
          refreshGrid();
          return;
        }
        state.searchTimer = setTimeout(function () {
          searchServices(term)
            .then(function (list) {
              renderSuggestions(Array.isArray(list) ? list : []);
            })
            .catch(function () {
              renderSuggestions([]);
            });
        }, 200);
      });

      E.servInput.addEventListener('blur', function () {
        setTimeout(clearSuggestions, 150);
      });
    }

    if (E.servSug) {
      E.servSug.addEventListener('mousedown', function (ev) {
        var target = ev.target || ev.srcElement;
        var li = target && typeof target.closest === 'function' ? target.closest('li') : null;
        if (!li || !li.__item) return;
        ev.preventDefault();
        var item = li.__item;
        if (E.servInput) {
          E.servInput.value = item.nome || '';
          E.servInput.__selectedService = item;
        }
        if (E.servId) E.servId.value = item._id || '';
        setPorteOptionsFromService(item);
        updatePorteState();
        clearSuggestions();
        refreshGrid();
      });
    }

    if (E.tipo) {
      E.tipo.addEventListener('change', function () {
        updatePorteState();
        refreshGrid();
      });
    }

    if (E.porte) {
      E.porte.addEventListener('change', function () {
        refreshGrid();
      });
    }

    if (E.store) {
      E.store.addEventListener('change', function () {
        refreshGrid();
      });
    }

    if (E.replCustoBtn) {
      E.replCustoBtn.addEventListener('click', function () {
        applyToAll(0, E.replCusto ? E.replCusto.value : '');
      });
    }

    if (E.replValorBtn) {
      E.replValorBtn.addEventListener('click', function () {
        applyToAll(1, E.replValor ? E.replValor.value : '');
      });
    }

    if (E.saveBtn) {
      E.saveBtn.addEventListener('click', function (ev) {
        ev.preventDefault();
        var serviceId = (E.servId && E.servId.value) || '';
        var storeId = (E.store && E.store.value) || '';
        var tipo = (E.tipo && E.tipo.value) || '';
        if (!(serviceId && storeId && tipo)) {
          alert('Selecione serviço, tipo e empresa.');
          return;
        }

        var items = getGridItems();

        function handleSuccess() {
          alert('Preços salvos com sucesso.');
          refreshGrid();
        }

        function handleError(error) {
          console.error('cadastro-servicos/precos: erro ao salvar', error);
          alert(error && error.message ? error.message : 'Erro ao salvar preços');
        }

        if (tipo === 'todos') {
          var grouped = groupItemsByTipo(items);
          if (!grouped.size) {
            alert('Não foi possível identificar os tipos das raças selecionadas.');
            return;
          }
          var sequence = Promise.resolve();
          grouped.forEach(function (lista, tipoAtual) {
            if (!Array.isArray(lista) || !lista.length) return;
            sequence = sequence.then(function () {
              return savePrices(serviceId, storeId, tipoAtual, lista);
            });
          });
          sequence.then(handleSuccess).catch(handleError);
        } else {
          savePrices(serviceId, storeId, tipo, items)
            .then(handleSuccess)
            .catch(handleError);
        }
      });
    }
  }

  async function initPrecosTab() {
    if (!E.tabPrecos) return;
    await loadSpeciesMap();
    populateTiposSelect();
    if (E.tipo) {
      try { E.tipo.value = 'todos'; } catch (err) {}
    }
    if (E.porte) {
      try {
        E.porte.innerHTML = '<option>Todos</option>';
        E.porte.value = 'Todos';
        E.porte.disabled = true;
      } catch (err) {}
    }
    if (E.servPorteInfo) {
      E.servPorteInfo.textContent = '';
    }
    await loadStores();
    bindEvents();
    refreshGrid();
  }

  win.cadastroServicosPrecos = win.cadastroServicosPrecos || {};
  win.cadastroServicosPrecos.initPrecosTab = initPrecosTab;
  win.cadastroServicosPrecos.refreshGrid = refreshGrid;
})(typeof window !== 'undefined' ? window : undefined);
