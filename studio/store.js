import { DEFAULT_CONFIG } from './defaults.js';
import { clamp, uid } from './util.js';

const STORAGE_KEY = 'widget-studio:config:v1';
const MAX_ROWS = 4;
const FALLBACK = { title: 'My board', columns: 4, rowHeight: 9 };

const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const isBoard = (value) => isRecord(value)
  && Array.isArray(value.widgets) && value.widgets.every(isRecord)
  && Array.isArray(value.sources) && value.sources.every(isRecord);
const positive = (value, fallback) => (Number(value) > 0 ? Number(value) : fallback);

function fitWidget(widget, columns) {
  widget.span = clamp(Number(widget.span) || 1, 1, columns);
  widget.rows = clamp(Number(widget.rows) || 1, 1, MAX_ROWS);
  return widget;
}

/* Earlier builds saved runtime handles on widgets as $-prefixed keys. */
function dropRuntimeKeys(widget) {
  for (const key of Object.keys(widget)) {
    if (key.startsWith('$')) delete widget[key];
  }
}

function normalize(board) {
  if (typeof board.title !== 'string' || !board.title.trim()) board.title = FALLBACK.title;
  board.columns = positive(board.columns, FALLBACK.columns);
  board.rowHeight = positive(board.rowHeight, FALLBACK.rowHeight);
  for (const widget of board.widgets) {
    dropRuntimeKeys(widget);
    fitWidget(widget, board.columns);
  }
  return board;
}

function load() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (isBoard(parsed)) return normalize(parsed);
  } catch {
    /* Unreadable storage falls through to the starter board. */
  }
  return normalize(structuredClone(DEFAULT_CONFIG));
}

/* Listeners get { type, widget }: 'widget' for one widget, otherwise the whole board changed. */
export class BoardStore {
  constructor(onSave) {
    this.onSave = onSave;
    this.listeners = new Set();
    this.board = load();
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  commit(type, widget = null) {
    let saved = true;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.board));
    } catch {
      saved = false;
    }
    this.onSave(saved);
    for (const listener of this.listeners) listener({ type, widget });
  }

  widget(id) {
    return this.board.widgets.find((widget) => widget.id === id) ?? null;
  }

  addWidget(type) {
    const { board } = this;
    const widget = fitWidget({
      id: uid('w'),
      type: type.id,
      title: type.name,
      icon: type.icon,
      span: 1,
      rows: 1,
      ...structuredClone(type.defaults),
    }, board.columns);
    if (widget.source === '' && board.sources.length) widget.source = board.sources[0].id;
    board.widgets.push(widget);
    this.commit('layout');
    return widget;
  }

  updateWidget(id, patch) {
    const widget = this.widget(id);
    if (!widget) return;
    fitWidget(Object.assign(widget, patch), this.board.columns);
    this.commit('widget', widget);
  }

  duplicateWidget(id) {
    const widget = this.widget(id);
    if (!widget) return;
    const copy = { ...structuredClone(widget), id: uid('w'), title: `${widget.title ?? ''} copy`.trim() };
    this.board.widgets.splice(this.board.widgets.indexOf(widget) + 1, 0, copy);
    this.commit('layout');
  }

  removeWidget(id) {
    this.board.widgets = this.board.widgets.filter((widget) => widget.id !== id);
    this.commit('layout');
  }

  /* With no target the widget moves to the end of the board. */
  moveWidget(id, targetId, before) {
    const widget = this.widget(id);
    if (!widget || id === targetId) return;
    const rest = this.board.widgets.filter((item) => item.id !== id);
    const target = rest.findIndex((item) => item.id === targetId);
    rest.splice(target < 0 ? rest.length : target + (before ? 0 : 1), 0, widget);
    this.board.widgets = rest;
    this.commit('layout');
  }

  addSource(source) {
    this.board.sources.push(source);
    this.commit('sources');
  }

  updateSource(id, patch) {
    const source = this.board.sources.find((item) => item.id === id);
    if (!source) return;
    Object.assign(source, patch);
    this.commit('sources');
  }

  removeSource(id) {
    this.board.sources = this.board.sources.filter((source) => source.id !== id);
    this.commit('sources');
  }

  updateSettings(patch) {
    const { board } = this;
    Object.assign(board, patch);
    board.title = String(board.title ?? '').trim() || FALLBACK.title;
    board.columns = clamp(Number(board.columns) || FALLBACK.columns, 2, 8);
    board.rowHeight = clamp(Number(board.rowHeight) || FALLBACK.rowHeight, 6, 16);
    for (const widget of board.widgets) fitWidget(widget, board.columns);
    this.commit('settings');
  }

  importJson(text) {
    const parsed = JSON.parse(text);
    if (!isBoard(parsed)) throw new Error('Not a board file');
    this.board = normalize(parsed);
    this.commit('replace');
  }

  reset() {
    this.board = normalize(structuredClone(DEFAULT_CONFIG));
    this.commit('replace');
  }

  toJson() {
    return JSON.stringify(this.board, null, 2);
  }
}
