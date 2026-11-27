/*
 * Widget type registry. Adding a type means adding one entry here: the picker
 * and the editor form are generated from it.
 *
 *   name, icon, description  shown in the "Add widget" picker
 *   defaults                 merged into a new widget
 *   headless                 true to drop the standard title row
 *   schema                   editable fields, see forms.js
 *   render(body, w, ctx)     builds the body and may return a function called
 *                            on every tick. ctx is { engine, onDispose }.
 *
 * Runtime state stays in render's closure: `w` is saved to the board as is.
 */

import { View, drawStream, lineColor, lineWash } from './charts.js';
import { el, icon } from './util.js';

const CHART_SPAN_MS = 120_000;
const UNSAFE_PROTOCOLS = new Set(['javascript:', 'data:', 'vbscript:']);

const PALETTE = [
  { value: '1', label: 'Red' },
  { value: '2', label: 'Indigo' },
  { value: '3', label: 'Teal' },
  { value: '4', label: 'Amber' },
  { value: '5', label: 'Pink' },
  { value: '6', label: 'Green' },
];

const SOURCE_FIELD = { key: 'source', name: 'Source', type: 'source' };
const UNIT_FIELD = { key: 'unit', name: 'Unit', type: 'text', hint: 'Overrides the source unit' };
const DECIMALS_FIELD = { key: 'decimals', name: 'Decimals', type: 'number', min: 0, max: 3, hint: 'Blank: use the source' };
const WARN_FIELD = { key: 'warnAt', name: 'Warn above', type: 'number', step: 'any' };
const CRIT_FIELD = { key: 'critAt', name: 'Critical above', type: 'number', step: 'any' };

const unitOf = (w, source) => w.unit || source?.def.unit || '';
const itemsOf = (w) => (Array.isArray(w.items) ? w.items.filter(Boolean) : []);
const threshold = (value) => (value === null || value === undefined || value === '' ? NaN : Number(value));

function levelOf(source, w) {
  if (!source) return 'none';
  if (source.value >= threshold(w.critAt)) return 'crit';
  if (source.value >= threshold(w.warnAt)) return 'warn';
  return 'ok';
}

/* Boards can be imported from a file, so a link must not be able to run script. */
function safeHref(url) {
  if (!url) return '#';
  try {
    return UNSAFE_PROTOCOLS.has(new URL(url, location.href).protocol) ? '#' : url;
  } catch {
    return url;
  }
}

