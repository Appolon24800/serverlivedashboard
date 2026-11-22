import { buildForm } from './forms.js';
import { closeOverlays, confirmDialog, openDialog, openSheet, toast } from './overlays.js';
import { SOURCE_SCHEMA, blankSource } from './sources.js';
import { $, button, el, icon } from './util.js';
import { WIDGET_TYPES, widgetType } from './widgets.js';

const BOARD_SCHEMA = [
  { key: 'title', name: 'Board title', type: 'text' },
  { key: 'columns', name: 'Columns', type: 'select', options: [2, 3, 4, 5, 6, 7, 8].map((n) => ({ value: n, label: `${n}` })) },
  { key: 'rowHeight', name: 'Row height (rem)', type: 'number', min: 6, max: 16, step: 0.5 },
];

const countOptions = (count, word) => Array.from({ length: count }, (_, i) => ({
  value: i + 1,
  label: `${i + 1} ${word}${i ? 's' : ''}`,
}));

const layoutSchema = (columns) => [
  { key: 'title', name: 'Title', type: 'text' },
  { key: 'icon', name: 'Icon', type: 'icon' },
  { key: 'span', name: 'Width (columns)', type: 'select', options: countOptions(columns, 'column') },
  { key: 'rows', name: 'Height (rows)', type: 'select', options: countOptions(4, 'row') },
];

const sheetBody = (id) => $(id).querySelector('.sheet-body');
const sourceTitle = (source) => `${source.label} · ${source.unit || 'no unit'}`;

export class Editor {
  constructor(store) {
    this.store = store;
    this.widgetId = null;

    const widgetSheet = $('widget-sheet');
    widgetSheet.querySelector('.sheet-duplicate').onclick = () => {
      this.duplicate(this.widgetId);
      closeOverlays();
    };
    widgetSheet.querySelector('.sheet-remove').onclick = () => {
      this.remove(this.widgetId);
      closeOverlays();
    };
    $('sources-sheet').querySelector('.sheet-add').onclick = () => {
      const source = blankSource();
      store.addSource(source);
      this.openSources(source.id);
    };
    $('btn-export').onclick = () => this.exportBoard();
    $('btn-import').onclick = () => $('import-file').click();
    $('btn-reset').onclick = () => this.resetBoard();
    $('import-file').onchange = (event) => {
      const file = event.target.files?.[0];
      if (file) this.importBoard(file);
      event.target.value = '';
    };

    store.subscribe(({ type }) => {
      if (type === 'replace') this.fillBoardForm();
    });
  }

  duplicate(id) {
    this.store.duplicateWidget(id);
    toast('Widget duplicated');
  }

  remove(id) {
    this.store.removeWidget(id);
    toast('Widget removed');
  }

  openWidget(id) {
    const { store } = this;
    const widget = store.widget(id);
    const type = widgetType(widget?.type);
    if (!type) return;
    this.widgetId = id;
    $('sheet-title').textContent = `Edit ${type.name.toLowerCase()}`;
    const onChange = (key, value) => store.updateWidget(id, { [key]: value });
    const { columns, sources } = store.board;
    const body = sheetBody('widget-sheet');
    body.replaceChildren(el('p', 'form-heading', 'Layout'), buildForm(layoutSchema(columns), widget, onChange));
    if (type.schema.length) body.append(el('p', 'form-heading', type.name), buildForm(type.schema, widget, onChange, sources));
    openSheet('widget-sheet');
  }

  openAdd() {
    const cards = $('add-dialog').querySelector('.type-cards');
    cards.replaceChildren(...WIDGET_TYPES.map((type) => this.typeCard(type)));
    openDialog('add-dialog');
  }

  typeCard(type) {
    const card = button('type-card', undefined, () => {
      const widget = this.store.addWidget(type);
      toast(`${type.name} added`);
      this.openWidget(widget.id);
    });
    card.append(icon(type.icon), el('span', 'type-name', type.name), el('span', 'type-desc', type.description));
    return card;
  }

  openSources(expandId = null) {
    const cards = this.store.board.sources.map((source) => this.sourceCard(source, source.id === expandId));
    sheetBody('sources-sheet').replaceChildren(...cards);
    openSheet('sources-sheet');
  }

  sourceCard(source, expanded) {
    const { store } = this;
    const card = el('div', 'source-card');
    const label = el('span', 'source-label', sourceTitle(source));
    const panel = el('div', 'source-editor');
    panel.hidden = !expanded;
    const head = button('source-head', undefined, () => { panel.hidden = !panel.hidden; });
    head.append(label, icon('arrow_drop_down'));

    const form = buildForm(SOURCE_SCHEMA, source, (key, value) => {
      store.updateSource(source.id, { [key]: value });
      label.textContent = sourceTitle(source);
    });
    const remove = button('btn btn-ghost btn-small', 'Delete source', async () => {
      if (!await confirmDialog(`Delete source “${source.label}”? Widgets using it will go blank.`, 'Delete')) return;
      store.removeSource(source.id);
      this.openSources();
    });
    panel.append(form, remove);
    card.append(head, panel);
    return card;
  }

  openBoard() {
    this.fillBoardForm();
    openSheet('board-sheet');
  }

  fillBoardForm() {
    const onChange = (key, value) => this.store.updateSettings({ [key]: value });
    sheetBody('board-sheet').replaceChildren(buildForm(BOARD_SCHEMA, this.store.board, onChange));
  }

  exportBoard() {
    const url = URL.createObjectURL(new Blob([this.store.toJson()], { type: 'application/json' }));
    const link = el('a');
    link.href = url;
    link.download = 'widget-studio-board.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('Board exported');
  }

  async importBoard(file) {
    try {
      this.store.importJson(await file.text());
      toast('Board imported');
    } catch {
      toast('Import failed: not a board file');
    }
  }

  async resetBoard() {
    if (!await confirmDialog('Reset the board to the starter layout? Your changes will be lost.', 'Reset')) return;
    this.store.reset();
    toast('Board reset');
  }
}
