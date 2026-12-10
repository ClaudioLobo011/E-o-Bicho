'use strict';

(() => {
  const labels = { cachorro: 'Cachorro', gato: 'Gato', passaro: 'Pássaro', peixe: 'Peixe', roedor: 'Roedor',
    lagarto: 'Lagarto', tartaruga: 'Tartaruga', exotico: 'Exótico' };
  const normalize = value => String(value ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').trim().toLowerCase().replace(/\s+/g, ' ');
  const requests = new Map();
  const populated = new WeakMap();

  function fromLegacy(source) {
    const types = Object.entries(labels).filter(([id]) => source[id]).map(([id, name]) => ({ id, name }));
    const breeds = [];
    for (const { id } of types) {
      const entry = source[id];
      if (Array.isArray(entry)) {
        breeds.push(...entry.map(name => ({ type: id, name, size: '' })));
      } else {
        for (const [size, names] of Object.entries(entry.portes || {})) {
          breeds.push(...names.map(name => ({ type: id, name, size })));
        }
        const grouped = new Set(breeds.filter(row => row.type === id).map(row => normalize(row.name)));
        breeds.push(...(entry.all || []).filter(name => !grouped.has(normalize(name)))
          .map(name => ({ type: id, name, size: entry.map?.[normalize(name)] || '' })));
      }
    }
    return { types, breeds };
  }

  async function load({ url = (typeof API_CONFIG === 'undefined' ? window.API_CONFIG : API_CONFIG)?.BASE_URL + '/pet-catalog', fallback = '/data/racas.json',
    request = target => fetch(target, { signal: AbortSignal.timeout(4000) }) } = {}) {
    const key = url || fallback;
    const previous = requests.get(key);
    if (previous && Date.now() < previous.until) return previous.promise;
    const entry = { until: Date.now() + 30000, catalog: previous?.catalog };
    entry.promise = (async () => {
      if (url && !url.startsWith('undefined')) {
        try {
          const response = await request(url);
          const data = typeof response?.json === 'function' ? (response.ok ? await response.json() : null) : response;
          if (Array.isArray(data?.types) && Array.isArray(data?.breeds)) return (entry.catalog = data);
        } catch { /* Keep the last catalog if the company's API cannot be reached. */ }
      }
      if (entry.catalog) return entry.catalog;
      const response = await fetch(fallback);
      if (!response.ok) throw new Error('Catálogo de raças indisponível.');
      return (entry.catalog = fromLegacy(await response.json()));
    })().catch(error => {
      if (requests.get(key) === entry) requests.delete(key);
      throw error;
    });
    requests.set(key, entry);
    return entry.promise;
  }

  function selectValue(select, value) {
    if (!select) return;
    value = String(value ?? '');
    const option = [...select.options].find(item => normalize(item.value) === normalize(value));
    if (!option && value) select.add(new Option(value, value));
    select.value = option?.value ?? value;
  }

  function fillTypes(select, catalog) {
    if (!select || !catalog || populated.get(select) === catalog) return;
    const value = select.value;
    const first = [...select.options].find(option => ['', 'todos'].includes(option.value))?.cloneNode(true) || new Option('Selecione', '');
    const current = [...select.options].find(option => option.value === value)?.textContent || value;
    select.replaceChildren(first, ...catalog.types.map(type => new Option(type.name, type.id)));
    if (value && ![...select.options].some(option => option.value === value)) select.add(new Option(current, value));
    select.value = value;
    populated.set(select, catalog);
  }

  function names(catalog, type = '', size = '') {
    const scoped = type && type !== 'todos';
    return [...new Set((catalog?.breeds || []).filter(row => (!scoped || row.type === type) && (!size || row.size === size)).map(row => row.name))]
      .sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }

  function applyBreed(catalog, breed, type, size) {
    const key = normalize(breed);
    if (!key || !type || !size) return;
    const matches = (catalog?.breeds || []).filter(row => normalize(row.name) === key);
    if (!matches.length) return;
    const selected = matches.filter(row => row.type === type.value);
    const options = selected.length ? selected : matches;
    if (new Set(options.map(row => row.type)).size !== 1) return;
    selectValue(type, options[0].type);
    const sizes = [...new Set(options.map(row => row.size).filter(Boolean))];
    if (sizes.length === 1) selectValue(size, sizes[0]);
  }

  const label = (catalog, id) => catalog?.types.find(type => type.id === id)?.name || labels[id] || id;
  globalThis.PetCatalog = { load, fillTypes, names, selectValue, applyBreed, normalize, fromLegacy, label };
})();
