/*
 * Widget Studio — a small board where every widget, source and layout detail
 * lives in a user-editable config (localStorage), never in the markup.
 */

import { DEFAULT_CONFIG } from './defaults.js';
import { WIDGET_TYPES, TYPES } from './widgets.js';
import { SourceEngine, SOURCE_SCHEMA, blankSource } from './sources.js';

const STORAGE_KEY = 'widget-studio:config:v1';
const $ = (id) => document.getElementById(id);

const ICON_IDS = [...document.querySelectorAll('.sprite symbol')].map((symbol) => symbol.id.slice(2));

const cssVar = (name, fallback) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
const CHART_VARS = { 1: cssVar('--chart-1', '#ef3b3a'), 2: cssVar('--chart-2', '#8286dc'), 3: cssVar('--chart-3', '#2a9d8f'), 4: cssVar('--chart-4', '#b98a48'), 5: cssVar('--chart-5', '#ff897f'), 6: cssVar('--chart-6', '#96d866') };
const chartColor = (key) => CHART_VARS[key] ?? CHART_VARS[1];
const chartWash = (key) => `${chartColor(key)}30`;

let config = loadConfig();
let engine = new SourceEngine(config.sources);
let editing = false;
let dragId = null;

const grid = $('grid');

const api = {
  engine,
  chartColor,
  chartWash,
};

function uid() {
  return `w${Math.random().toString(36).slice(2, 8)}`;
}

function loadConfig() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return structuredClone(DEFAULT_CONFIG);
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed.widgets) || !Array.isArray(parsed.sources)) throw new Error('bad shape');
    return parsed;
  } catch {
    return structuredClone(DEFAULT_CONFIG);
  }
}

function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
    flashStatus('Saved', 'ok');
  } catch {
    flashStatus('Save failed', 'crit');
  }
}

let statusTimer = 0;
function flashStatus(text, state) {
  const status = $('status');
  status.dataset.state = state;
  $('status-text').textContent = text;
  status.hidden = false;
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => { status.hidden = true; }, 1600);
}

let toastTimer = 0;
function toast(text) {
  const el = $('toast');
  el.textContent = text;
  el.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('on'), 2200);
}

function confirmDialog(message, confirmLabel = 'Confirm') {
  return new Promise((resolve) => {
    const wrap = $('confirm');
    $('confirm-message').textContent = message;
    $('confirm-ok').textContent = confirmLabel;
    wrap.hidden = false;
    const close = (result) => {
      wrap.hidden = true;
      $('confirm-ok').onclick = null;
      $('confirm-cancel').onclick = null;
      resolve(result);
    };
    $('confirm-ok').onclick = () => close(true);
    $('confirm-cancel').onclick = () => close(false);
  });
}

/* ---------- Grid ---------- */

function clampSpan(widget) {
  widget.span = Math.max(1, Math.min(Number(widget.span) || 1, config.columns));
  widget.rows = Math.max(1, Math.min(Number(widget.rows) || 1, 4));
  return widget;
}

function widgetById(id) {
  return config.widgets.find((widget) => widget.id === id) ?? null;
}

function renderWidget(widget) {
  const type = TYPES[widget.type];
  const article = document.createElement('article');
  article.className = `panel widget w-${widget.type}`;
  article.dataset.id = widget.id;
  article.setAttribute('aria-label', widget.title || type?.name || widget.type);
  clampSpan(widget);
  article.style.setProperty('--c', widget.span);
  article.style.setProperty('--r', widget.rows);

  if (!type) {
    article.innerHTML = `<div class="head"><h2 class="label"><svg class="ic" aria-hidden="true"><use href="#i-warning"/></svg><span>Unknown widget</span></h2></div>
      <p class="value-note">Type “${widget.type}” is not installed.</p>`;
    return article;
  }

  if (!type.headless) {
    const head = document.createElement('div');
    head.className = 'head';
    head.innerHTML = `<h2 class="label"><svg class="ic" aria-hidden="true"><use href="#i-${widget.icon || type.icon}"/></svg><span></span></h2>
      <span class="head-note" data-w-source hidden></span>`;
    head.querySelector('.label span').textContent = widget.title ?? '';
    article.append(head);
  }

  const body = document.createElement('div');
  body.className = 'w-body';
  article.append(body);
  type.render(body, widget, api);
  type.update(body, widget, api);
  syncHeadNote(article, widget);

  article.addEventListener('dblclick', () => openWidgetEditor(widget.id));
  if (editing) attachTools(article, widget);

  return article;
}

