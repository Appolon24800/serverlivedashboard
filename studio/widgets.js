/*
 * Widget type registry.
 *
 * Adding a widget type means adding an entry here: its editor form is generated
 * from `schema`, so the studio itself never hardcodes a per-type editor.
 * Each type provides:
 *   name / icon / description — shown in the "Add widget" picker
 *   defaults                  — merged into a new widget instance
 *   headless                  — true to drop the standard title row
 *   schema                    — editable fields, consumed by the editor sheet
 *   render(body, w, api)      — build the widget body once
 *   update(el, w, api)        — refresh live values (called every tick)
 */

import { View, drawStream } from './charts.js';

const PALETTE = [
  { value: '1', label: 'Red' },
  { value: '2', label: 'Indigo' },
  { value: '3', label: 'Teal' },
  { value: '4', label: 'Amber' },
  { value: '5', label: 'Pink' },
  { value: '6', label: 'Green' },
];

const $value = (el) => el.querySelector('[data-w-value]');

function levelOf(value, warnAt, critAt) {
  if (Number.isFinite(critAt) && value >= critAt) return 'crit';
  if (Number.isFinite(warnAt) && value >= warnAt) return 'warn';
  return 'ok';
}

export const WIDGET_TYPES = [
  {
    id: 'stat',
    name: 'Stat',
    icon: 'speed',
    description: 'A big live number with a unit',
    defaults: { source: '', unit: '', size: 'lg', decimals: null, warnAt: null, critAt: null, note: '' },
    schema: [
      { key: 'source', name: 'Source', type: 'source' },
      { key: 'unit', name: 'Unit', type: 'text', hint: 'Overrides the source unit' },
      { key: 'size', name: 'Value size', type: 'select', options: [
        { value: 'sm', label: 'Small' }, { value: 'md', label: 'Medium' },
        { value: 'lg', label: 'Large' }, { value: 'xl', label: 'Huge' },
      ] },
      { key: 'decimals', name: 'Decimals', type: 'number', min: 0, max: 3, hint: 'Blank: use the source' },
      { key: 'warnAt', name: 'Warn above', type: 'number', step: 'any' },
      { key: 'critAt', name: 'Critical above', type: 'number', step: 'any' },
      { key: 'note', name: 'Footnote', type: 'text' },
    ],
    render(body, w) {
      body.innerHTML = `<p class="value" data-w-value data-size="${w.size || 'lg'}">–</p><p class="value-note" data-w-note></p>`;
    },
    update(el, w, api) {
      const valueEl = $value(el);
      const noteEl = el.querySelector('[data-w-note]');
      const source = api.engine.get(w.source);
      valueEl.textContent = api.engine.format(w.source, w.decimals);
      valueEl.dataset.size = w.size || 'lg';
      valueEl.textContent = api.engine.format(w.source, w.decimals);
      const unit = w.unit || source?.def.unit || '';
      valueEl.dataset.unit = unit;
      valueEl.dataset.level = source ? levelOf(source.value, Number(w.warnAt), Number(w.critAt)) : 'none';
      noteEl.textContent = w.note ?? '';
      noteEl.hidden = !w.note;
    },
  },
  {
    id: 'chart',
    name: 'Chart',
    icon: 'timeline',
    description: 'Live line chart of a source',
    defaults: { source: '', color: '1', fill: true, axis: true },
    schema: [
      { key: 'source', name: 'Source', type: 'source' },
      { key: 'color', name: 'Color', type: 'select', options: PALETTE },
      { key: 'fill', name: 'Fill area', type: 'toggle' },
      { key: 'axis', name: 'Show axis', type: 'toggle' },
    ],
    render(body, w, api) {
      body.innerHTML = '<div class="chart"><canvas aria-hidden="true"></canvas></div>';
      const canvas = body.querySelector('canvas');
      w.$view = new View(canvas);
      w.$draw = () => {
        const source = api.engine.get(w.source);
        if (!source) return;
        drawStream(w.$view, [{ series: source.history, color: api.chartColor(w.color), wash: w.fill ? api.chartWash(w.color) : null }], {
          span: 120_000,
          min: source.min,
          max: source.max,
          axis: w.axis,
        });
      };
      w.$view.onResize = w.$draw;
    },
    update(el, w) {
      w.$draw?.();
    },
  },
  {
    id: 'gauge',
    name: 'Gauge',
    icon: 'device_thermostat',
    description: 'Circular progress around a value',
    defaults: { source: '', unit: '', decimals: null, warnAt: null, critAt: null },
    schema: [
      { key: 'source', name: 'Source', type: 'source' },
      { key: 'unit', name: 'Unit', type: 'text', hint: 'Overrides the source unit' },
      { key: 'decimals', name: 'Decimals', type: 'number', min: 0, max: 3, hint: 'Blank: use the source' },
      { key: 'warnAt', name: 'Warn above', type: 'number', step: 'any' },
      { key: 'critAt', name: 'Critical above', type: 'number', step: 'any' },
    ],
    render(body) {
      body.innerHTML = `
        <div class="ring" data-w-ring data-level="ok">
          <svg viewBox="0 0 120 120" aria-hidden="true">
            <circle class="ring-track" cx="60" cy="60" r="52" pathLength="100"/>
            <circle class="ring-fill" cx="60" cy="60" r="52" pathLength="100"/>
          </svg>
          <div class="ring-text">
            <p class="ring-value" data-w-value>–</p>
            <p class="ring-unit" data-w-unit></p>
          </div>
        </div>`;
    },
    update(el, w, api) {
      const source = api.engine.get(w.source);
      const ring = el.querySelector('[data-w-ring]');
      const fill = el.querySelector('.ring-fill');
      const unit = el.querySelector('[data-w-unit]');
      el.querySelector('[data-w-value]').textContent = api.engine.format(w.source, w.decimals);
      unit.textContent = w.unit || source?.def.unit || '';
      if (source) {
        const ratio = source.max > source.min ? (source.value - source.min) / (source.max - source.min) : 0;
        fill.style.strokeDasharray = `${Math.max(0, Math.min(100, ratio * 100))} 100`;
        ring.dataset.level = levelOf(source.value, Number(w.warnAt), Number(w.critAt));
      } else {
        fill.style.strokeDasharray = '0 100';
        ring.dataset.level = 'none';
      }
    },
  },
  {
    id: 'meter',
    name: 'Meter',
    icon: 'hard_drive',
    description: 'Material linear progress bar',
    defaults: { source: '', unit: '', showValue: true },
    schema: [
      { key: 'source', name: 'Source', type: 'source' },
      { key: 'unit', name: 'Unit', type: 'text', hint: 'Overrides the source unit' },
      { key: 'showValue', name: 'Show value', type: 'toggle' },
    ],
    render(body) {
      body.innerHTML = `
        <p class="meter-value" data-w-value>–</p>
        <div class="meter" data-w-meter><i></i><b></b></div>`;
    },
    update(el, w, api) {
      const source = api.engine.get(w.source);
      const valueEl = el.querySelector('[data-w-value]');
      const meter = el.querySelector('[data-w-meter]');
      valueEl.textContent = `${api.engine.format(w.source)} ${w.unit || source?.def.unit || ''}`.trim();
      valueEl.hidden = !w.showValue;
      const ratio = source && source.max > source.min ? (source.value - source.min) / (source.max - source.min) : 0;
      meter.style.setProperty('--p', Math.max(0, Math.min(1, ratio)));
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
        { value: 'plain', label: 'Plain' }, { value: 'page', label: 'Panel' },
      ] },
    ],
    render(body, w) {
      w.$clock = () => {
        const now = new Date();
        const clockEl = body.querySelector('[data-w-time]');
        const dateEl = body.querySelector('[data-w-date]');
        clockEl.textContent = now.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: w.seconds ? '2-digit' : undefined });
        if (dateEl) dateEl.textContent = now.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
      };
      body.innerHTML = `<div class="clock-body" data-w-style="${w.style || 'page'}">
        <p class="clock-time" data-w-time></p>
        <p class="clock-date" data-w-date hidden></p>
      </div>`;
      const dateEl = body.querySelector('[data-w-date]');
      dateEl.hidden = !w.date;
      w.$clock();
    },
    update(el, w) {
      w.$clock?.();
    },
  },
  {
    id: 'note',
    name: 'Note',
    icon: 'sticky_note_2',
    description: 'Free text on the board',
    defaults: { text: 'Write anything here.\nUse the editor to change it.' },
    schema: [
      { key: 'text', name: 'Text', type: 'textarea' },
    ],
    render(body, w) {
      body.innerHTML = `<div class="note-body"></div>`;
      body.querySelector('.note-body').textContent = w.text ?? '';
    },
    update() {},
  },
  {
    id: 'links',
    name: 'Quick links',
    icon: 'apps',
    description: 'A grid of shortcut tiles',
    defaults: { items: [
      { label: 'GitHub', icon: 'github', url: 'https://github.com' },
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
      body.innerHTML = '<div class="link-cells"></div>';
      const cells = body.querySelector('.link-cells');
      for (const item of w.items ?? []) {
        const link = document.createElement('a');
        link.className = 'link-cell';
        link.href = item.url || '#';
        link.target = '_blank';
        link.rel = 'noreferrer';
        link.innerHTML = `<svg class="ic" aria-hidden="true"><use href="#i-${item.icon || 'link'}"/></svg><span></span>`;
        link.querySelector('span').textContent = item.label ?? '';
        cells.append(link);
      }
    },
    update() {},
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
      body.innerHTML = '<dl class="list-rows"></dl>';
      const rows = body.querySelector('.list-rows');
      for (const item of w.items ?? []) {
        const row = document.createElement('div');
        const dt = document.createElement('dt');
        const dd = document.createElement('dd');
        dt.textContent = item.key ?? '';
        dd.textContent = item.value ?? '';
        row.append(dt, dd);
        rows.append(row);
      }
    },
    update() {},
  },
];

export const TYPES = Object.fromEntries(WIDGET_TYPES.map((type) => [type.id, type]));
