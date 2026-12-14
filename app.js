import { createSyntheticSource } from './data.js';
import { createLiveSource } from './live.js';
import { createNowPlaying } from './nowplaying.js';

const CONFIG = {
  /* The 90 Hz tablet can present one chart frame every three refreshes. */
  displayHz: 90,
  chartFps: 30,
  chartSpanMs: 120_000,
  usageRotationMs: 30_000,
  marketRotationMs: 15_000,
  /* A pause keeps the player up for this long before the dashboard turns again. */
  nowPauseMs: 60_000,
  staleAfterMs: 6000,
  pageMs: { home: 60_000, other: 20_000 },
  hubRanges: [7, 14, 30, 90],
};

/* Canvas colors come from the Material tokens in styles.css. */
const token = (name) => getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();
const COLORS = {
  card: token('md-surface-container'),
  cpu: token('accent-surface'),
  cpuLine: token('md-primary'),
  cpuWash: `${token('md-primary')}22`,
  track: token('md-surface-container-highest'),
  grid: token('chart-grid'),
  base: token('md-outline-variant'),
  muted: token('md-on-surface-variant'),
  line: token('chart-1'),
  lineWash: `${token('chart-1')}1a`,
  line2: token('chart-2'),
  warn: token('warn'),
  crit: token('crit'),
};

const $ = (id) => document.getElementById(id);
const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/* Writes only on change: most ticks leave most text untouched. */
function setText(node, value) {
  const text = String(value);
  if (node.$text !== text) {
    node.$text = text;
    node.textContent = text;
  }
}

/* Some values appear on more than one page. */
const boundNodes = new Map();
function bindText(key, value) {
  if (!boundNodes.has(key)) boundNodes.set(key, [...document.querySelectorAll(`[data-bind="${key}"]`)]);
  boundNodes.get(key).forEach((node) => setText(node, value));
}

function setProgress(node, ratio) {
  const value = clamp(ratio, 0, 1).toFixed(4);
  if (node.$progress !== value) {
    node.$progress = value;
    node.style.setProperty('--p', value);
  }
}

function meter() {
  const root = el('div', 'meter');
  const fill = el('i');
  root.append(fill, el('b'));
  return { root, fill };
}

function icon(name, className = '') {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', `ic ${className}`.trim());
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(NS, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

const level = (percent) => (percent >= 90 ? 'crit' : percent >= 75 ? 'warn' : 'ok');
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const hash = (text) => [...String(text)].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) >>> 0, 7);
const fmtClock = (seconds) => {
  const whole = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const rest = String(whole % 60).padStart(2, '0');
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
};
const fmtSize = (tb) => (tb < 1 ? `${Math.round(tb * 1000)} GB` : `${tb.toFixed(1)} TB`);
const fmtUptime = (seconds) => `${Math.floor(seconds / 86400)}d ${String(Math.floor((seconds % 86400) / 3600)).padStart(2, '0')}h`;