function syncHeadNote(article, widget) {
  const note = article.querySelector('[data-w-source]');
  if (!note) return;
  const source = engine.get(widget.source);
  note.hidden = !source || source.def.label === widget.title;
  note.textContent = source ? source.def.label : '';
}

function render() {
  grid.innerHTML = '';
  document.body.style.setProperty('--row', `${config.rowHeight}rem`);
  grid.style.setProperty('--cols', config.columns);
  for (const widget of config.widgets) grid.append(renderWidget(widget));
  if (!config.widgets.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.innerHTML = `<p>This board is empty.</p><button class="btn btn-primary" type="button">Add a widget</button>`;
    empty.querySelector('button').onclick = () => openAddDialog();
    grid.append(empty);
  }
  $('count-chip').textContent = `${config.widgets.length} widgets · ${config.sources.length} sources`;
  document.title = `${config.title} · Widget Studio`;
  $('title').textContent = config.title;
}

function refreshWidget(widget) {
  grid.querySelector(`[data-id="${widget.id}"]`)?.replaceWith(renderWidget(widget));
}

function updateAll() {
  for (const widget of config.widgets) {
    const el = grid.querySelector(`[data-id="${widget.id}"]`);
    if (!el) continue;
    TYPES[widget.type]?.update(el.querySelector('.w-body'), widget, api);
    syncHeadNote(el, widget);
  }
}

engine.subscribe(() => updateAll());

/* ---------- Edit mode ---------- */

function attachTools(article, widget) {
  const tools = document.createElement('div');
  tools.className = 'w-tools';
  const button = (icon, label, handler) => {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'tbtn';
    el.title = label;
    el.setAttribute('aria-label', label);
    el.innerHTML = `<svg class="ic" aria-hidden="true"><use href="#i-${icon}"/></svg>`;
    el.onclick = handler;
    return el;
  };

  const handle = button('drag_indicator', 'Drag to move', () => {});
  handle.classList.add('w-handle');
  handle.addEventListener('pointerdown', () => { article.draggable = true; });
  handle.addEventListener('pointerup', () => { article.draggable = false; });

  tools.append(
    handle,
    button('edit', 'Edit', () => openWidgetEditor(widget.id)),
    button('content_copy', 'Duplicate', () => duplicateWidget(widget.id)),
    button('delete', 'Remove', () => removeWidget(widget.id)),
  );
  article.append(tools);

  article.addEventListener('dragstart', (event) => {
    dragId = widget.id;
    event.dataTransfer.setData('text/plain', widget.id);
    event.dataTransfer.effectAllowed = 'move';
    article.classList.add('dragging');
  });
  article.addEventListener('dragend', () => {
    dragId = null;
    article.draggable = false;
    article.classList.remove('dragging');
    clearDropMarkers();
  });
  article.addEventListener('dragover', (event) => {
    if (!dragId || dragId === widget.id) return;
    event.preventDefault();
    const before = event.clientX < article.getBoundingClientRect().left + article.offsetWidth / 2;
    clearDropMarkers();
    article.classList.add(before ? 'drop-before' : 'drop-after');
  });
  article.addEventListener('dragleave', () => article.classList.remove('drop-before', 'drop-after'));
  article.addEventListener('drop', (event) => {
    event.preventDefault();
    const before = article.classList.contains('drop-before');
    clearDropMarkers();
    moveWidget(dragId, widget.id, before);
  });
}

grid.addEventListener('dragover', (event) => {
  if (dragId && !event.target.closest('.widget')) event.preventDefault();
});
grid.addEventListener('drop', (event) => {
  if (!dragId || event.target.closest('.widget')) return;
  event.preventDefault();
  moveWidget(dragId, null, false);
});

function clearDropMarkers() {
  grid.querySelectorAll('.drop-before, .drop-after').forEach((el) => el.classList.remove('drop-before', 'drop-after'));
}

