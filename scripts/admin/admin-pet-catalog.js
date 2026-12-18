'use strict';

(() => {
  const form = document.getElementById('catalog-form');
  const kind = form.dataset.kind;
  const isBreed = kind === 'breeds';
  const { code, name, type, size } = form.elements;
  const body = document.querySelector('#catalog-rows');
  const feedback = document.querySelector('#catalog-status');
  const submit = form.querySelector('[type=submit]');
  const filter = document.querySelector('#catalog-filter');
  const url = API_CONFIG.BASE_URL + '/pet-catalog';
  let catalog;
  let current;
  let snapshot;
  let sort = 'code';
  let ascending = true;

  function notification(message, error = false) {
    feedback.textContent = message;
    feedback.classList.toggle('catalog-error', error);
  }

  function confirmation() {
    return snapshot === JSON.stringify(draft()) || confirm('Descartar as alterações do cadastro aberto?');
  }

  function draft() {
    return { name: name.value, ...(isBreed && { type: type.value, size: size.value }) };
  }

  function open(record) {
    current = record;
    code.value = record?.code ?? '';
    name.value = record?.name ?? '';
    if (isBreed) {
      type.value = record?.type ?? '';
      size.value = record?.size ?? '';
      size.required = !record || Boolean(record.size);
    }
    snapshot = JSON.stringify(draft());
    name.focus();
  }

  function options() {
    if (!isBreed) return;
    type.replaceChildren(new Option('Selecione', ''), ...catalog.types.map(row => new Option(row.name, row.id)));
    size.replaceChildren(new Option('Sem porte informado', ''), ...Object.entries(catalog.sizes).map(([id, label]) => new Option(label, id)));
  }

  function render() {
    if (!catalog) return;
    const typeNames = new Map(catalog.types.map(row => [row.id, row.name]));
    const branches = PetCatalog.normalize(filter.value).split('+').map(term=>term.trim()).filter(term=>term.replace(/[\s*]/g,'')).map(term=>term.split('*').filter(Boolean));
    const rows = catalog[kind].map(row => ({ ...row, typeLabel: typeNames.get(row.type) || '', sizeLabel: catalog.sizes[row.size] || 'Sem porte' }));
    const visible = rows.filter(row => {
      const haystack = PetCatalog.normalize([row.code, row.name, ...(isBreed ? [row.typeLabel, row.sizeLabel] : [])].join(' '));
      return !branches.length||branches.some(match=>{
      let start = 0;
      for (const part of match) {
        const found = haystack.indexOf(part, start);
        if (found < 0) return false;
        start = found + part.length;
      }
      return true;
      });
    });
    visible.sort((a, b) => String(a[sort]).localeCompare(String(b[sort]), 'pt-BR', { numeric: true }) * (ascending ? 1 : -1));
    body.replaceChildren(...visible.map(row => {
      const tr = document.createElement('tr');
      const link = document.createElement('button');
      link.type = 'button';
      link.textContent = row.code;
      link.dataset.code = row.code;
      link.setAttribute('aria-label', 'Editar ' + row.name);
      tr.insertCell().append(link);
      tr.insertCell().textContent = row.name;
      if (isBreed) {
        tr.insertCell().textContent = row.typeLabel;
        tr.insertCell().textContent = row.sizeLabel;
      }
      return tr;
    }));
    document.querySelector('#catalog-count').textContent = `${visible.length} de ${rows.length}`;
  }

  async function request(path = '', method = 'GET', payload) {
    const headers = { Accept: 'application/json' };
    if (method !== 'GET') {
      headers['Content-Type'] = 'application/json';
      try {
        const token = JSON.parse(localStorage.getItem('loggedInUser') || 'null')?.token;
        if (token) headers.Authorization = 'Bearer ' + token;
      } catch { /* The desktop proxy supplies the token when signed in. */ }
    }
    const response = await fetch(url + path, { method, headers, cache: 'no-store', body: JSON.stringify(payload) });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.message || 'Não foi possível acessar o catálogo.');
    return result;
  }

  const selectCode = value => {
    if (!catalog || submit.disabled || !value || String(current?.code || '') === String(value)) return;
    const next = catalog[kind].find(row => row.code === Number(value));
    if (!next) notification('Nenhum cadastro encontrado para este código.', true);
    if (!next || !confirmation()) {
      code.value = current?.code ?? '';
      return;
    }
    open(next);
    notification('');
  };

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!catalog || submit.disabled) return;
    submit.disabled = true;
    try {
      const payload = draft();
      const previousCodes = new Set(catalog[kind].map(row => row.code));
      catalog = await request('/' + kind + (current ? '/' + current.code : ''), current ? 'PUT' : 'POST', payload);
      const saved = catalog[kind].find(row => current ? row.code === current.code
        : !previousCodes.has(row.code) && PetCatalog.normalize(row.name) === PetCatalog.normalize(payload.name)
          && (!isBreed || (row.type === payload.type && row.size === payload.size)));
      options();
      open(saved);
      render();
      notification('Cadastro salvo.');
    } catch (error) { notification(error.message, true); }
    finally { submit.disabled = false; }
  });
  code.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); selectCode(code.value); }
  });
  code.addEventListener('change', () => selectCode(code.value));
  body.addEventListener('click', event => {
    const button = event.target.closest('[data-code]');
    if (button) selectCode(button.dataset.code);
  });
  document.querySelector('#catalog-new').addEventListener('click', () => {
    if (catalog && !submit.disabled && confirmation()) {
      open();
      notification('');
    }
  });
  document.querySelector('thead').addEventListener('click', event => {
    const button = event.target.closest('[data-sort]');
    if (!button) return;
    ascending = sort !== button.dataset.sort || !ascending;
    sort = button.dataset.sort;
    for (const header of document.querySelectorAll('[aria-sort]')) header.removeAttribute('aria-sort');
    button.closest('th').setAttribute('aria-sort', ascending ? 'ascending' : 'descending');
    render();
  });
  filter.addEventListener('input', render);
  void request().then(data => {
    catalog = data;
    options();
    open();
    render();
    submit.disabled = false;
    notification('');
  }).catch(error => notification(error.message, true));
})();
