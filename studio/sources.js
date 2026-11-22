import { clamp, uid } from './util.js';

const TICK_MS = 1000;
const HISTORY = 120;
const PULL = 0.12;

const num = (value, fallback) => (Number.isFinite(value) ? value : fallback);

export const SOURCE_SCHEMA = [
  { key: 'label', name: 'Name', type: 'text' },
  { key: 'kind', name: 'Kind', type: 'select', options: [
    { value: 'walk', label: 'Live (random walk)' },
    { value: 'static', label: 'Fixed value' },
  ] },
  { key: 'value', name: 'Value', type: 'number', step: 'any' },
  { key: 'mean', name: 'Average', type: 'number', step: 'any', hint: 'Where the walk tends to settle' },
  { key: 'noise', name: 'Noise', type: 'number', step: 'any', hint: 'Random movement per tick' },
  { key: 'min', name: 'Minimum', type: 'number', step: 'any' },
  { key: 'max', name: 'Maximum', type: 'number', step: 'any' },
  { key: 'unit', name: 'Unit', type: 'text' },
  { key: 'decimals', name: 'Decimals', type: 'number', min: 0, max: 3 },
];

export function blankSource() {
  return {
    id: uid('s'),
    label: 'New source',
    kind: 'walk',
    value: 50,
    mean: 50,
    noise: 5,
    min: 0,
    max: 100,
    unit: '',
    decimals: 0,
  };
}

class LiveSource {
  constructor(def) {
    this.def = def;
    this.min = num(def.min, 0);
    this.max = num(def.max, 100);
    this.value = clamp(num(def.value, num(def.mean, (this.min + this.max) / 2)), this.min, this.max);
    this.history = [];
    /* Primed so charts are full on first paint. */
    const now = Date.now();
    const steps = def.kind === 'walk' ? HISTORY : 1;
    for (let i = steps; i > 0; i -= 1) {
      this.step();
      this.history.push({ t: now - i * TICK_MS, v: this.value });
    }
  }

  get ratio() {
    return this.max > this.min ? clamp((this.value - this.min) / (this.max - this.min), 0, 1) : 0;
  }

  configure(def) {
    this.def = def;
    this.min = num(def.min, 0);
    this.max = num(def.max, 100);
    const target = def.kind === 'static' ? num(def.value, this.value) : this.value;
    this.value = clamp(target, this.min, this.max);
  }

  step() {
    const { kind, mean, noise } = this.def;
    if (kind === 'static') return;
    const drift = (num(mean, (this.min + this.max) / 2) - this.value) * PULL;
    const jitter = (Math.random() - 0.5) * num(noise, 0);
    this.value = clamp(this.value + drift + jitter, this.min, this.max);
  }

  tick(now) {
    this.step();
    this.history.push({ t: now, v: this.value });
    if (this.history.length > HISTORY) this.history.shift();
  }
}

export class SourceEngine {
  constructor(defs) {
    this.listeners = new Set();
    this.sources = new Map();
    this.setSources(defs);
    setInterval(() => this.tick(), TICK_MS);
  }

  /* Surviving sources keep their history, so editing one never empties its chart. */
  setSources(defs) {
    this.sources = new Map(defs.map((def) => {
      const existing = this.sources.get(def.id);
      existing?.configure(def);
      return [def.id, existing ?? new LiveSource(def)];
    }));
  }

  tick() {
    const now = Date.now();
    for (const source of this.sources.values()) source.tick(now);
    for (const listener of this.listeners) listener();
  }

  get(id) {
    return this.sources.get(id) ?? null;
  }

  /* toFixed throws outside 0-100, and a half-typed value must not stop the tick loop. */
  format(id, decimals = null) {
    const source = this.get(id);
    if (!source) return '–';
    const places = clamp(Math.trunc(Number(decimals ?? source.def.decimals)) || 0, 0, 20);
    return source.value.toFixed(places);
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