function moveWidget(id, beforeId, before) {
  const widget = widgetById(id);
  if (!widget) return;
  config.widgets = config.widgets.filter((item) => item.id !== id);
  if (!beforeId) {
    config.widgets.push(widget);
  } else {
    const index = config.widgets.findIndex((item) => item.id === beforeId);
    config.widgets.splice(before ? index : index + 1, 0, widget);
  }
  save();
  render();
}

function duplicateWidget(id) {
  const widget = widgetById(id);
  if (!widget) return;
  const copy = clampSpan({ ...structuredClone(widget), id: uid(), title: `${widget.title} copy` });
  config.widgets.splice(config.widgets.indexOf(widget) + 1, 0, copy);
  save();
  render();
  toast('Widget duplicated');
}

function removeWidget(id) {
  config.widgets = config.widgets.filter((widget) => widget.id !== id);
  save();
  render();
  toast('Widget removed');
}

function setEditing(on) {
  editing = on;
  document.body.classList.toggle('editing', on);
  $('btn-edit').innerHTML = on
    ? '<svg class="ic" aria-hidden="true"><use href="#i-check_circle"/></svg>Done'
    : '<svg class="ic" aria-hidden="true"><use href="#i-edit"/></svg>Edit layout';
  closeOverlays();
  render();
}

/* ---------- Form builder ---------- */

function fieldRow(field, value, onChange) {
  const row = document.createElement('label');
  row.className = 'field';
  const name = document.createElement('span');
  name.className = 'field-name';
  name.textContent = field.name;
  row.append(name);

  let input;
  if (field.type === 'select' || field.type === 'source' || field.type === 'icon') {
    input = document.createElement('select');
    const options = field.type === 'source'
      ? [{ value: '', label: '— none —' }, ...config.sources.map((source) => ({ value: source.id, label: source.label }))]
      : field.type === 'icon'
        ? ICON_IDS.map((id) => ({ value: id, label: id }))
        : field.options;
    for (const option of options) {
      const el = document.createElement('option');
      el.value = option.value;
      el.textContent = option.label;
      input.append(el);
    }
    input.value = value ?? '';
    input.oninput = () => onChange(input.value);
  } else if (field.type === 'toggle') {
    input = document.createElement('input');
    input.type = 'checkbox';
    input.className = 'switch';
    input.checked = Boolean(value);
    input.oninput = () => onChange(input.checked);
    row.classList.add('field-toggle');
  } else if (field.type === 'textarea') {
    input = document.createElement('textarea');
    input.value = value ?? '';
    input.oninput = () => onChange(input.value);
  } else if (field.type === 'number') {
    input = document.createElement('input');
    input.type = 'number';
    if (field.step) input.step = field.step;
    if (field.min !== undefined) input.min = field.min;
    if (field.max !== undefined) input.max = field.max;
    input.value = value ?? '';
    input.placeholder = 'auto';
    input.oninput = () => {
      const parsed = input.value === '' ? null : Number(input.value);
      onChange(Number.isFinite(parsed) ? parsed : null);
    };
  } else {
    input = document.createElement('input');
    input.type = 'text';
    input.value = value ?? '';
    input.oninput = () => onChange(input.value);
  }

  if (field.hint) {
    const hint = document.createElement('span');
    hint.className = 'field-hint';
    hint.textContent = field.hint;
    row.append(hint);
  }
  row.append(input);
  return row;
}

function buildForm(schema, values, onFieldChange) {
  const form = document.createElement('div');
  form.className = 'form';
  for (const field of schema) {
    if (field.type === 'repeater') {
      const block = document.createElement('div');
      block.className = 'repeater';
      const title = document.createElement('p');
      title.className = 'field-name';
      title.textContent = field.name;
      block.append(title);
      const items = values[field.key] ?? [];
      const rebuild = () => {
        block.querySelectorAll('.repeater-item').forEach((el) => el.remove());
        items.forEach((item, index) => {
          const card = document.createElement('div');
          card.className = 'repeater-item';
          for (const sub of field.fields) {
            card.append(fieldRow(sub, item[sub.key], (value) => {
              item[sub.key] = value;
              onFieldChange(field.key, items);
            }));
          }
          const remove = document.createElement('button');
          remove.type = 'button';
          remove.className = 'btn btn-ghost btn-small';
          remove.textContent = 'Remove';
          remove.onclick = () => {
            items.splice(index, 1);
            onFieldChange(field.key, items);
            rebuild();
          };
          card.append(remove);
          block.append(card);
        });
        const add = document.createElement('button');
        add.type = 'button';
        add.className = 'btn btn-small';
        add.textContent = `Add ${field.itemLabel.toLowerCase()}`;
        add.onclick = () => {
          const blank = Object.fromEntries(field.fields.map((sub) => [sub.key, '']));
          items.push(blank);
          onFieldChange(field.key, items);
          rebuild();
        };
        block.append(add);
      };
      rebuild();
      form.append(block);
      continue;
    }
    form.append(fieldRow(field, values[field.key], (value) => {
      values[field.key] = value;
      onFieldChange(field.key, value);
    }));
  }
  return form;
}

