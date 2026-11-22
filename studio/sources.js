/*
 * Live value engine.
 *
 * Every number on the board comes from a source defined in the user's config —
 * nothing is hardcoded. A source is either a random walk (for live-looking
 * metrics) or a fixed value, and keeps a short history ring buffer for charts.
 */

const TICK_MS = 1000;
const HISTORY = 120;
const PULL = 0.12;

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
const num = (value, fallback) => (Number.isFinite(value) ? value : fallback);

export const SOURCE_SCHEMA = [
  { key: 'label', name: 'Name', type: 'text', required: true },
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
    id: `s${Math.random().toString(36).slice(2, 8)}`,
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
    // Prime the buffer so charts are full on first paint.
    const now = Date.now();
    const steps = this.def.kind === 'walk' ? HISTORY : 1;
    for (let i = steps; i > 0; i -= 1) {
      if (this.def.kind === 'walk') this.step();
      this.history.push({ t: now - i * TICK_MS, v: this.value });
    }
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
  constructor(sources) {
    this.listeners = new Set();
    this.sources = new Map();
    this.setSources(sources);
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  setSources(sources) {
    const keep = new Map(this.sources);
    this.sources = new Map();
    for (const def of sources) {
      const existing = keep.get(def.id);
      if (existing) {
        existing.def = def;
        existing.min = num(def.min, 0);
        existing.max = num(def.max, 100);
        this.sources.set(def.id, existing);
      } else {
        this.sources.set(def.id, new LiveSource(def));
      }
    }
  }

  tick() {
    const now = Date.now();
    for (const source of this.sources.values()) source.tick(now);
    const snapshot = {};
    for (const [id, source] of this.sources) snapshot[id] = source.value;
    for (const listener of this.listeners) listener(snapshot, this);
  }

  get(id) {
    return this.sources.get(id) ?? null;
  }

  format(id, overrideDecimals = null) {
    const source = this.get(id);
    if (!source) return '–';
    const decimals = overrideDecimals ?? num(source.def.decimals, 0);
    return source.value.toFixed(decimals);
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