export const WIDGET_TYPES = [
  {
    id: 'stat',
    name: 'Stat',
    icon: 'speed',
    description: 'A big live number with a unit',
    defaults: { source: '', unit: '', size: 'lg', decimals: null, warnAt: null, critAt: null, note: '' },
    schema: [
      SOURCE_FIELD,
      UNIT_FIELD,
      { key: 'size', name: 'Value size', type: 'select', options: [
        { value: 'sm', label: 'Small' },
        { value: 'md', label: 'Medium' },
        { value: 'lg', label: 'Large' },
        { value: 'xl', label: 'Huge' },
      ] },
      DECIMALS_FIELD,
      WARN_FIELD,
      CRIT_FIELD,
      { key: 'note', name: 'Footnote', type: 'text' },
    ],
    render(body, w, { engine }) {
      const value = el('p', 'value', '–');
      value.dataset.size = w.size || 'lg';
      const note = el('p', 'value-note', w.note ?? '');
      note.hidden = !w.note;
      body.append(value, note);
      return () => {
        const source = engine.get(w.source);
        value.textContent = engine.format(w.source, w.decimals);
        value.dataset.unit = unitOf(w, source);
        value.dataset.level = levelOf(source, w);
      };
    },
  },
  {
    id: 'chart',
    name: 'Chart',
    icon: 'timeline',
    description: 'Live line chart of a source',
    defaults: { source: '', color: '1', fill: true, axis: true },
    schema: [
      SOURCE_FIELD,
      { key: 'color', name: 'Color', type: 'select', options: PALETTE },
      { key: 'fill', name: 'Fill area', type: 'toggle' },
      { key: 'axis', name: 'Show axis', type: 'toggle' },
    ],
    render(body, w, { engine, onDispose }) {
      const wrap = el('div', 'chart');
      const canvas = el('canvas');
      canvas.setAttribute('aria-hidden', 'true');
      wrap.append(canvas);
      body.append(wrap);
      const draw = () => {
        const source = engine.get(w.source);
        if (!source) {
          view.clear();
          return;
        }
        const line = { series: source.history, color: lineColor(w.color), wash: w.fill ? lineWash(w.color) : null };
        drawStream(view, [line], { span: CHART_SPAN_MS, min: source.min, max: source.max, axis: w.axis });
      };
      const view = new View(canvas, draw);
      onDispose(() => view.dispose());
      return draw;
    },
  },
  {
    id: 'gauge',
    name: 'Gauge',
    icon: 'device_thermostat',
    description: 'Circular progress around a value',
    defaults: { source: '', unit: '', decimals: null, warnAt: null, critAt: null },
    schema: [SOURCE_FIELD, UNIT_FIELD, DECIMALS_FIELD, WARN_FIELD, CRIT_FIELD],
    render(body, w, { engine }) {
      const ring = el('div', 'ring');
      ring.innerHTML = `
        <svg viewBox="0 0 120 120" aria-hidden="true">
          <circle class="ring-track" cx="60" cy="60" r="52" pathLength="100"/>
          <circle class="ring-fill" cx="60" cy="60" r="52" pathLength="100"/>
        </svg>`;
      const fill = ring.querySelector('.ring-fill');
      const text = el('div', 'ring-text');
      const value = el('p', 'ring-value', '–');
      const unit = el('p', 'ring-unit');
      text.append(value, unit);
      ring.append(text);
      body.append(ring);
      return () => {
        const source = engine.get(w.source);
        value.textContent = engine.format(w.source, w.decimals);
        unit.textContent = unitOf(w, source);
        fill.style.strokeDasharray = `${(source?.ratio ?? 0) * 100} 100`;
        ring.dataset.level = levelOf(source, w);
      };
    },
  },
  {
    id: 'meter',
    name: 'Meter',
    icon: 'hard_drive',
    description: 'Material linear progress bar',
    defaults: { source: '', unit: '', showValue: true },
    schema: [
      SOURCE_FIELD,
      UNIT_FIELD,
      { key: 'showValue', name: 'Show value', type: 'toggle' },
    ],
    render(body, w, { engine }) {
      const value = el('p', 'meter-value', '–');
      value.hidden = !w.showValue;
      const meter = el('div', 'meter');
      meter.append(el('i'), el('b'));
      body.append(value, meter);
      return () => {
        const source = engine.get(w.source);
        value.textContent = `${engine.format(w.source)} ${unitOf(w, source)}`.trim();
        meter.style.setProperty('--p', source?.ratio ?? 0);
      };
    },
  },
  {
    id: 'clock',
    name: 'Clock',
    icon: 'schedule',
    description: 'Time and date',
    headless: true,
    defaults: { seconds: true, date: true, style: 'page' },
    schema: [
      { key: 'seconds', name: 'Show seconds', type: 'toggle' },
      { key: 'date', name: 'Show date', type: 'toggle' },
      { key: 'style', name: 'Style', type: 'select', options: [
        { value: 'plain', label: 'Plain' },
        { value: 'page', label: 'Panel' },
      ] },
    ],
    render(body, w) {
      const wrap = el('div', 'clock-body');
      wrap.dataset.style = w.style || 'page';
      const time = el('p', 'clock-time');
      const date = el('p', 'clock-date');
      date.hidden = !w.date;
      wrap.append(time, date);
      body.append(wrap);
      return () => {
        const now = new Date();
        time.textContent = now.toLocaleTimeString(undefined, {
          hour: '2-digit', minute: '2-digit', second: w.seconds ? '2-digit' : undefined, hourCycle: 'h23',
        });
        date.textContent = now.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
      };
    },
  },
  {
    id: 'note',
    name: 'Note',
    icon: 'sticky_note_2',
    description: 'Free text on the board',
    defaults: { text: 'Write anything here.\nUse the editor to change it.' },
    schema: [{ key: 'text', name: 'Text', type: 'textarea' }],
    render(body, w) {
      body.append(el('div', 'note-body', w.text ?? ''));
    },
  },
  {
    id: 'links',
    name: 'Quick links',
    icon: 'apps',
    description: 'A grid of shortcut tiles',
    defaults: { items: [
      { label: 'GitHub', icon: 'commit', url: 'https://github.com' },
      { label: 'Docs', icon: 'terminal', url: 'https://developer.mozilla.org' },
      { label: 'Status', icon: 'check_circle', url: 'https://www.githubstatus.com' },
    ] },
    schema: [
      { key: 'items', name: 'Links', type: 'repeater', itemLabel: 'Link', fields: [
        { key: 'label', name: 'Label', type: 'text' },
        { key: 'icon', name: 'Icon', type: 'icon' },
        { key: 'url', name: 'URL', type: 'text' },
      ] },
    ],
    render(body, w) {
      const cells = el('div', 'link-cells');
      for (const item of itemsOf(w)) {
        const link = el('a', 'link-cell');
        link.href = safeHref(item.url);
        link.target = '_blank';
        link.rel = 'noreferrer';
        link.append(icon(item.icon || 'link'), el('span', '', item.label ?? ''));
        cells.append(link);
      }
      body.append(cells);
    },
  },
  {
    id: 'list',
    name: 'List',
    icon: 'list',
    description: 'Label / value rows',
    defaults: { items: [
      { key: 'Kernel', value: '6.12.4' },
      { key: 'Uptime', value: '42 days' },
      { key: 'Host', value: 'holly' },
    ] },
    schema: [
      { key: 'items', name: 'Rows', type: 'repeater', itemLabel: 'Row', fields: [
        { key: 'key', name: 'Label', type: 'text' },
        { key: 'value', name: 'Value', type: 'text' },
      ] },
    ],
    render(body, w) {
      const rows = el('dl', 'list-rows');
      for (const item of itemsOf(w)) {
        const row = el('div');
        row.append(el('dt', '', item.key ?? ''), el('dd', '', item.value ?? ''));
        rows.append(row);
      }
      body.append(rows);
    },
  },
];

const TYPES = new Map(WIDGET_TYPES.map((type) => [type.id, type]));
export const widgetType = (id) => TYPES.get(id) ?? null;