/* ---------- Widget editor sheet ---------- */

function openSheet(id) {
  closeOverlays();
  const sheet = $(id);
  sheet.classList.add('on');
  $('scrim').classList.add('on');
}

function closeOverlays() {
  document.querySelectorAll('.sheet.on').forEach((sheet) => sheet.classList.remove('on'));
  $('scrim').classList.remove('on');
  $('add-dialog').hidden = true;
  $('confirm').hidden = true;
}

function openWidgetEditor(id) {
  const widget = widgetById(id);
  const type = TYPES[widget.type];
  const sheet = $('widget-sheet');
  const body = sheet.querySelector('.sheet-body');
  body.innerHTML = '';
  $('sheet-title').textContent = `Edit ${type.name.toLowerCase()}`;

  const onChange = () => {
    clampSpan(widget);
    refreshWidget(widget);
    save();
  };

  const common = [
    { key: 'title', name: 'Title', type: 'text' },
    { key: 'icon', name: 'Icon', type: 'icon' },
    { key: 'span', name: 'Width (columns)', type: 'select', options: Array.from({ length: config.columns }, (_, i) => ({ value: i + 1, label: `${i + 1} column${i ? 's' : ''}` })) },
    { key: 'rows', name: 'Height (rows)', type: 'select', options: [1, 2, 3, 4].map((n) => ({ value: n, label: `${n} row${n > 1 ? 's' : ''}` })) },
  ];

  const layoutHeading = document.createElement('p');
  layoutHeading.className = 'form-heading';
  layoutHeading.textContent = 'Layout';
  body.append(layoutHeading, buildForm(common, widget, onChange));

  if (type.schema.length) {
    const typeHeading = document.createElement('p');
    typeHeading.className = 'form-heading';
    typeHeading.textContent = type.name;
    body.append(typeHeading, buildForm(type.schema, widget, onChange));
  }

  sheet.querySelector('.sheet-duplicate').onclick = () => { duplicateWidget(id); closeOverlays(); };
  sheet.querySelector('.sheet-remove').onclick = () => { removeWidget(id); closeOverlays(); };
  openSheet('widget-sheet');
}

/* ---------- Sources sheet ---------- */

function openSourcesSheet() {
  const sheet = $('sources-sheet');
  const list = sheet.querySelector('.sheet-body');
  list.innerHTML = '';

  const commit = () => {
    engine.setSources(config.sources);
    save();
    render();
  };

  for (const source of config.sources) {
    const card = document.createElement('div');
    card.className = 'source-card';
    const head = document.createElement('button');
    head.type = 'button';
    head.className = 'source-head';
    head.innerHTML = `<span class="source-label"></span><svg class="ic" aria-hidden="true"><use href="#i-arrow_drop_down"/></svg>`;
    head.querySelector('.source-label').textContent = `${source.label} · ${source.unit || 'no unit'}`;
    card.append(head);

    const editor = document.createElement('div');
    editor.className = 'source-editor';
    editor.hidden = true;
    editor.append(buildForm(SOURCE_SCHEMA, source, () => {
      head.querySelector('.source-label').textContent = `${source.label} · ${source.unit || 'no unit'}`;
      commit();
    }));
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'btn btn-ghost btn-small';
    remove.textContent = 'Delete source';
    remove.onclick = async () => {
      if (await confirmDialog(`Delete source “${source.label}”? Widgets using it will go blank.`, 'Delete')) {
        config.sources = config.sources.filter((item) => item.id !== source.id);
        commit();
        openSourcesSheet();
      }
    };
    editor.append(remove);
    head.onclick = () => { editor.hidden = !editor.hidden; };
    card.append(editor);
    list.append(card);
  }

  const add = sheet.querySelector('.sheet-add');
  add.onclick = () => {
    const source = blankSource();
    config.sources.push(source);
    commit();
    openSourcesSheet();
    list.querySelector(`.source-card:last-child .source-head`)?.click();
  };
  openSheet('sources-sheet');
}