function fmtAgo(ms) {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

function fmtIn(ms) {
  const minutes = Math.max(0, Math.ceil(ms / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

/* Fixed-size ring buffer, so a tablet running for months never grows memory. */
class Series {
  constructor(capacity = 200) {
    this.capacity = capacity;
    this.times = new Float64Array(capacity);
    this.values = new Float32Array(capacity);
    this.length = 0;
    this.start = 0;
  }

  push(time, value) {
    const end = (this.start + this.length) % this.capacity;
    this.times[end] = time;
    this.values[end] = value;
    if (this.length < this.capacity) this.length += 1;
    else this.start = (this.start + 1) % this.capacity;
  }

  t(index) { return this.times[(this.start + index) % this.capacity]; }
  v(index) { return this.values[(this.start + index) % this.capacity]; }
  get lastTime() { return this.length ? this.t(this.length - 1) : 0; }

  /* Value on the same smoothed curve that trace() draws. */
  at(time) {
    const count = this.length;
    if (!count) return 0;
    if (time <= this.t(0)) return this.v(0);
    if (time >= this.t(count - 1)) return this.v(count - 1);
    let index = count - 2;
    while (index > 0 && this.t(index) > time) index -= 1;
    const nearest = time < (this.t(index) + this.t(index + 1)) / 2 ? index : index + 1;
    if (nearest === 0 || nearest === count - 1) {
      const span = this.t(index + 1) - this.t(index) || 1;
      return this.v(index) + (this.v(index + 1) - this.v(index)) * ((time - this.t(index)) / span);
    }
    const from = (this.t(nearest - 1) + this.t(nearest)) / 2;
    const to = (this.t(nearest) + this.t(nearest + 1)) / 2;
    const s = (time - from) / (to - from || 1);
    const p0 = (this.v(nearest - 1) + this.v(nearest)) / 2;
    const p1 = this.v(nearest);
    const p2 = (this.v(nearest) + this.v(nearest + 1)) / 2;
    return (1 - s) * (1 - s) * p0 + 2 * (1 - s) * s * p1 + s * s * p2;
  }
}

/* Plays a data stream slightly behind live at a steady speed, so uneven delivery never shows.
   The buffer follows the longest recent gap, and the speed drifts gently to stay on target. */
class Playout {
  constructor(minBufferMs) {
    this.minBufferMs = minBufferMs;
    this.bufferMs = minBufferMs;
    this.head = 0;
    this.latest = 0;
    this.arrivedAt = 0;
    this.gaps = [];
  }

  arrive(time, nowMs) {
    if (time <= this.latest) return;
    if (this.arrivedAt) {
      const gap = nowMs - this.arrivedAt;
      if (gap < 10_000) {
        this.gaps.push(gap);
        if (this.gaps.length > 30) this.gaps.shift();
        this.bufferMs = clamp(Math.max(...this.gaps) + 500, this.minBufferMs, 8000);
      }
    }
    this.latest = time;
    this.arrivedAt = nowMs;
  }

  advance(dtMs, nowMs) {
    if (!this.latest) return 0;
    const target = this.latest + (nowMs - this.arrivedAt) - this.bufferMs;
    const error = target - this.head;
    if (!this.head || Math.abs(error) > 6000) this.head = target;
    else this.head += dtMs * clamp(1 + error / 2500, 0.85, 1.15);
    this.head = Math.min(this.head, this.latest);
    return this.head;
  }
}

class View {
  constructor(canvas, background) {
    this.canvas = canvas;
    this.background = background;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.width = 0;
    this.height = 0;
    View.observer.observe(canvas);
    canvas.$view = this;
  }

  resize() {
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    this.width = this.canvas.clientWidth;
    this.height = this.canvas.clientHeight;
    this.canvas.width = Math.round(this.width * ratio);
    this.canvas.height = Math.round(this.height * ratio);
    this.ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  }
}
View.observer = new ResizeObserver((entries) => entries.forEach((entry) => entry.target.$view.resize()));

const remPx = () => parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
let rem = remPx();
window.addEventListener('resize', () => { rem = remPx(); });

function trace(ctx, series, x, y, fromTime) {
  const count = series.length;
  let first = 0;
  while (first < count - 2 && series.t(first + 1) < fromTime) first += 1;
  first = Math.max(0, first - 1);
  ctx.moveTo(x(series.t(first)), y(series.v(first)));
  for (let i = first + 1; i < count - 1; i += 1) {
    const px = x(series.t(i));
    const py = y(series.v(i));
    ctx.quadraticCurveTo(px, py, (px + x(series.t(i + 1))) / 2, (py + y(series.v(i + 1))) / 2);
  }
  ctx.lineTo(x(series.t(count - 1)), y(series.v(count - 1)));
  return first;
}

function drawStream(view, lines, { head, span, min, max, axis = false, ticks = [100, 75, 50, 25], tickLabel = String }) {
  const { ctx, width: w, height: h } = view;
  if (!w || !h) return;
  ctx.fillStyle = view.background;
  ctx.fillRect(0, 0, w, h);

  const left = axis ? rem * 2.75 : 0;
  const right = w - 6;
  const top = axis ? rem * 0.5 : 6;
  const bottom = h - (axis ? rem * 1.5 : 2);
  const x = (time) => right - ((head - time) / span) * (right - left);
  const y = (value) => bottom - ((value - min) / (max - min)) * (bottom - top);

  if (axis) {
    ctx.font = `400 ${rem * 0.8125}px Roboto, sans-serif`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.lineWidth = 1;
    [...ticks, min].forEach((tick) => {
      if (y(tick) < top - 1) return;
      const py = Math.round(y(tick)) + 0.5;
      ctx.strokeStyle = COLORS.grid;
      ctx.beginPath();
      ctx.moveTo(left, py);
      ctx.lineTo(right, py);
      ctx.stroke();
      ctx.fillStyle = COLORS.muted;
      ctx.fillText(tickLabel(tick), 0, py);
    });
    ctx.fillStyle = COLORS.muted;
    ctx.textBaseline = 'alphabetic';
    ctx.fillText('2 min ago', left, h - 1);
    ctx.textAlign = 'center';
    ctx.fillText('1 min ago', (left + right) / 2, h - 1);
    ctx.textAlign = 'right';
    ctx.fillText('Now', right, h - 1);
  }

  ctx.strokeStyle = COLORS.base;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(left, Math.round(bottom) + 0.5);
  ctx.lineTo(right, Math.round(bottom) + 0.5);
  ctx.stroke();

  const fromTime = head - span;
  ctx.save();
  ctx.beginPath();
  ctx.rect(left, 0, right - left, h);
  ctx.clip();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  lines.forEach((line) => {
    if (line.series.length < 2) return;
    ctx.beginPath();
    const first = trace(ctx, line.series, x, y, fromTime);
    ctx.strokeStyle = line.color;
    ctx.lineWidth = 2.5;
    ctx.stroke();
    if (line.wash) {
      ctx.lineTo(x(line.series.lastTime), bottom);
      ctx.lineTo(x(line.series.t(first)), bottom);
      ctx.closePath();
      ctx.fillStyle = line.wash;
      ctx.fill();
    }
  });
  ctx.restore();

  lines.forEach((line) => {
    if (!line.series.length) return;
    const py = y(line.series.at(head));
    ctx.beginPath();
    ctx.arc(right, py, 6, 0, Math.PI * 2);
    ctx.fillStyle = view.background;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(right, py, 4, 0, Math.PI * 2);
    ctx.fillStyle = line.color;
    ctx.fill();
  });
}

function drawCores(view, values) {
  const { ctx, width: w, height: h } = view;
  if (!w || !h || !values.length) return;
  ctx.fillStyle = view.background;
  ctx.fillRect(0, 0, w, h);
  const barW = Math.min(rem * 1.25, w / values.length * .72);
  const gap = (w - barW * values.length) / Math.max(values.length - 1, 1);
  const radius = barW / 2;
  values.forEach((value, index) => {
    const px = index * (barW + gap);
    ctx.fillStyle = COLORS.track;
    ctx.beginPath();
    ctx.roundRect(px, 0, barW, h, radius);
    ctx.fill();
    const barH = Math.max(radius * 2, (value / 100) * h);
    ctx.fillStyle = COLORS.line;
    ctx.beginPath();
    ctx.roundRect(px, h - barH, barW, barH, radius);
    ctx.fill();
  });
}

/* ---------- Cover art: real art when available, a generated cover otherwise ---------- */
const FALLBACK_ART = [
  { style: 'sun', colors: ['#3a0a12', '#b3202b', '#ffb27a'] },
  { style: 'rings', colors: ['#2a0d14', '#8f2436', '#ffc6b8'] },
  { style: 'waves', colors: ['#1f0a18', '#a62c4a', '#ffb4ac'] },
];

let artId = 0;
function artMarkup({ style, colors: [back, mid, front] }) {
  artId += 1;
  const id = `art-${artId}`;
  let shapes = '';
  if (style === 'sun') {
    shapes = `<clipPath id="${id}-sun"><circle cx="200" cy="158" r="108"/></clipPath><circle cx="200" cy="158" r="108" fill="${front}"/><g clip-path="url(#${id}-sun)">`;
    for (let i = 0; i < 6; i += 1) {
      shapes += `<rect x="60" y="${166 + i * 18}" width="280" height="${2.5 + i * 1.9}" fill="url(#${id})"/>`;
    }
    shapes += '</g>';
  } else if (style === 'rings') {
    for (let i = 9; i > 0; i -= 1) {
      shapes += `<circle cx="120" cy="130" r="${i * 40}" fill="none" stroke="${i % 2 ? front : mid}" stroke-width="${i % 2 ? 2 : 13}" opacity="${0.15 + (9 - i) * 0.08}"/>`;
    }
    shapes += `<circle cx="120" cy="130" r="26" fill="${front}"/>`;
  } else {
    for (let i = 0; i < 11; i += 1) {
      const base = 30 + i * 36;
      const swing = 26 + i * 3;
      shapes += `<path d="M-20 ${base} C 90 ${base - swing}, 150 ${base + swing}, 240 ${base} S 370 ${base - swing}, 430 ${base + 6}" fill="none" stroke="${i % 3 === 0 ? front : mid}" stroke-width="${i % 3 === 0 ? 3 : 10}" opacity="${0.35 + i * 0.05}"/>`;
    }
  }
  return `<svg viewBox="0 0 400 400" preserveAspectRatio="xMidYMin slice" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="400" y2="400"><stop offset="0" stop-color="${back}"/><stop offset="1" stop-color="${mid}"/></linearGradient></defs><rect width="400" height="400" fill="url(#${id})"/>${shapes}</svg>`;
}

function generatedCover(art, seed) {
  const template = document.createElement('template');
  template.innerHTML = artMarkup(art ?? FALLBACK_ART[hash(seed) % FALLBACK_ART.length]);
  return template.content.firstElementChild;
}

function coverNode(url, art, seed) {
  if (!url) return generatedCover(art, seed);
  const image = new Image();
  image.alt = '';
  image.decoding = 'async';
  image.addEventListener('error', () => {
    const fallback = generatedCover(art, seed);
    fallback.classList.add('on');
    image.replaceWith(fallback);
  }, { once: true });
  image.src = url;
  return image;
}

function swapCover(holder, node) {
  if (!holder.closest('.page').classList.contains('on') || !holder.childElementCount) {
    node.classList.add('on');
    holder.replaceChildren(node);
    return;
  }
  const previous = [...holder.children];
  holder.append(node);
  requestAnimationFrame(() => requestAnimationFrame(() => node.classList.add('on')));
  if (previous.length) setTimeout(() => previous.forEach((old) => old.remove()), 1400);
}

/* ---------- App state ---------- */
const params = new URLSearchParams(location.search);
const apiBase = params.get('api') ?? document.querySelector('meta[name="server-live-api"]')?.content ?? '';
const source = apiBase
  ? await createLiveSource(apiBase, () => {
    $('status').hidden = false;
    $('status').dataset.state = 'warn';
    $('status-icon').setAttribute('href', '#i-warning');
    setText($('status-text'), 'Connecting to server');
  })
  : createSyntheticSource();
$('demo-chip').hidden = Boolean(source.live);

const initial = source.snapshot();
const EMPTY_SYSTEM = { t: Date.now(), cpu: 0, cores: [], load: 0, threads: 0, memUsed: 0, memTotal: 1, down: 0, up: 0, temp: null, uptime: 0 };

const series = {
  cpu: new Series(),
  down: new Series(),
  up: new Series(),
  temp: new Series(),
  fbxDown: new Series(),
  fbxUp: new Series(),
};
const playouts = { system: new Playout(1800), fbx: new Playout(2600) };

const state = {
  history: initial.history ?? [],
  system: initial.system ?? EMPTY_SYSTEM,
  pools: initial.pools ?? [],
  apps: initial.apps ?? [],
  t3code: initial.t3code ?? null,
  player: initial.player ?? null,
  streams: initial.streams ?? [],
  usage: initial.usage ?? [],
  hub: initial.hub ?? { subscriptions: [] },
  hubHistory: initial.hubHistory ?? null,
  git: initial.git ?? { prs: [], days: [] },
  recent: initial.recent ?? [],
  freebox: initial.freebox ?? null,
  markets: initial.markets ?? [],
  weather: initial.weather ?? null,
  duolingo: initial.duolingo ?? null,
  pronote: initial.pronote ?? null,
  cs2: initial.cs2 ?? null,
  printer: initial.printer ?? null,
  commits: initial.commits ?? null,
  coreTargets: (initial.system?.cores ?? []).slice(),
  coreValues: (initial.system?.cores ?? []).slice(),
  lastSystemAt: Date.now(),
  stale: false,
  usageIndex: 0,
};

function pushSample(sample) {
  series.cpu.push(sample.t, sample.cpu);
  series.down.push(sample.t, sample.down);
  series.up.push(sample.t, sample.up);
  if (typeof sample.temp === 'number') series.temp.push(sample.t, sample.temp);
  playouts.system.arrive(sample.t, performance.now());
}
state.history.forEach(pushSample);

/* Highest and lowest values the chart window can show, including the playout buffer. */
function windowRange(list, latest, bufferMs) {
  const oldest = latest - CONFIG.chartSpanMs - bufferMs;
  let low = Infinity;
  let high = -Infinity;
  list.forEach((line) => {
    for (let i = line.length - 1; i >= 0 && line.t(i) >= oldest; i -= 1) {
      low = Math.min(low, line.v(i));
      high = Math.max(high, line.v(i));
    }
  });
  return { low, high };
}

/* The System chart follows the NAS link, which runs above 1 Gb/s. */
let netCeiling = 100;
let netScale = 100;
const TEMP_MIN_SPAN = 10;
let tempLimits = { low: 30, high: 90 };
let tempScale = { ...tempLimits };

function updateSystemScales(latest) {
  netCeiling = niceCeiling(windowRange([series.down, series.up], latest, playouts.system.bufferMs).high * 1.1);
  const { low, high } = windowRange([series.temp], latest, playouts.system.bufferMs);
  if (low > high) return;
  let bottom = Math.floor((low - 2) / 5) * 5;
  let top = Math.ceil((high + 2) / 5) * 5;
  if (top - bottom < TEMP_MIN_SPAN) {
    const middle = (top + bottom) / 2;
    bottom = Math.floor((middle - TEMP_MIN_SPAN / 2) / 5) * 5;
    top = bottom + TEMP_MIN_SPAN;
  }
  tempLimits = { low: bottom, high: top };
}
if (state.history.length) {
  updateSystemScales(state.history.at(-1).t);
  netScale = netCeiling;
  tempScale = { ...tempLimits };
}

const views = {
  cpu: new View($('cpu-canvas'), COLORS.cpu),
  cores: new View($('cores-canvas'), COLORS.card),
  net: new View($('net-canvas'), COLORS.card),
  temp: new View($('temp-canvas'), COLORS.card),
  fbx: new View($('fbx-canvas'), COLORS.card),
};
Object.values(views).forEach((view) => view.resize());

/* ---------- Panels ---------- */
function renderStatus() {
  const problems = [];
  let severity = 'ok';
  const raise = (next, text) => {
    problems.push(text);
    if (next === 'crit' || severity === 'ok') severity = next;
  };
  if (state.stale) raise('crit', 'Connection lost');
  if (state.freebox?.online === false) raise('crit', 'Internet down');
  state.pools.filter((pool) => pool.health !== 'ONLINE').forEach((pool) => raise('crit', `Pool ${pool.name} ${pool.health.toLowerCase()}`));
  state.apps.filter((app) => app.state === 'stopped').forEach((app) => raise('crit', `${app.name} stopped`));
  state.apps.filter((app) => app.state === 'restarting').forEach((app) => raise('warn', `${app.name} restarting`));
  $('status').dataset.state = severity;
  $('status-icon').setAttribute('href', { ok: '#i-check_circle', warn: '#i-warning', crit: '#i-error' }[severity]);
  $('status').hidden = !problems.length;
  setText($('status-text'), problems.length ? problems[0] + (problems.length > 1 ? ` +${problems.length - 1}` : '') : '');
  syncAlert();
}

const poolRows = new Map();
function renderPools() {
  const list = $('pools');
  const present = new Set(state.pools.map((pool) => pool.name));
  poolRows.forEach((row, name) => {
    if (!present.has(name)) {
      row.item.remove();
      poolRows.delete(name);
    }
  });
  state.pools.forEach((pool) => {
    let row = poolRows.get(pool.name);
    if (!row) {
      const item = el('li');
      const top = el('div', 'pool-row');
      const name = el('span', 'pool-name', pool.name);
      name.append(icon('warning', 'level-ic'));
      const size = el('span', 'pool-size');
      const bar = meter();
      top.append(name, size);
      item.append(top, bar.root);
      list.append(item);
      row = { item, name, size, root: bar.root, fill: bar.fill };
      poolRows.set(pool.name, row);
    }
    const percent = (pool.used / pool.total) * 100;
    setText(row.size, `${fmtSize(pool.used)} of ${fmtSize(pool.total)}`);
    setProgress(row.root, percent / 100);
    row.fill.dataset.level = level(percent);
    row.name.dataset.level = level(percent);
  });
  const capacity = state.pools.reduce((sum, pool) => sum + pool.total, 0);
  const free = state.pools.reduce((sum, pool) => sum + pool.total - pool.used, 0);
  bindText('pool-free', fmtSize(free));
  setText($('pool-cap'), `free of ${fmtSize(capacity)}`);
  const healthy = state.pools.every((pool) => pool.health === 'ONLINE');
  setText($('pool-note'), healthy ? 'All pools healthy' : 'Needs attention');
  renderStatus();
}

/* Bundled icon first, so it survives network failures; then the backend's icon; then the icons
   of the base name (qbittorrent for qbittorrent-redacted, memos for memos-mcp); then a letter. */
function appIconNodes(icon, name, baseIcon) {
  const sources = [`assets/icons/apps/${encodeURIComponent(name)}.png`];
  if (icon) sources.push(icon);
  const base = name.replace(/-[^-]+$/, '');
  if (base && base !== name) sources.push(`assets/icons/apps/${encodeURIComponent(base)}.png`);
  if (baseIcon) sources.push(baseIcon);
  const img = new Image();
  img.alt = '';
  img.decoding = 'async';
  img.className = 'app-img';
  img.addEventListener('error', () => {
    sources.shift();
    if (sources.length) img.src = sources[0];
    else img.replaceWith(el('span', 'app-letter', name.charAt(0).toUpperCase()));
  });
  img.src = sources[0];
  return [img];
}

function setAppIcon(holder, app) {
  const base = app.name.replace(/-[^-]+$/, '');
  const baseIcon = base !== app.name ? state.apps.find((other) => other.name === base)?.icon ?? null : null;
  const key = `${app.name}|${app.icon ?? ''}|${baseIcon ?? ''}`;
  if (holder.$icon === key) return;
  holder.$icon = key;
  holder.replaceChildren(...appIconNodes(app.icon ?? null, app.name, baseIcon));
}

const APP_TOP_ROWS = 5;
const APP_STATE_LABELS = { stopped: 'Stopped', restarting: 'Restarting' };
const hasUsage = (app) => app.state === 'running' && typeof app.cpu === 'number';
const fmtAppCpu = (cpu) => (cpu >= 10 ? String(Math.round(cpu)) : cpu.toFixed(1));
const fmtAppMemory = (bytes) => (bytes >= 1e9 ? [(bytes / 1e9).toFixed(1), 'GB'] : [String(Math.round(bytes / 1e6)), 'MB']);
/* Network arrives in bytes per second; the dashboard shows bits like the System and Internet pages. */
function fmtAppRate(bytesPerSecond) {
  const mbps = (bytesPerSecond * 8) / 1e6;
  if (mbps >= 1000) return [(mbps / 1000).toFixed(2), 'Gb/s'];
  return [mbps >= 10 ? String(Math.round(mbps)) : mbps.toFixed(1), 'Mb/s'];
}

let appGroup = 0;
let appGroups = 1;
let previousAppProblems = '';

function renderAppTotals() {
  const live = state.apps.filter(hasUsage);
  $('app-totals').hidden = !live.length;
  if (!live.length) return;
  const total = (pick) => live.reduce((sum, app) => sum + (pick(app) ?? 0), 0);
  const [memory, memoryUnit] = fmtAppMemory(total((app) => app.memory));
  const [rate, rateUnit] = fmtAppRate(total((app) => app.rx) + total((app) => app.tx));
  setText($('apps-cpu'), fmtAppCpu(total((app) => app.cpu)));
  setText($('apps-mem'), memory);
  setText($('apps-mem-unit'), memoryUnit);
  setText($('apps-net'), rate);
  setText($('apps-net-unit'), rateUnit);
}

/* Apps that need attention come first, then the running apps using the most CPU. */
const topRows = new Map();
function renderAppTop(troubled) {
  const busy = state.apps.filter(hasUsage).sort((a, b) => b.cpu - a.cpu || (b.memory ?? 0) - (a.memory ?? 0));
  const shown = [...troubled, ...busy].slice(0, Math.max(APP_TOP_ROWS, troubled.length));
  const holder = $('app-top');
  $('app-top-section').hidden = !shown.length;
  const peak = Math.max(0.1, ...busy.slice(0, APP_TOP_ROWS).map((app) => app.cpu));
  const present = new Set(shown.map((app) => app.name));
  topRows.forEach((row, name) => {
    if (!present.has(name)) {
      row.root.remove();
      topRows.delete(name);
    }
  });
  shown.forEach((app, index) => {
    let row = topRows.get(app.name);
    if (!row) {
      const root = el('li', 'app-row');
      const iconHolder = el('span', 'app-icon');
      const main = el('span', 'app-main');
      const name = el('span', 'app-name', app.name);
      const bar = el('span', 'app-bar');
      bar.append(el('i'));
      main.append(name, bar);
      const cpu = el('span', 'app-num');
      const memory = el('span', 'app-num');
      const net = el('span', 'app-num');
      const chip = el('span', 'app-chip');
      root.append(iconHolder, main, cpu, memory, net, chip);
      row = { root, iconHolder, bar, cpu, memory, net, chip };
      topRows.set(app.name, row);
    }
    if (holder.children[index] !== row.root) holder.insertBefore(row.root, holder.children[index] ?? null);
    row.root.dataset.state = app.state;
    setAppIcon(row.iconHolder, app);
    if (app.state !== 'running') {
      setText(row.chip, APP_STATE_LABELS[app.state] ?? app.state);
      setProgress(row.bar, 0);
      return;
    }
    const [memory, memoryUnit] = app.memory === null ? ['–', ''] : fmtAppMemory(app.memory);
    const [rate, rateUnit] = app.rx === null ? ['–', ''] : fmtAppRate(app.rx + app.tx);
    setText(row.cpu, `${fmtAppCpu(app.cpu)}%`);
    setText(row.memory, `${memory} ${memoryUnit}`.trim());
    setText(row.net, `${rate} ${rateUnit}`.trim());
    setProgress(row.bar, app.cpu / peak);
  });
}

/* The grid shows as many apps as fit and pages through the rest. */
function appCapacity(holder, count) {
  const style = getComputedStyle(holder);
  const columns = style.gridTemplateColumns.split(' ').filter(Boolean).length || 1;
  const row = parseFloat(style.gridAutoRows);
  const gap = parseFloat(style.rowGap) || 0;
  if (!holder.clientHeight || !row) return count;
  return Math.max(columns, Math.floor((holder.clientHeight + gap) / (row + gap)) * columns);
}

const appCells = new Map();
function renderAppGrid(sorted) {
  const holder = $('app-cells');
  const capacity = appCapacity(holder, sorted.length);
  appGroups = Math.max(1, Math.ceil(sorted.length / capacity));
  if (appGroup >= appGroups) appGroup = 0;
  const start = appGroup * capacity;
  const end = Math.min(sorted.length, start + capacity);
  const displayed = sorted.slice(start, end);
  const present = new Set(displayed.map((app) => app.name));
  appCells.forEach((cell, name) => {
    if (!present.has(name)) {
      cell.remove();
      appCells.delete(name);
    }
  });
  displayed.forEach((app, index) => {
    let cell = appCells.get(app.name);
    if (!cell) {
      cell = el('li', 'app-cell');
      cell.append(el('span', 'app-icon'), el('span', 'app-name', app.name));
      appCells.set(app.name, cell);
    }
    if (holder.children[index] !== cell) holder.insertBefore(cell, holder.children[index] ?? null);
    if (cell.dataset.state !== app.state || cell.dataset.update !== String(app.update === true)) {
      cell.dataset.state = app.state;
      cell.dataset.update = String(app.update === true);
      const notes = [app.state, app.update ? 'update available' : ''].filter(Boolean).join(', ');
      cell.setAttribute('aria-label', `${app.name}, ${notes}`);
    }
    setAppIcon(cell.firstElementChild, app);
  });
  setText($('apps-caption'), appGroups > 1 ? `${start + 1} to ${end} of ${sorted.length}` : `${sorted.length}`);
}

function renderAppInventory() {
  const alphabetical = (a, b) => a.name.localeCompare(b.name);
  const troubled = state.apps.filter((app) => app.state !== 'running').sort(alphabetical);
  const problems = troubled.map((app) => `${app.name} ${app.state}`).join(', ');
  if (problems && previousAppProblems !== problems) appGroup = 0;
  previousAppProblems = problems;
  renderAppTop(troubled);
  renderAppGrid([...troubled, ...state.apps.filter((app) => app.state === 'running').sort(alphabetical)]);
}

function renderApps() {
  renderAppTotals();
  if (currentPage === STORAGE_PAGE) renderAppInventory();
  const running = state.apps.filter((app) => app.state === 'running').length;
  const updates = state.apps.filter((app) => app.update).length;
  setText($('apps-note'), [`${running} of ${state.apps.length} running`, updates ? plural(updates, 'update') : ''].filter(Boolean).join(' · '));
  bindText('apps-running', running);
  bindText('apps-total', `of ${state.apps.length}`);
  renderStatus();
}

const t3Cards = [...document.querySelectorAll('.t3')];
function renderT3() {
  const t3 = state.t3code;
  const vmState = t3?.vmState ?? 'unknown';
  const online = Boolean(t3?.online);
  let cardState = 'unknown';
  let label = 'Not connected';
  if (t3) {
    cardState = online ? 'online' : vmState === 'running' ? 'degraded' : 'offline';
    label = online ? 'Online' : vmState === 'running' ? 'Not responding' : 'Offline';
  }
  t3Cards.forEach((card) => { card.dataset.state = cardState; });
  bindText('t3-name', t3?.name ?? 'UbuntuVM');
  bindText('t3-state', label);
  bindText('t3-vm', { running: 'Running', stopped: 'Stopped' }[vmState] ?? 'Unknown');
  bindText('t3-latency', online && t3.latencyMs !== null ? `${Math.round(t3.latencyMs)} ms` : '–');
}

const SOURCE_NAMES = { navidrome: 'Navidrome', desktop: 'Desktop' };
const SOURCE_ICONS = { navidrome: 'music_note', desktop: 'desktop_windows' };
let renderedTrack = null;
function renderPlayer() {
  const { player } = state;
  document.body.dataset.player = player ? 'on' : 'off';
  document.body.dataset.playing = String(Boolean(player?.playing));
  nowPage.setPlayer(player);
  syncNowPlaying();
  updateAvailablePages();
  if (!player) {
    renderedTrack = null;
    return;
  }
  bindText('np-source', SOURCE_NAMES[player.source] ?? 'Now playing');
  document.querySelectorAll('[data-np-icon]').forEach((use) => {
    use.setAttribute('href', `#i-${SOURCE_ICONS[player.source] ?? 'music_note'}`);
  });
  const key = `${player.source}|${player.title}|${player.artist}|${player.artUrl ?? ''}`;
  if (renderedTrack === key) return;
  renderedTrack = key;
  bindText('np-title', player.title);
  bindText('np-artist', [player.artist, player.album].filter(Boolean).join(' · '));
  bindText('np-dur', fmtClock(player.duration));
  document.querySelectorAll('[data-art]').forEach((holder) => {
    swapCover(holder, coverNode(player.artUrl, player.art, `${player.artist}${player.album}`));
  });
}

const streamTiles = new Map();
function renderStreams() {
  const all = state.streams;
  const shown = all.length > 4 ? all.slice(0, 3) : all;
  const holder = $('streams');
  const more = $('streams-more');
  const seen = new Set(shown.map((stream) => stream.id));
  streamTiles.forEach((tile, id) => {
    if (!seen.has(id)) {
      tile.root.remove();
      streamTiles.delete(id);
    }
  });
  shown.forEach((stream, index) => {
    let tile = streamTiles.get(stream.id);
    if (!tile) {
      const root = el('article', 'panel stream-tile');
      const art = el('div', 'art');
      art.setAttribute('aria-hidden', 'true');
      const top = el('div', 'tile-top');
      const user = el('span', 'tile-user');
      const userName = el('span');
      user.append(icon('movie'), userName);
      const chips = el('span', 'tile-chips');
      const paused = el('span', 'tile-chip', 'Paused');
      paused.dataset.kind = 'paused';
      const mode = el('span', 'tile-chip');
      chips.append(paused, mode);
      top.append(user, chips);
      const body = el('div', 'tile-body');
      const title = el('p', 'tile-title');
      const detail = el('p', 'tile-detail');
      const bar = meter();
      body.append(title, detail, bar.root);
      root.append(art, top, body);
      tile = { root, art, userName, paused, mode, title, detail, bar: bar.root, cover: null, stream: null };
      streamTiles.set(stream.id, tile);
    }
    if (holder.children[index] !== tile.root) holder.insertBefore(tile.root, holder.children[index]);
    const cover = stream.artUrl ?? stream.title;
    if (tile.cover !== cover) {
      tile.cover = cover;
      swapCover(tile.art, coverNode(stream.artUrl, null, stream.title));
    }
    setText(tile.userName, stream.user);
    tile.paused.hidden = !stream.paused;
    setText(tile.mode, stream.mode);
    setText(tile.title, stream.title);
    tile.stream = stream;
  });
  updateStreamTimes();
  more.hidden = all.length <= 4;
  if (!more.hidden) setText($('streams-more-count'), `+${all.length - 3}`);
  holder.dataset.count = String(Math.min(all.length, 4));
  updateAvailablePages();
}

/* Freebox: live internet link and totals since the router last restarted. */
const FBX_MEDIA = { ftth: 'Fiber', xdsl: 'DSL', backup_4g: '4G backup' };
const fmtRate = (mbps) => (mbps >= 1000 ? [(mbps / 1000).toFixed(2), 'Gb/s'] : [String(Math.round(mbps)), 'Mb/s']);
const fmtLinkSpeed = (mbps) => (mbps >= 1000 ? `${+(mbps / 1000).toFixed(1)} Gb/s` : `${Math.round(mbps)} Mb/s`);
const fmtRateTick = (mbps) => (mbps >= 1000 ? `${+(mbps / 1000).toFixed(1)}G` : String(mbps));

function fmtBytes(bytes) {
  if (bytes >= 1e12) return `${(bytes / 1e12).toFixed(2)} TB`;
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  return `${Math.round(bytes / 1e6)} MB`;
}

function niceCeiling(value) {
  const floor = Math.max(value, 10);
  const magnitude = 10 ** Math.floor(Math.log10(floor));
  const ratio = floor / magnitude;
  return (ratio <= 1 ? 1 : ratio <= 2 ? 2 : ratio <= 5 ? 5 : 10) * magnitude;
}

let fbxCeiling = 100;

function renderFreebox() {
  const fbx = state.freebox;
  updateAvailablePages();
  if (!fbx) return;
  series.fbxDown.push(fbx.at, fbx.down);
  series.fbxUp.push(fbx.at, fbx.up);
  playouts.fbx.arrive(fbx.at, performance.now());
  fbxCeiling = niceCeiling(windowRange([series.fbxDown, series.fbxUp], fbx.at, playouts.fbx.bufferMs).high * 1.1);
  const media = FBX_MEDIA[fbx.media] ?? 'Internet';
  const speed = fbx.maxDown ? ` · ${fmtLinkSpeed(fbx.maxDown)}` : '';
  setText($('fbx-note'), fbx.online ? `${media}${speed}` : 'Offline');
  setText($('fbx-uptime'), fbx.uptime === null || fbx.uptime === undefined ? '–' : fmtUptime(fbx.uptime));
  setText($('fbx-total-down'), fmtBytes(fbx.totalDown));
  setText($('fbx-total-up'), fmtBytes(fbx.totalUp));
  renderStatus();
}

/* Recently added: up to eight covers, in a grid that always fills the page. */
const RECENT_LIMIT = 8;
const RECENT_KINDS = {
  episode: ['tv', 'Episode'],
  season: ['tv', 'Episodes'],
  movie: ['movie', 'Movie'],
  album: ['album', 'Album'],
  artist: ['person', 'Artist'],
  music: ['music_note', 'Albums'],
};
const recentTiles = new Map();

function renderRecent() {
  const holder = $('recent');
  const shown = state.recent.slice(0, RECENT_LIMIT);
  const seen = new Set(shown.map((item) => item.id));
  recentTiles.forEach((tile, id) => {
    if (!seen.has(id)) {
      tile.root.remove();
      recentTiles.delete(id);
    }
  });
  shown.forEach((item, index) => {
    let tile = recentTiles.get(item.id);
    if (!tile) {
      const [iconName, label] = RECENT_KINDS[item.kind] ?? RECENT_KINDS.movie;
      const root = el('article', 'panel recent-tile');
      const art = el('div', 'art');
      art.setAttribute('aria-hidden', 'true');
      const top = el('div', 'tile-top');
      const kind = el('span', 'tile-user');
      const kindLabel = el('span', '', label);
      kind.append(icon(iconName), kindLabel);
      const age = el('time', 'recent-age');
      top.append(kind, age);
      const body = el('div', 'tile-body');
      const title = el('p', 'tile-title');
      const detail = el('p', 'tile-detail');
      body.append(title, detail);
      root.append(art, top, body);
      tile = { root, art, age, title, detail, cover: null };
      recentTiles.set(item.id, tile);
    }
    if (holder.children[index] !== tile.root) holder.insertBefore(tile.root, holder.children[index] ?? null);
    const cover = item.artUrl ?? item.title;
    if (tile.cover !== cover) {
      tile.cover = cover;
      swapCover(tile.art, coverNode(item.artUrl, null, item.title));
    }
    tile.age.dataset.at = item.addedAt;
    setText(tile.age, fmtAgo(Date.now() - item.addedAt));
    setText(tile.title, item.title);
    setText(tile.detail, item.subtitle ?? '');
  });
  holder.dataset.count = String(shown.length);
  updateAvailablePages();
}

function usageWindowKind(window) {
  if (window.kind) return window.kind;
  // Older snapshots only include the window name, ID and duration.
  const name = String(window.label ?? '').trim();
  if (/^(weekly|7[- ]days?|seven days?)( window| limit| quota)?$/i.test(name) || window.id === 'seven_day') return 'weekly';
  if (/^(session|5[- ]hours?|five hours?)( window| limit| quota)?$/i.test(name) || window.id === 'five_hour' || window.period === 18_000_000) return 'session';
  return null;
}

function displayUsageWindows(provider) {
  const windows = (provider.windows ?? []).filter((window) => {
    if (/mcp|cowork/i.test(`${window.label} ${window.id ?? ''}`)) return false;
    return (provider.kind ?? provider.id) !== 'glm' || !window.count;
  });
  const exhausted = windows.filter((window) => !window.scoped && usageWindowKind(window) === 'weekly' &&
    Math.round(clamp(100 - window.used, 0, 100)) === 0);
  if (!exhausted.length) return windows;

  const weeklyReset = exhausted.every((window) => window.resetsAt) ? Math.max(...exhausted.map((window) => window.resetsAt)) : null;
  return windows.map((window) => usageWindowKind(window) === 'session' ? {
    ...window,
    used: 100,
    resetsAt: weeklyReset && Math.max(weeklyReset, window.used >= 100 ? window.resetsAt ?? 0 : 0),
  } : window);
}

const usageSlides = new Map();
let usageKey = '';
function buildUsage() {
  const key = state.usage.map((provider) => `${provider.id}:${displayUsageWindows(provider).length}`).join(',');
  document.body.dataset.usage = state.usage.length ? 'on' : 'off';
  if (key === usageKey) return;
  usageKey = key;
  usageSlides.clear();
  state.usageIndex = 0;
  const holder = $('slides');
  const pager = $('pager');
  holder.replaceChildren();
  pager.replaceChildren();
  state.usage.forEach((provider, index) => {
    const slide = el('article', `slide${index === 0 ? ' on' : ''}`);
    const top = el('div', 'slide-top');
    const pct = el('p', 'slide-pct');
    const pctValue = el('span');
    pct.append(pctValue, el('small', '', '% left'));
    top.append(el('p', 'slide-name', provider.name), pct);

    const windows = el('div', 'windows');
    const rows = displayUsageWindows(provider).map((window) => {
      const row = el('div');
      const line = el('div', 'window-row');
      const label = el('span', 'window-label', window.label);
      label.append(icon('warning', 'level-ic'));
      const reset = el('span', 'window-reset');
      const bar = meter();
      line.append(label, reset);
      row.append(line, bar.root);
      windows.append(row);
      return { label, reset, root: bar.root, fill: bar.fill };
    });

    slide.append(top, windows);
    holder.append(slide);
    usageSlides.set(provider.id, { slide, pctValue, rows });

    const dot = el('i', index === 0 ? 'on' : '');
    pager.append(dot);
  });
}

function renderUsage() {
  buildUsage();
  const now = Date.now();
  state.usage.forEach((provider) => {
    const parts = usageSlides.get(provider.id);
    if (!parts) return;
    const windows = displayUsageWindows(provider);
    setText(parts.pctValue, Math.round(clamp(100 - (windows[0]?.used ?? 0), 0, 100)));
    windows.forEach((window, index) => {
      const row = parts.rows[index];
      const left = Math.max(0, 100 - window.used);
      const resets = window.resetsAt ? ` · resets in ${fmtIn(window.resetsAt - now)}` : '';
      setText(row.reset, `${Math.round(left)}% left${resets}`);
      setProgress(row.root, left / 100);
      row.fill.dataset.level = level(window.used);
      row.label.dataset.level = level(window.used);
    });
  });
}

function updateUsageIndicator() {
  [...$('pager').children].forEach((dot, index) => dot.classList.toggle('on', index === state.usageIndex));
}

function rotateUsage() {
  const list = state.usage;
  if (list.length < 2) return;
  const outgoing = usageSlides.get(list[state.usageIndex].id).slide;
  state.usageIndex = (state.usageIndex + 1) % list.length;
  const incoming = usageSlides.get(list[state.usageIndex].id).slide;

  incoming.style.transition = 'none';
  incoming.classList.remove('out', 'on');
  void incoming.offsetWidth;
  incoming.style.transition = '';
  outgoing.classList.remove('on');
  outgoing.classList.add('out');
  incoming.classList.add('on');
  updateUsageIndicator();
}

/* ---------- Git ---------- */
const calLevel = (count) => (count === 0 ? 0 : count <= 2 ? 1 : count <= 5 ? 2 : count <= 9 ? 3 : 4);
let calCells = [];

function calendarSummary() {
  const total = state.git.days.reduce((sum, day) => sum + day.count, 0);
  return `${total.toLocaleString('en-US')} in the last year`;
}

function buildCalendar() {
  const { days } = state.git;
  const cal = $('cal');
  const months = $('cal-months');
  const fragment = document.createDocumentFragment();
  calCells = days.map(() => {
    const cell = el('i');
    fragment.append(cell);
    return cell;
  });
  calCells[calCells.length - 1]?.classList.add('today');
  cal.replaceChildren(fragment);
  months.replaceChildren();

  let lastMonth = null;
  let lastWeek = -4;
  days.forEach((day, index) => {
    if (index % 7 !== 0) return;
    const date = new Date(`${day.date}T12:00:00`);
    const month = date.getMonth();
    if (month !== lastMonth) {
      const week = index / 7;
      if (lastMonth !== null && week - lastWeek >= 3) {
        const label = el('span', '', date.toLocaleDateString('en-GB', { month: 'short' }));
        label.style.gridColumn = `${week + 1}`;
        label.style.gridRow = '1';
        months.append(label);
        lastWeek = week;
      }
      lastMonth = month;
    }
  });
}

function renderCalendar() {
  if (calCells.length !== state.git.days.length) buildCalendar();
  state.git.days.forEach((day, index) => {
    const cell = calCells[index];
    const next = calLevel(day.count);
    if (cell.$level !== next) {
      cell.$level = next;
      cell.style.backgroundColor = `var(--cal-${next})`;
    }
  });
  setText($('cal-caption'), calendarSummary());
}

let topPr = null;
function renderPrs() {
  const prs = state.git.prs.slice(0, 4);
  const animate = topPr !== null && prs[0] && topPr !== prs[0].id;
  topPr = prs[0]?.id ?? null;
  const label = { open: 'Open', merged: 'Merged', draft: 'Draft' };
  $('prs').replaceChildren(...prs.map((pr, index) => {
    const row = el('li', `pr${animate ? (index === 0 ? ' enter' : ' shift') : ''}`);
    const badge = el('span', 'pr-state', label[pr.state] ?? pr.state);
    badge.dataset.state = pr.state;
    const text = el('div', 'pr-text');
    text.append(el('p', 'pr-title', pr.title), el('p', 'pr-repo', `${pr.repo} #${pr.number}`));
    const age = el('time', 'pr-age', fmtAgo(Date.now() - pr.at));
    age.dataset.at = pr.at;
    row.append(badge, text, age);
    return row;
  }));
}

function refreshAges() {
  document.querySelectorAll('time[data-at]').forEach((node) => setText(node, fmtAgo(Date.now() - Number(node.dataset.at))));
}

/* ---------- Hands-free page rotation ---------- */
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const pageEls = [...document.querySelectorAll('.page')];
const EASE_OUT = 'cubic-bezier(.05, .7, .1, 1)';
const HOME_PAGE = 0;
const SYSTEM_PAGE = 1;
const INTERNET_PAGE = 2;
const STORAGE_PAGE = 3;
const MEDIA_PAGE = 4;
const RECENT_PAGE = 5;
const MARKETS_PAGE = 7;
const TODAY_PAGE = 8;
const PRINTER_PAGE = 9;
const HUB_PAGE = 10;
const PRONOTE_PAGE = 11;
const NOW_PAGE = 12;
let currentPage = HOME_PAGE;
let pageTransition = null;
let pageTimer = null;
let usageTimer = null;
let detailTimer = null;
let scrollTimer = null;
let holdingAlert = false;
/* While music plays, the dashboard stays on the player. */
let holdingNow = false;
/* An arrow key gives the dashboard back until playback stops. The page has no button for it. */
let nowDismissed = false;
let nowWasPlaying = false;
let nowPauseTimer = null;


function pageHasContent(index) {
  if (index === MEDIA_PAGE) return Boolean(state.player) || state.streams.length > 0;
  if (index === NOW_PAGE) return holdingNow;
  if (index === RECENT_PAGE) return state.recent.length > 0;
  if (index === INTERNET_PAGE) return Boolean(state.freebox);
  if (index === MARKETS_PAGE) return state.markets.length > 0 || Boolean(state.cs2) || Boolean(state.commits?.commits?.length);
  if (index === TODAY_PAGE) return Boolean(state.weather || state.duolingo);
  if (index === PRINTER_PAGE) return Boolean(state.printer);
  if (index === HUB_PAGE) return hubLimitPages.length > 0 || Boolean(state.hubHistory?.rows?.length);
  if (index === PRONOTE_PAGE) return Boolean(state.pronote);
  return true;
}

/* The order is shuffled, and a page cannot come back until five other turns have passed.
   With too few pages to satisfy that, any different page is allowed. */
const recentPages = [];
function nextPage() {
  const withContent = pageEls.map((_, index) => index).filter(pageHasContent);
  const fresh = withContent.filter((index) => index !== currentPage && !recentPages.includes(index));
  const pool = fresh.length ? fresh : withContent.filter((index) => index !== currentPage);
  return pool.length ? pool[Math.floor(Math.random() * pool.length)] : HOME_PAGE;
}

/* Media adapts to what is playing, and leaves the rotation when nothing is. */
function updateAvailablePages() {
  const hasMusic = Boolean(state.player);
  const hasVideo = state.streams.length > 0;
  $('page-media').dataset.layout = hasMusic && hasVideo ? 'both' : hasMusic ? 'music' : hasVideo ? 'video' : 'none';
  if (!pageHasContent(currentPage)) navigate(holdingNow ? NOW_PAGE : nextPage());
}

function settlePages() {
  pageTransition?.cancel();
  pageTransition = null;
  pageEls.forEach((page, index) => {
    page.classList.toggle('on', index === currentPage);
    page.classList.remove('arriving');
  });
}

/* A narrow screen reveals the rest of a tall page during its normal dwell. */
function schedulePageScroll(page, dwell) {
  clearInterval(scrollTimer);
  page.scrollTop = 0;
  const overflow = page.scrollHeight - page.clientHeight;
  if (overflow < 2 || page.clientHeight < 1) return;
  const steps = Math.ceil(overflow / (page.clientHeight * .9));
  let step = 0;
  scrollTimer = setInterval(() => {
    step += 1;
    page.scrollTo({ top: overflow * step / steps, behavior: reducedMotion.matches ? 'instant' : 'smooth' });
    if (step >= steps) clearInterval(scrollTimer);
  }, dwell / (steps + 1));
}

function stopRotation() {
  clearTimeout(pageTimer);
  clearInterval(usageTimer);
  clearInterval(detailTimer);
  clearInterval(scrollTimer);
}

function resumeRotation() {
  stopRotation();
  if (document.hidden) return;
  const limitPages = currentPage === HUB_PAGE ? hubLimitPages.length : 0;
  /* Pronote and the AI Hub lengthen their stay to give each of their slides a turn. */
  const slides = currentPage === PRONOTE_PAGE ? pronoteSlides * PRONOTE_SLIDE_MS : limitPages * HUB_LIMIT_PAGE_MS;
  const dwell = currentPage === HOME_PAGE ? CONFIG.pageMs.home : Math.max(CONFIG.pageMs.other, slides);
  /* The player holds the screen while music plays, and its sheet scrolls by itself. */
  if (!holdingAlert && !holdingNow) pageTimer = setTimeout(() => navigate(nextPage()), dwell);
  if (currentPage !== NOW_PAGE) schedulePageScroll(pageEls[currentPage], dwell);
  if (currentPage === HOME_PAGE && state.usage.length > 1) {
    updateUsageIndicator();
    usageTimer = setInterval(rotateUsage, CONFIG.usageRotationMs);
  }
  if (currentPage === STORAGE_PAGE) {
    detailTimer = setInterval(() => {
      if (appGroups <= 1) return;
      appGroup = (appGroup + 1) % appGroups;
      renderAppInventory();
    }, 8000);
  } else if (currentPage === MARKETS_PAGE) {
    detailTimer = setInterval(rotateMarkets, CONFIG.marketRotationMs);
  } else if (currentPage === TODAY_PAGE) {
    detailTimer = setInterval(rotateDuolingoFriends, 8000);
  } else if (currentPage === PRONOTE_PAGE && pronoteSlides > 1) {
    detailTimer = setInterval(() => {
      pronoteSlide = (pronoteSlide + 1) % pronoteSlides;
      renderPronote();
    }, PRONOTE_SLIDE_MS);
  } else if (limitPages > 1) {
    detailTimer = setInterval(() => {
      hubLimitPage = (hubLimitPage + 1) % hubLimitPages.length;
      renderHubLimits();
    }, dwell / limitPages);
  }
}

/* A real problem takes over the screen until it clears. */
const ALERT_HOLD_MS = 120_000;
const knownProblems = new Set();
let alertTimer = null;
let alertsReady = false;

function endAlert() {
  clearTimeout(alertTimer);
  holdingAlert = false;
  /* Music that kept playing through the alert takes the screen back. */
  if (holdingNow) {
    if (currentPage !== NOW_PAGE) navigate(NOW_PAGE);
    else resumeRotation();
    return;
  }
  resumeRotation();
}

/* A new problem takes over for two minutes. One that persists keeps the status chip
   red, but must not trap an always-on display on a single page. */
function syncAlert() {
  const problems = [
    ...state.pools.filter((pool) => pool.health !== 'ONLINE').map((pool) => `pool:${pool.name}`),
    ...state.apps.filter((app) => app.state !== 'running').map((app) => `app:${app.name}`),
  ];
  const current = new Set(problems);
  const fresh = problems.filter((problem) => !knownProblems.has(problem));
  knownProblems.forEach((problem) => { if (!current.has(problem)) knownProblems.delete(problem); });
  fresh.forEach((problem) => knownProblems.add(problem));

  if (fresh.length && alertsReady) {
    holdingAlert = true;
    clearTimeout(alertTimer);
    alertTimer = setTimeout(endAlert, ALERT_HOLD_MS);
    if (currentPage !== STORAGE_PAGE) navigate(STORAGE_PAGE);
    else resumeRotation();
  } else if (holdingAlert && !problems.length) {
    endAlert();
  }
}

function navigate(index) {
  const target = clamp(index, 0, pageEls.length - 1);
  if (target === currentPage) {
    settlePages();
    resumeRotation();
    return;
  }
  /* The player animates only while it is shown. */
  if (currentPage === NOW_PAGE && target !== NOW_PAGE) nowPage.setActive(false);
  recentPages.push(currentPage);
  if (recentPages.length > 5) recentPages.shift();
  settlePages();

  const incoming = pageEls[target];
  currentPage = target;
  if (target === HUB_PAGE) advanceHubRange();
  if (target === PRONOTE_PAGE) {
    pronoteSlide = 0;
    renderPronote();
  }
  if (target === NOW_PAGE) nowPage.setActive(true);
  incoming.classList.add('on');
  /* The grid measures its free space, so it renders once the page is shown. */
  if (target === STORAGE_PAGE) renderAppInventory();
  setText($('page-title'), incoming.dataset.title);
  $('page-symbol').setAttribute('href', `#i-${incoming.dataset.icon}`);
  updatePlaybackTime();
  syncChartLoop();
  resumeRotation();

  if (reducedMotion.matches) {
    settlePages();
    return;
  }
  incoming.classList.add('arriving');
  const transition = incoming.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, easing: EASE_OUT });
  pageTransition = transition;
  transition.onfinish = () => { if (pageTransition === transition) settlePages(); };
}

/* Arrow keys are only for reviewing pages from a computer. On the player they
   also hand the dashboard back, which is the only way off it while music plays. */
document.addEventListener('keydown', (event) => {
  if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
  if (currentPage === NOW_PAGE) leaveNow(false);
  if (event.key === 'ArrowRight') navigate(nextPage());
  if (event.key === 'ArrowLeft') {
    navigate(recentPages.length ? recentPages[recentPages.length - 1] : nextPage());
  }
});

/* ---------- AI hub ---------- */
const HUB_CARDS_PER_PAGE = 4;
const HUB_WINDOWS_PER_CARD = 4;
const HUB_LIMIT_PAGE_MS = 7000;
const hubDayLabel = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
let hubRange = 90;
let hubLimitPage = 0;
let hubLimitPages = getHubLimitPages();

function getHubLimitPages() {
  const batches = [];
  for (const subscription of state.hub.subscriptions) {
    const windows = displayUsageWindows(subscription);
    for (let start = 0; start < windows.length; start += HUB_WINDOWS_PER_CARD) {
      const batch = start / HUB_WINDOWS_PER_CARD;
      batches[batch] ??= [];
      batches[batch].push({ subscription, windows: windows.slice(start, start + HUB_WINDOWS_PER_CARD) });
    }
  }
  const pages = [];
  for (const batch of batches) {
    for (let start = 0; start < batch.length; start += HUB_CARDS_PER_PAGE) {
      pages.push(batch.slice(start, start + HUB_CARDS_PER_PAGE));
    }
  }
  return pages;
}

function compactCount(value) {
  const units = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']];
  const [size, suffix] = units.find(([limit]) => value >= limit) ?? [1, ''];
  const scaled = value / size;
  return `${scaled >= 100 || size === 1 ? Math.round(scaled) : scaled.toFixed(scaled >= 10 ? 1 : 2)}${suffix}`;
}

function niceCeil(value) {
  if (value <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  return ([1, 1.5, 2, 2.5, 5, 7.5, 10].find((step) => step * power >= value) ?? 10) * power;
}

/* Both history formats store four token counts in columns 3 through 6. Older rows use a subscription index. */
function summarizeHub(range) {
  const history = state.hubHistory;
  const days = history?.days.slice(-range) ?? [];
  const firstDay = (history?.days.length ?? 0) - days.length;
  const subscriptions = state.hub.subscriptions;
  const names = new Map(subscriptions.map(({ id, name }) => [id, name]));
  const series = new Map();
  const dailyTotals = days.map(() => 0);
  let total = 0;
  for (const [day, provider, , input, cached, extra, output] of history?.rows ?? []) {
    const id = typeof provider === 'number' ? subscriptions[provider]?.id : provider;
    if (!id) continue;
    if (!series.has(id)) {
      const color = series.size === 0 ? 'var(--chart-1)' : series.size === 1 ? 'var(--chart-2)' : `hsl(${(series.size * 137.508 + 250) % 360} 64% 72%)`;
      series.set(id, { name: names.get(id) ?? state.hub.names?.[id] ?? id, color, daily: days.map(() => 0), total: 0 });
    }
    const index = day - firstDay;
    if (index < 0 || index >= days.length) continue;
    const tokens = input + cached + extra + output;
    const group = series.get(id);
    group.daily[index] += tokens;
    group.total += tokens;
    dailyTotals[index] += tokens;
    total += tokens;
  }
  return { days, dailyTotals, total, groups: [...series.values()].filter((group) => group.total > 0) };
}

function advanceHubRange() {
  const ranges = CONFIG.hubRanges;
  hubRange = ranges[(ranges.indexOf(hubRange) + 1) % ranges.length];
  hubLimitPage = 0;
  renderHubLimits();
  renderHubUsage();
}

function renderHubLimits() {
  if (currentPage !== HUB_PAGE || document.hidden) return;
  const pages = hubLimitPages.length;
  const counter = $('hub-limit-page');
  counter.hidden = pages < 2;
  if (pages > 1) {
    setText(counter, `${hubLimitPage + 1} / ${pages}`);
    counter.setAttribute('aria-label', `Limits page ${hubLimitPage + 1} of ${pages}`);
  }
  const holder = $('hub-subs');
  if (!pages) {
    holder.replaceChildren(el('p', 'hub-no-limits', 'No limits reported'));
    return;
  }

  const now = Date.now();
  holder.replaceChildren(...hubLimitPages[hubLimitPage].map(({ subscription, windows }) => {
    const card = el('article', 'hub-limit');
    const name = el('h3', 'hub-limit-name', subscription.name);
    name.title = subscription.name;
    const details = el('div', 'hub-limit-windows');
    for (const window of windows) {
      const item = el('div', 'hub-limit-window');
      const label = el('p', 'hub-limit-label', window.label);
      label.title = window.label;
      const remaining = clamp(100 - window.used, 0, 100);
      const value = el('p', 'hub-limit-value', `${Math.round(remaining)}%`);
      value.append(el('small', '', 'left'));
      value.setAttribute('aria-label', `${Math.round(remaining)} percent left${window.accountCount > 1 ? ` on average across ${window.accountCount} accounts` : ''}`);
      const bar = meter();
      bar.root.setAttribute('aria-hidden', 'true');
      setProgress(bar.root, remaining / 100);
      bar.fill.dataset.level = item.dataset.level = level(window.used);
      item.append(label, value, bar.root);
      if (subscription.state === 'stale') item.append(el('p', 'hub-limit-reset', 'Stale'));
      else if (window.resetsAt) item.append(el('p', 'hub-limit-reset', `Resets in ${fmtIn(window.resetsAt - now)}`));
      details.append(item);
    }
    card.append(name, details);
    return card;
  }));
}

function renderHubChart({ days, groups, dailyTotals }, range) {
  const chart = $('hub-chart');
  const max = niceCeil(Math.max(...dailyTotals));

  const axis = el('div', 'hub-y');
  const plot = el('div', 'hub-plot');
  [0, 0.5, 1].forEach((share) => {
    const label = el('span', '', compactCount(max * share));
    label.style.bottom = `${share * 100}%`;
    axis.append(label);
    if (share) {
      const line = el('i', 'hub-grid');
      line.style.bottom = `${share * 100}%`;
      plot.append(line);
    }
  });

  const bars = el('div', 'hub-bars');
  days.forEach((day, index) => {
    const bar = el('div', 'hub-bar');
    bar.style.height = `${(dailyTotals[index] / max) * 100}%`;
    bar.title = `${hubDayLabel.format(new Date(`${day}T00:00:00Z`))}: ${compactCount(dailyTotals[index])}`;
    for (const group of groups) {
      const tokens = group.daily[index];
      if (!tokens) continue;
      const segment = el('i');
      segment.style.backgroundColor = group.color;
      segment.style.flex = `${tokens} 1 0%`;
      bar.append(segment);
    }
    bars.append(bar);
  });
  plot.append(bars);

  const dates = el('div', 'hub-x');
  [days[0], days[Math.floor((days.length - 1) / 2)], days[days.length - 1]].forEach((day) => {
    dates.append(el('span', '', hubDayLabel.format(new Date(`${day}T00:00:00Z`))));
  });
  chart.replaceChildren(axis, plot, dates);
  const names = groups.map((group) => group.name).join(', ');
  chart.setAttribute('aria-label', `Daily tokens over the last ${range} days for ${names}`);
}

function renderHubUsage() {
  if (currentPage !== HUB_PAGE || document.hidden) return;
  const summary = summarizeHub(hubRange);
  const counted = summary.total > 0;
  $('hub-total').hidden = !counted;
  $('hub-chart').hidden = !counted;
  $('hub-main').dataset.history = counted ? 'on' : 'off';
  $('hub-legend').hidden = !counted;
  $('hub-empty').hidden = counted;
  setText($('hub-span'), `Last ${hubRange} days`);
  if (!counted) {
    const emptyMessages = {
      pending: 'Reading token history',
      denied: 'Token history requires diagnostics:read',
      failed: 'Token history unavailable',
    };
    setText($('hub-empty'), emptyMessages[state.hub.history] ?? 'No tokens recorded');
    return;
  }

  setText($('hub-total'), `${compactCount(summary.total)} tokens`);
  renderHubChart(summary, hubRange);
  $('hub-legend').replaceChildren(...summary.groups.map((group) => {
    const item = el('li');
    const dot = el('i', 'hub-dot');
    dot.style.backgroundColor = group.color;
    item.append(dot, el('span', '', group.name));
    return item;
  }));
}

/* ---------- Memory by owner ---------- */
const MEM_PARTS = [['apps', 'Apps'], ['vms', 'VMs'], ['arc', 'ZFS cache'], ['system', 'System'], ['free', 'Free']];
const memRows = new Map();

function buildMemory() {
  MEM_PARTS.forEach(([id, name]) => {
    const row = el('li');
    row.dataset.part = id;
    const value = el('span', 'mem-part-value');
    row.append(el('i', 'mem-key'), el('span', 'mem-part-name', name), value);
    $('mem-legend').append(row);
    memRows.set(id, { value });
  });
}

function renderMemory(parts) {
  $('mem-legend').hidden = !parts;
  $('mem-ring').hidden = !parts;
  if (!parts) return;
  const total = MEM_PARTS.reduce((sum, [id]) => sum + parts[id], 0) || 1;
  setText($('mem-value'), (total - parts.free).toFixed(1));
  let start = 0;
  MEM_PARTS.forEach(([id]) => {
    const { value } = memRows.get(id);
    const amount = parts[id].toFixed(1);
    setText(value, `${amount} GB`);
    const arc = $('mem-ring').querySelector(`[data-part="${id}"]`);
    if (!arc) return;
    const dash = ((parts[id] / total) * 100).toFixed(2);
    const offsets = `${(100 - start).toFixed(2)}`;
    if (arc.$dash !== dash) {
      arc.$dash = dash;
      arc.setAttribute('stroke-dasharray', `${dash} ${(100 - dash).toFixed(2)}`);
    }
    if (arc.$offset !== offsets) {
      arc.$offset = offsets;
      arc.setAttribute('stroke-dashoffset', offsets);
    }
    start = Math.min(100, start + Number(dash));
  });
}

/* ---------- Markets ---------- */
const quoteTiles = new Map();
const QUOTE_ICONS = {
  BTC: 'bitcoin', LTC: 'litecoin', POL: 'polygon',
  GOOGL: 'google', MSFT: 'microsoft', TSM: 'tsmc',
  NVDA: 'nvidia', ANT: 'anthropic', META: 'meta',
};
const QUOTES_SHOWN = 3;
let marketPage = 0;

function fmtPrice(price, currency) {
  const digits = price >= 1000 ? 0 : price >= 1 ? 2 : 4;
  return new Intl.NumberFormat('en-US', { style: 'currency', currency, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(price);
}

function sparkGeometry(points, previous) {
  if (points.length < 2) return { path: '', base: null };
  const values = previous === null ? points : [...points, previous];
  const low = Math.min(...values);
  const range = Math.max(...values) - low || 1;
  const y = (value) => (30 - ((value - low) / range) * 28).toFixed(2);
  const path = points.map((value, index) => `${index ? 'L' : 'M'}${((index / (points.length - 1)) * 100).toFixed(2)} ${y(value)}`).join('');
  return { path, base: previous === null ? null : y(previous) };
}

function buildQuote(item) {
  const NS = 'http://www.w3.org/2000/svg';
  const root = el('article', 'panel quote');
  const top = el('div', 'quote-top');
  const emblem = el('img', 'quote-icon');
  emblem.alt = '';
  emblem.decoding = 'async';
  emblem.src = `assets/icons/${QUOTE_ICONS[item.id] ?? 'timeline'}.svg`;
  top.append(el('p', 'quote-name', item.name), el('small', 'quote-ticker', item.id));
  const closed = el('span', 'quote-closed', 'Closed');
  const head = el('div', 'quote-head');
  head.append(top, closed);
  const price = el('p', 'quote-price');
  const change = el('p', 'quote-change');
  const changeIcon = icon('arrow_drop_up');
  const changeText = el('span');
  change.append(changeIcon, changeText);
  const spark = document.createElementNS(NS, 'svg');
  spark.setAttribute('class', 'spark');
  spark.setAttribute('viewBox', '0 0 100 32');
  spark.setAttribute('preserveAspectRatio', 'none');
  spark.setAttribute('aria-hidden', 'true');
  const base = document.createElementNS(NS, 'line');
  base.setAttribute('x1', '0');
  base.setAttribute('x2', '100');
  const line = document.createElementNS(NS, 'path');
  spark.append(base, line);
  root.append(emblem, head, price, change, spark);
  $('quotes').append(root);
  return { root, closed, price, changeIcon, changeText, base, line };
}

function renderMarkets() {
  const ids = new Set(state.markets.map((item) => item.id));
  quoteTiles.forEach(({ root }, id) => {
    if (ids.has(id)) return;
    root.remove();
    quoteTiles.delete(id);
  });
  state.markets.forEach((item) => {
    if (!quoteTiles.has(item.id)) quoteTiles.set(item.id, buildQuote(item));
    const tile = quoteTiles.get(item.id);
    const direction = item.change === null ? 'flat' : item.change >= 0 ? 'up' : 'down';
    tile.root.dataset.dir = direction;
    tile.closed.hidden = item.open;
    setText(tile.price, fmtPrice(item.price, item.currency));
    tile.changeIcon.hidden = direction === 'flat';
    tile.changeIcon.firstChild.setAttribute('href', direction === 'down' ? '#i-arrow_drop_down' : '#i-arrow_drop_up');
    setText(tile.changeText, item.change === null ? '–' : `${Math.abs(item.change).toFixed(2)}%`);
    const { path, base } = sparkGeometry(item.points, item.previous);
    tile.line.setAttribute('d', path);
    tile.base.style.display = base === null ? 'none' : '';
    if (base !== null) {
      tile.base.setAttribute('y1', base);
      tile.base.setAttribute('y2', base);
    }
  });
  const pages = Math.ceil(state.markets.length / QUOTES_SHOWN);
  if (marketPage >= pages) marketPage = 0;
  applyMarketPage();
  updateAvailablePages();
}

/* Three quotes fill the page; the rest wait just off stage. */
function applyMarketPage() {
  const ids = state.markets.map((item) => item.id);
  ids.forEach((id, index) => {
    const tile = quoteTiles.get(id);
    if (!tile) return;
    const shown = index >= marketPage * QUOTES_SHOWN && index < (marketPage + 1) * QUOTES_SHOWN;
    if (shown === !tile.root.hidden) return;
    tile.root.hidden = !shown;
  });
}

function rotateMarkets() {
  const pages = Math.ceil(state.markets.length / QUOTES_SHOWN);
  if (pages < 2) return;
  marketPage = (marketPage + 1) % pages;
  applyMarketPage();
}

/* ---------- Today ---------- */
const WEATHER_CODES = [
  [[0], 'Clear', 'clear_day', 'bedtime'],
  [[1, 2], 'Partly cloudy', 'partly_cloudy_day', 'partly_cloudy_night'],
  [[3], 'Cloudy', 'cloud', 'cloud'],
  [[45, 48], 'Fog', 'foggy', 'foggy'],
  [[51, 53, 55, 56, 57], 'Drizzle', 'rainy', 'rainy'],
  [[61, 63, 65, 66, 67, 80, 81, 82], 'Rain', 'rainy', 'rainy'],
  [[71, 73, 75, 77, 85, 86], 'Snow', 'weather_snowy', 'weather_snowy'],
  [[95, 96, 99], 'Thunderstorm', 'thunderstorm', 'thunderstorm'],
];
const weatherInfo = (code, isDay = true) => {
  const entry = WEATHER_CODES.find(([codes]) => codes.includes(code)) ?? WEATHER_CODES[2];
  return { text: entry[1], icon: isDay ? entry[2] : entry[3] };
};
const forecastDay = new Intl.DateTimeFormat('fr-FR', { weekday: 'short' });
const cs2Date = new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function fmtSince(ms) {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

function renderWeather() {
  const { weather } = state;
  $('page-today').dataset.weather = weather ? 'on' : 'off';
  if (weather) {
    const now = weatherInfo(weather.code, weather.isDay);
    setText($('weather-place'), weather.label);
    setText($('weather-temp'), Math.round(weather.temp));
    setText($('weather-condition'), now.text);
    const today = weather.days[0];
    setText($('weather-range'), today ? `${Math.round(today.max)}° / ${Math.round(today.min)}° · rain ${today.rain ?? 0}%` : '');
    setText($('weather-detail'), `Feels ${Math.round(weather.feels)}° · wind ${Math.round(weather.wind)} km/h · ${Math.round(weather.humidity)}%`);
    if ($('weather-icon').$icon !== now.icon) {
      $('weather-icon').$icon = now.icon;
      $('weather-icon').replaceChildren(icon(now.icon));
    }
    $('forecast').replaceChildren(...weather.days.slice(0, 5).map((day, index) => {
      const item = el('li');
      item.append(
        icon(weatherInfo(day.code).icon),
        el('span', 'forecast-day', index === 0 ? 'Auj.' : forecastDay.format(new Date(`${day.date}T12:00:00`)).replace('.', '')),
        el('span', 'forecast-temp', `${Math.round(day.max)}° / ${Math.round(day.min)}°`),
      );
      if (day.rain !== null && day.rain !== undefined) {
        const rain = el('span', 'forecast-rain');
        rain.append(icon('water_drop'), `${Math.round(day.rain)}%`);
        item.append(rain);
      }
      return item;
    }));
  }
  updateAvailablePages();
}

const DUOLINGO_FRIENDS_PER_SLIDE = 4;
let duolingoFriendsSlide = 0;

function setDuolingoFlame(flame, doneToday) {
  flame.dataset.done = String(doneToday);
  flame.alt = typeof doneToday !== 'boolean' ? 'Practice status unavailable' : doneToday ? 'Practiced today' : 'Practice pending today';
}

function renderDuolingoFriends() {
  const friends = state.duolingo?.friends ?? [];
  const start = duolingoFriendsSlide * DUOLINGO_FRIENDS_PER_SLIDE;
  $('duolingo-friends-group').hidden = friends.length === 0;
  $('duolingo-friends').replaceChildren(...friends.slice(start, start + DUOLINGO_FRIENDS_PER_SLIDE).map((friend) => {
    const item = el('li', 'duolingo-friend');
    const avatar = el('span', 'duolingo-friend-avatar', friend.name.charAt(0).toUpperCase());
    avatar.setAttribute('aria-hidden', 'true');
    if (friend.avatar) {
      const img = new Image();
      img.alt = '';
      img.decoding = 'async';
      img.addEventListener('error', () => img.remove(), { once: true });
      img.src = friend.avatar;
      avatar.append(img);
    }
    const identity = el('div', 'duolingo-friend-identity');
    const name = el('p', 'duolingo-friend-name', friend.name);
    name.title = friend.name;
    identity.append(name);
    if (friend.username && friend.username !== friend.name) {
      const handle = el('p', 'duolingo-friend-handle', `@${friend.username}`);
      handle.title = handle.textContent;
      identity.append(handle);
    }
    const flame = el('img', 'duolingo-flame');
    setDuolingoFlame(flame, friend.doneToday);
    flame.src = 'assets/icons/duolingo-fire.svg';
    const streak = el('div', 'duolingo-friend-streak');
    streak.append(
      el('span', '', friend.streak === null ? '–' : friend.streak.toLocaleString()),
      flame,
      el('small', '', friend.streak === 1 ? 'day' : 'days'),
    );
    item.append(avatar, identity, streak);
    return item;
  }));
}

function rotateDuolingoFriends() {
  if (currentPage !== TODAY_PAGE) return;
  const slides = Math.ceil((state.duolingo?.friends?.length ?? 0) / DUOLINGO_FRIENDS_PER_SLIDE);
  if (slides < 2) return;
  duolingoFriendsSlide = (duolingoFriendsSlide + 1) % slides;
  renderDuolingoFriends();
}

function renderDuolingo() {
  const { duolingo } = state;
  $('duolingo-card').hidden = !duolingo;
  $('page-today').dataset.duolingo = duolingo ? 'on' : 'off';
  if (duolingo) {
    const { streak, doneToday } = duolingo;
    setText($('duolingo-streak'), streak === null ? '–' : streak.toLocaleString());
    setDuolingoFlame($('duolingo-flame'), doneToday);
  }
  if (duolingoFriendsSlide * DUOLINGO_FRIENDS_PER_SLIDE >= (duolingo?.friends?.length ?? 0)) duolingoFriendsSlide = 0;
  renderDuolingoFriends();
  updateAvailablePages();
}

function renderCs2() {
  $('cs2-card').hidden = !state.cs2;
  if (state.cs2) {
    setText($('cs2-since'), fmtSince(Date.now() - state.cs2.updatedAt));
    setText($('cs2-date'), cs2Date.format(state.cs2.updatedAt));
  }
  updateAvailablePages();
}

/* ---------- Pronote ---------- */
const HOMEWORK_PER_SLIDE = 4;
const PRONOTE_SLIDE_MS = 10_000;
const GRADES_PER_SLIDE = 4;
const GRADE_LIMIT = 8;
const LESSON_ROWS = 8;
const frNumber = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 });
const schoolDay = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
const shortDay = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
let pronoteSlide = 0;
let pronoteSlides = 1;

function schoolDates() {
  const timeZone = state.pronote?.timeZone ?? 'Europe/Paris';
  const today = new Intl.DateTimeFormat('en-CA', { timeZone }).format(source.now());
  const tomorrow = new Date(Date.parse(today) + 86400000).toISOString().slice(0, 10);
  return { today, tomorrow };
}

function dueLabel(date, { today, tomorrow }, over) {
  const day = shortDay.format(Date.parse(`${date}T12:00:00`));
  if (date < today || (date === today && over)) return `Overdue · ${day}`;
  if (date === today) return 'Today';
  if (date === tomorrow) return 'Tomorrow';
  return day;
}

/* The adapter sends today while one of its lessons is still to end, the next day with lessons,
   and the school day after that. The page leaves today as soon as its last lesson ends.
   Work due today counts as overdue from then. A day without lessons has no end. */
function timetableDay(now, today) {
  const { day, next, todayEnd } = state.pronote ?? {};
  const shown = [day, next].find((entry) => entry?.lessons.some((lesson) => (lesson.endMs ?? Infinity) > now)) ?? null;
  const over = todayEnd?.date === today && todayEnd.endMs <= now;
  return { shown, over };
}

function schoolEmpty(section, message) {
  const unavailable = state.pronote?.stale?.includes(section);
  return el('li', 'school-empty', unavailable ? 'Update unavailable' : message);
}

// Keep the same subject and color across lessons, assignments and marks.
const schoolSubjects = new Map([
  ['FRANCAIS', ['Français', '#ffb4ac']],
  ['MATHEMATIQUES', ['Mathématiques', '#94c9ff']],
  ['ENSEIGN.SCIENTIFIQUE', ['Enseignement scientifique', '#8adbc9']],
  ['NUMERIQUE SC.INFORM.', ['NSI', '#bbadff']],
  ['LLC ANGL.MOND.CONT.', ['Anglais monde contemporain', '#ffd095']],
  ['ANGLAIS LV1', ['Anglais LV1', '#ffb9da']],
  ['ALLEMAND LV2', ['Allemand LV2', '#bada8c']],
  ['HISTOIRE-GEOGRAPHIE', ['Histoire-géographie', '#ffbd86']],
  ['ENS. MORAL & CIVIQUE', ['Enseignement moral et civique', '#aed0ff']],
]);

function subjectLabel(row, subject) {
  const [name, color] = schoolSubjects.get(subject) ?? [subject, 'var(--md-primary)'];
  row.style.setProperty('--subject', color);
  return el('span', 'school-subject', name);
}

function gradeTone(mark, average) {
  if (!Number.isFinite(mark) || !Number.isFinite(average) || mark === average) return '';
  return mark > average ? 'above' : 'below';
}

function renderGrades(data) {
  const grades = (data?.grades ?? []).slice(0, GRADE_LIMIT);
  const page = pronoteSlide % Math.max(1, Math.ceil(grades.length / GRADES_PER_SLIDE));
  const start = page * GRADES_PER_SLIDE;
  $('grade-average').dataset.tone = gradeTone(data?.overallAverage, data?.classAverage);
  setText($('grade-average'), data?.overallAverage === null || data?.overallAverage === undefined ? '–' : frNumber.format(data.overallAverage));
  setText($('grade-class'), data?.classAverage === null || data?.classAverage === undefined ? '' : `Class ${frNumber.format(data.classAverage)}`);
  $('grade-mean-row').hidden = data?.overallAverage === null || data?.overallAverage === undefined;
  setText($('grades-note'), data?.period ?? '');
  $('grades').replaceChildren(...(grades.length ? grades.slice(start, start + GRADES_PER_SLIDE).map((grade) => {
    const row = el('li', 'grade');
    const score = el('span', 'grade-score', frNumber.format(grade.value));
    score.dataset.tone = gradeTone(grade.value, grade.average);
    score.append(el('small', '', `/ ${frNumber.format(grade.max)}`));
    const average = grade.average == null ? '' : `Class ${frNumber.format(grade.average)}`;
    row.append(subjectLabel(row, grade.subject), score, el('span', 'grade-avg', average));
    return row;
  }) : [schoolEmpty('grades', 'No grades yet')]));
}

function renderTimetable(day) {
  const now = source.now();
  const lessons = day?.lessons ?? [];
  const next = lessons.find(lesson => !lesson.canceled && !lesson.exempted && (lesson.endMs ?? Infinity) > now);
  const start = Math.max(0, Math.min(lessons.indexOf(next), lessons.length - LESSON_ROWS));
  setText($('timetable-note'), day ? schoolDay.format(Date.parse(`${day.date}T12:00:00`)) : '');
  $('lessons').replaceChildren(...(lessons.length ? lessons.slice(start, start + LESSON_ROWS).map((lesson) => {
    const row = el('li', 'lesson');
    row.dataset.canceled = lesson.canceled;
    const time = el('span', 'lesson-time', lesson.start);
    time.append(el('small', '', lesson.end));
    const text = el('span', 'lesson-text');
    const current = lesson.startMs <= now && now < lesson.endMs && !lesson.canceled && !lesson.exempted;
    const label = lesson.canceled ? 'Canceled' : lesson.exempted ? 'Exempt' : current ? 'Now' : next === lesson ? 'Next' : '';
    row.dataset.focus = current || next === lesson;
    const where = [lesson.room, lesson.teacher].filter(Boolean).join(' · ');
    text.append(subjectLabel(row, lesson.subject), el('span', 'lesson-meta', where));
    row.append(time, text);
    if (label) row.append(el('span', 'lesson-status', label));
    return row;
  }) : [schoolEmpty('day', 'No lesson in the next two weeks')]));
}

function renderHomework(dates, over) {
  const homework = state.pronote?.homework ?? [];
  const pages = Math.max(1, Math.ceil(homework.length / HOMEWORK_PER_SLIDE));
  const start = (pronoteSlide % pages) * HOMEWORK_PER_SLIDE;
  const pager = $('homework-pager');
  setText(pager, pages > 1 ? `${start + 1}–${Math.min(start + HOMEWORK_PER_SLIDE, homework.length)} of ${homework.length}` : '');
  $('homework').replaceChildren(...(homework.length ? homework.slice(start, start + HOMEWORK_PER_SLIDE).map((task) => {
    const row = el('li', 'task');
    const overdue = task.dueDate < dates.today || (task.dueDate === dates.today && over);
    row.dataset.soon = task.dueDate <= dates.tomorrow;
    row.dataset.overdue = overdue;
    const head = el('div', 'task-heading');
    const subject = subjectLabel(row, task.subject);
    if (task.attachments) subject.append(el('span', 'task-files', ` · ${plural(task.attachments, 'file')}`));
    head.append(subject, el('span', 'task-due', dueLabel(task.dueDate, dates, over)));
    row.append(head, el('p', 'task-text', task.description));
    return row;
  }) : [schoolEmpty('homework', 'Nothing to do')]));
}

function renderPronote() {
  const data = state.pronote;
  pronoteSlides = Math.max(
    1, Math.ceil(Math.min(data?.grades?.length ?? 0, GRADE_LIMIT) / GRADES_PER_SLIDE),
    Math.ceil((data?.homework?.length ?? 0) / HOMEWORK_PER_SLIDE),
  );
  if (pronoteSlide >= pronoteSlides) pronoteSlide = 0;
  for (const [section, title] of [['grades', 'grades'], ['day', 'timetable'], ['homework', 'homework']]) {
    const stale = state.pronote?.stale?.includes(section);
    const age = state.pronote?.ages?.[section];
    const label = $(`${title}-title`).querySelector('.school-age');
    setText(label, stale && age ? ` · ${fmtAgo(source.now() - age)}` : '');
  }
  renderGrades(state.pronote);
  const dates = schoolDates();
  const { shown, over } = timetableDay(source.now(), dates.today);
  renderTimetable(shown);
  renderHomework(dates, over);
}

/* ---------- Perseus commits ---------- */
function commitAvatarNode(commit) {
  const holder = el('span', 'commit-avatar');
  const letter = el('span', '', commit.author.charAt(0).toUpperCase());
  if (!commit.avatar) {
    holder.append(letter);
    return holder;
  }
  const img = new Image();
  img.alt = '';
  img.decoding = 'async';
  img.addEventListener('error', () => holder.replaceChildren(letter), { once: true });
  img.src = commit.avatar;
  holder.append(img);
  return holder;
}

function renderCommits() {
  const data = state.commits;
  const list = data?.commits ?? [];
  $('commits-card').hidden = !list.length;
  if (!list.length) return;
  setText($('commits-note'), `${data.repo} · ${data.branch}`);
  $('commits').replaceChildren(...list.map((commit) => {
    const row = el('li', 'commit');
    const text = el('div', 'commit-text');
    text.append(el('p', 'commit-msg', commit.message), el('p', 'commit-meta', `${commit.sha} · ${commit.author}`));
    const age = el('time', 'commit-age', commit.at ? fmtAgo(Date.now() - commit.at) : '');
    age.dataset.at = commit.at ?? '';
    row.append(commitAvatarNode(commit), text, age);
    return row;
  }));
  updateAvailablePages();
}

/* ---------- 3D printer ---------- */
const PRINT_STATES = { PREPARE: 'Preparing', RUNNING: 'Printing', PAUSE: 'Paused', FAILED: 'Failed' };

function renderPrinter() {
  const { printer } = state;
  if (printer) {
    setText($('printer-state'), PRINT_STATES[printer.state] ?? printer.state);
    setText($('printer-model'), printer.model);
    setText($('printer-percent'), Math.round(printer.percent));
    setProgress($('printer-meter'), printer.percent / 100);
    setText($('printer-layers'), printer.totalLayers ? printer.layersLeft : '–');
    const hasLayers = Number.isFinite(printer.layer) && printer.totalLayers > 0;
    $('layer-figure').hidden = !hasLayers;
    if (hasLayers) {
      setProgress($('layer-figure'), printer.layer / printer.totalLayers);
      setText($('printer-layer-note'), `Layer ${printer.layer} of ${printer.totalLayers}`);
    }
    setText($('printer-speed'), printer.speed ?? '–');
    setText($('printer-speed-note'), printer.speedPercent === null ? '' : `${printer.speedPercent}%`);
    const left = printer.etaAt === null ? null : printer.etaAt - Date.now();
    setText($('printer-eta'), left === null ? '–' : fmtIn(left));
    setText($('printer-eta-note'), left === null ? '' : `Done at ${clockFormat.format(printer.etaAt)}`);
  }
  updateAvailablePages();
}

/* ---------- Clock ---------- */
const clockFormat = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const dateFormat = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });

function tickClock() {
  if (document.hidden) return;
  const now = new Date();
  updatePlaybackTime();
  const stale = now.getTime() - state.lastSystemAt > CONFIG.staleAfterMs;
  if (stale !== state.stale) {
    state.stale = stale;
    renderStatus();
  }
  setText($('clock'), clockFormat.format(now));
  setText($('date'), dateFormat.format(now));
}

/* Screen Wake Lock needs HTTPS or localhost; it fails quietly on plain LAN HTTP. */
let wakeLock = null;
async function keepScreenOn() {
  if (!('wakeLock' in navigator) || wakeLock || document.hidden) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
  } catch {
    wakeLock = null;
  }
}

/* ---------- Render loop: wakes only for the frames it draws ---------- */
const VSYNC_MS = 1000 / CONFIG.displayHz;
const CHART_FRAME_MS = 1000 / CONFIG.chartFps;
let looping = false;
let frameTimer = null;
let rafId = null;
let lastFrame = 0;
let fbxScale = 100;

/* Jellyfin positions are dated by the client's last report, so a playing stream advances between polls. */
function streamPosition(stream) {
  if (stream.position === null || stream.position === undefined) return null;
  const elapsed = stream.paused || !stream.at ? 0 : Math.max(0, (Date.now() - stream.at) / 1000);
  return Math.min(stream.position + elapsed, stream.duration || Infinity);
}

function updateStreamTimes() {
  streamTiles.forEach((tile) => {
    const { stream } = tile;
    if (!stream) return;
    const position = streamPosition(stream);
    setText(tile.detail, `${stream.detail} · ${fmtClock(position)} of ${fmtClock(stream.duration)}`);
    setProgress(tile.bar, stream.duration && position !== null ? position / stream.duration : 0);
  });
}

function updatePlaybackTime() {
  if (currentPage === MEDIA_PAGE) updateStreamTimes();
  const { player } = state;
  if (!player || (currentPage !== HOME_PAGE && currentPage !== MEDIA_PAGE)) return;
  const page = pageEls[currentPage];
  const elapsed = player.playing ? (source.now() - player.at) / 1000 : 0;
  const position = Math.min(player.position + elapsed, player.duration || Infinity);
  const progress = player.duration ? position / player.duration : 0;
  setProgress(page.querySelector('[data-wave]'), progress);
  setText(page.querySelector('[data-bind="np-pos"]'), fmtClock(position));
}

function draw(timestamp) {
  const dt = Math.min(timestamp - lastFrame, 250);
  lastFrame = timestamp;
  const head = currentPage === INTERNET_PAGE ? playouts.fbx.advance(dt, timestamp) : playouts.system.advance(dt, timestamp);
  const span = CONFIG.chartSpanMs;

  if (currentPage === HOME_PAGE) {
    drawStream(views.cpu, [{ series: series.cpu, color: COLORS.cpuLine, wash: COLORS.cpuWash }], {
      head, span, min: 0, max: 100, axis: true, tickLabel: (tick) => `${tick}%`,
    });
    setText($('cpu-value'), Math.round(series.cpu.at(head)));
  }
  if (currentPage === SYSTEM_PAGE) {
    const ease = 1 - Math.exp(-dt / 260);
    state.coreValues.forEach((value, index) => {
      state.coreValues[index] = value + ((state.coreTargets[index] ?? value) - value) * ease;
    });
    const scaleEase = 1 - Math.exp(-dt / 500);
    netScale += (netCeiling - netScale) * scaleEase;
    drawStream(views.net, [
      { series: series.down, color: COLORS.line },
      { series: series.up, color: COLORS.line2 },
    ], { head, span, min: 0, max: netScale, axis: true, ticks: [netCeiling, netCeiling / 2], tickLabel: fmtRateTick });
    drawCores(views.cores, state.coreValues);
    const [downValue, downUnit] = fmtRate(series.down.at(head));
    const [upValue, upUnit] = fmtRate(series.up.at(head));
    setText($('down-value'), downValue);
    setText($('down-unit'), `${downUnit} down`);
    setText($('up-value'), upValue);
    setText($('up-unit'), `${upUnit} up`);
    tempScale.low += (tempLimits.low - tempScale.low) * scaleEase;
    tempScale.high += (tempLimits.high - tempScale.high) * scaleEase;
    const level = $('temp-reading').dataset.level;
    drawStream(views.temp, [
      { series: series.temp, color: level === 'crit' ? COLORS.crit : level === 'warn' ? COLORS.warn : COLORS.line, wash: COLORS.lineWash },
    ], { head, span, min: tempScale.low, max: tempScale.high });
  }

  if (currentPage === INTERNET_PAGE && state.freebox) {
    fbxScale += (fbxCeiling - fbxScale) * (1 - Math.exp(-dt / 500));
    drawStream(views.fbx, [
      { series: series.fbxDown, color: COLORS.line, wash: COLORS.lineWash },
      { series: series.fbxUp, color: COLORS.line2 },
    ], { head, span, min: 0, max: fbxScale, axis: true, ticks: [fbxCeiling, fbxCeiling / 2], tickLabel: fmtRateTick });
    const [downValue, downUnit] = fmtRate(series.fbxDown.at(head));
    const [upValue, upUnit] = fmtRate(series.fbxUp.at(head));
    setText($('fbx-down'), downValue);
    setText($('fbx-down-unit'), `${downUnit} down`);
    setText($('fbx-up'), upValue);
    setText($('fbx-up-unit'), `${upUnit} up`);
  }
}

function queueFrame() {
  const wait = Math.max(0, lastFrame + CHART_FRAME_MS - VSYNC_MS / 2 - performance.now());
  frameTimer = setTimeout(() => {
    frameTimer = null;
    rafId = requestAnimationFrame(onFrame);
  }, wait);
}

function onFrame(timestamp) {
  rafId = null;
  if (!looping) return;
  draw(timestamp);
  queueFrame();
}

function startLoop() {
  if (looping || document.hidden) return;
  looping = true;
  lastFrame = performance.now() - CHART_FRAME_MS;
  rafId = requestAnimationFrame(onFrame);
}

function stopLoop() {
  looping = false;
  clearTimeout(frameTimer);
  frameTimer = null;
  if (rafId !== null) cancelAnimationFrame(rafId);
  rafId = null;
}

function syncChartLoop() {
  if (currentPage <= INTERNET_PAGE && !document.hidden) startLoop();
  else stopLoop();
}

document.addEventListener('visibilitychange', () => {
  nowPage.setActive(!document.hidden && currentPage === NOW_PAGE);
  if (document.hidden) {
    stopLoop();
    stopRotation();
  } else {
    state.lastSystemAt = Date.now();
    keepScreenOn();
    tickClock();
    renderHubLimits();
    renderHubUsage();
    syncChartLoop();
    resumeRotation();
  }
});

/* ---------- Now playing ---------- */

/* Playback takes the screen as soon as it starts and keeps it until the music
   stops. A pause keeps the player up for a minute, and a new play wins the
   screen back after it was left. A real problem still takes over as above. */
function syncNowPlaying() {
  clearTimeout(nowPauseTimer);
  const playing = Boolean(state.player?.playing);
  if (!state.player) {
    holdingNow = false;
  } else if (playing) {
    if (!nowWasPlaying) nowDismissed = false;
    holdingNow = !nowDismissed;
    if (holdingNow) {
      if (currentPage === NOW_PAGE) resumeRotation();
      else if (!holdingAlert) navigate(NOW_PAGE);
    }
  } else if (holdingNow) {
    nowPauseTimer = setTimeout(() => {
      if (!state.player?.playing) {
        holdingNow = false;
        updateAvailablePages();
      }
    }, CONFIG.nowPauseMs);
    if (currentPage === NOW_PAGE) resumeRotation();
  }
  nowWasPlaying = playing;
}

function leaveNow(move) {
  clearTimeout(nowPauseTimer);
  nowDismissed = true;
  holdingNow = false;
  if (move && currentPage === NOW_PAGE) navigate(nextPage());
}

const nowPage = createNowPlaying($('page-now'), { coverNode, player: () => state.player, now: () => source.now() });

/* ---------- Data wiring ---------- */
const handlers = {
  system(sample) {
    state.system = sample;
    state.lastSystemAt = Date.now();
    state.coreTargets = sample.cores;
    if (state.coreValues.length !== sample.cores.length) state.coreValues = sample.cores.slice();
    pushSample(sample);
    updateSystemScales(sample.t);
    setText($('cpu-threads'), sample.threads ? plural(sample.threads, 'thread') : '');
    setText($('load'), sample.load.toFixed(2));
    setText($('sys-note'), `${plural(sample.threads, 'thread')} · up ${fmtUptime(sample.uptime)}`);
    const memory = sample.memUsed.toFixed(1);
    setText($('glance-mem'), memory);
    setText($('mem-value'), memory);
    setText($('mem-total'), `of ${Math.round(sample.memTotal)} GB`);
    renderMemory(sample.memParts);
    const reading = $('temp-reading');
    if (typeof sample.temp !== 'number') {
      setText($('temp-value'), '–');
      setText($('temp-note'), '');
      reading.dataset.level = 'ok';
    } else {
      const { low, high } = windowRange([series.temp], sample.t, 0);
      setText($('temp-value'), Math.round(sample.temp));
      setText($('temp-note'), `${Math.round(low)} to ${Math.round(high)} °C in 2 min`);
      reading.dataset.level = sample.temp >= 85 ? 'crit' : sample.temp >= 75 ? 'warn' : 'ok';
    }
  },
  pools(data) { state.pools = data ?? []; renderPools(); },
  apps(data) {
    const previousGroups = appGroups;
    state.apps = data ?? [];
    renderApps();
    if (currentPage === STORAGE_PAGE && previousGroups !== appGroups) resumeRotation();
  },
  t3code(data) { state.t3code = data; renderT3(); },
  player(data) { state.player = data; renderPlayer(); },
  streams(data) { state.streams = data ?? []; renderStreams(); },
  recent(data) { state.recent = data ?? []; renderRecent(); },
  freebox(data) { state.freebox = data; renderFreebox(); },
  usage(data) {
    const previousKey = usageKey;
    state.usage = data ?? [];
    renderUsage();
    /* Routine updates must not restart the page timer, or Home would never rotate away. */
    if (currentPage === HOME_PAGE && usageKey !== previousKey) resumeRotation();
  },
  hub(data) {
    const previousPages = hubLimitPages.length;
    state.hub = data ?? { subscriptions: [] };
    hubLimitPages = getHubLimitPages();
    if (hubLimitPage >= hubLimitPages.length) hubLimitPage = 0;
    updateAvailablePages();
    renderHubLimits();
    renderHubUsage();
    if (currentPage === HUB_PAGE && previousPages !== hubLimitPages.length) resumeRotation();
  },
  hubHistory(data) { state.hubHistory = data; updateAvailablePages(); renderHubUsage(); },
  markets(data) { state.markets = data ?? []; renderMarkets(); },
  weather(data) { state.weather = data; renderWeather(); },
  duolingo(data) { state.duolingo = data; renderDuolingo(); },
  pronote(data) {
    const previousSlides = pronoteSlides;
    state.pronote = data;
    renderPronote();
    if (currentPage === PRONOTE_PAGE && previousSlides !== pronoteSlides) resumeRotation();
  },
  cs2(data) { state.cs2 = data; renderCs2(); },
  printer(data) { state.printer = data; renderPrinter(); },
  commits(data) { state.commits = data; renderCommits(); },
  git(data) { state.git = data ?? { prs: [], days: [] }; renderPrs(); renderCalendar(); },
};

source.subscribe((topic, data) => handlers[topic]?.(data));

buildMemory();
handlers.system(state.system);
renderPools();
renderApps();
alertsReady = true;
renderT3();
renderPlayer();
renderStreams();
renderRecent();
renderFreebox();
renderUsage();
renderMarkets();
renderWeather();
renderDuolingo();
renderPronote();
renderCs2();
renderPrinter();
renderCommits();
renderCalendar();
renderPrs();
tickClock();

source.start();
syncChartLoop();
resumeRotation();
keepScreenOn();
setInterval(tickClock, 1000);
setInterval(() => { refreshAges(); renderUsage(); renderHubLimits(); renderCs2(); renderPrinter(); }, 30_000);
document.fonts?.ready.then(() => { rem = remPx(); });

/* Test and demo hook for simulated incidents, player updates and page changes. */
window.dashboard = {
  source,
  rotateUsage,
  navigate,
  config: CONFIG,
  player: (value) => handlers.player(value),
  /* Leaves the player as an arrow key does. */
  leavePlayer: () => leaveNow(true),
  holdingPlayer: () => ({ holdingNow, nowDismissed, page: currentPage }),
  /* How far the source's clock is ahead of this device's, in milliseconds. */
  clockAhead: () => source.now() - Date.now(),
};

/* The Android app already bundles every file, so it needs no offline worker. */
if ('serviceWorker' in navigator && location.hostname !== 'appassets.androidplatform.net') {
  const hadController = Boolean(navigator.serviceWorker.controller);
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && !reloading) {
      reloading = true;
      location.reload();
    }
  });
  const register = async () => {
    try {
      const registration = await navigator.serviceWorker.register('sw.js');
      setInterval(() => registration.update().catch(() => {}), 60 * 60_000);
    } catch {
      /* The dashboard still works without offline support. */
    }
  };
  /* Top-level await can finish after the load event. */
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register);
}