/* ---------- Board settings sheet ---------- */

function openBoardSheet() {
  const sheet = $('board-sheet');
  const body = sheet.querySelector('.sheet-body');
  body.innerHTML = '';
  const onChange = () => {
    config.title = config.title.trim() || 'My board';
    config.columns = Math.max(2, Math.min(8, Number(config.columns) || 4));
    config.rowHeight = Math.max(6, Math.min(16, Number(config.rowHeight) || 9));
    save();
    render();
  };
  body.append(buildForm([
    { key: 'title', name: 'Board title', type: 'text' },
    { key: 'columns', name: 'Columns', type: 'select', options: [2, 3, 4, 5, 6, 7, 8].map((n) => ({ value: n, label: `${n}` })) },
    { key: 'rowHeight', name: 'Row height (rem)', type: 'number', min: 6, max: 16, step: 0.5 },
  ], config, onChange));
  openSheet('board-sheet');
}

/* ---------- Add-widget dialog ---------- */

function openAddDialog() {
  const dialog = $('add-dialog');
  const cards = dialog.querySelector('.type-cards');
  cards.innerHTML = '';
  for (const type of WIDGET_TYPES) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'type-card';
    card.innerHTML = `<svg class="ic" aria-hidden="true"><use href="#i-${type.icon}"/></svg>
      <span class="type-name">${type.name}</span><span class="type-desc">${type.description}</span>`;
    card.onclick = () => {
      const widget = { id: uid(), type: type.id, title: type.name, icon: type.icon, span: 1, rows: 1, ...structuredClone(type.defaults) };
      if (widget.source === '' && config.sources.length) widget.source = config.sources[0].id;
      clampSpan(widget);
      config.widgets.push(widget);
      save();
      render();
      closeOverlays();
      toast(`${type.name} added`);
      openWidgetEditor(widget.id);
    };
    cards.append(card);
  }
  closeOverlays();
  dialog.hidden = false;
  $('scrim').classList.add('on');
}

/* ---------- Export / import / reset ---------- */

function exportConfig() {
  const blob = new Blob([JSON.stringify(config, null, 2)], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = 'widget-studio-board.json';
  link.click();
  URL.revokeObjectURL(link.href);
  toast('Board exported');
}

function importConfig(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(reader.result);
      if (!Array.isArray(parsed.widgets) || !Array.isArray(parsed.sources)) throw new Error('bad shape');
      config = parsed;
      engine.setSources(config.sources);
      save();
      render();
      toast('Board imported');
    } catch {
      toast('Import failed: not a board file');
    }
  };
  reader.readAsText(file);
}

/* ---------- Wiring ---------- */

$('btn-edit').onclick = () => setEditing(!editing);
$('btn-add').onclick = () => openAddDialog();
$('fab-add').onclick = () => openAddDialog();
$('btn-sources').onclick = () => openSourcesSheet();
$('btn-board').onclick = () => openBoardSheet();
$('btn-export').onclick = () => exportConfig();
$('btn-import').onclick = () => $('import-file').click();
$('btn-reset').onclick = async () => {
  if (await confirmDialog('Reset the board to the starter layout? Your changes will be lost.', 'Reset')) {
    config = structuredClone(DEFAULT_CONFIG);
    engine.setSources(config.sources);
    save();
    render();
    toast('Board reset');
  }
};
$('import-file').onchange = (event) => {
  const file = event.target.files?.[0];
  if (file) importConfig(file);
  event.target.value = '';
};
$('scrim').onclick = () => closeOverlays();
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeOverlays();
});

function tickBar() {
  const now = new Date();
  $('clock').textContent = now.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  $('date').textContent = now.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
}
setInterval(tickBar, 1000);
tickBar();

render();
