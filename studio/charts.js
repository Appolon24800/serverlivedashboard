import { token } from './util.js';

/* Canvas colors come from the Material tokens in styles.css. */
const COLORS = {
  card: token('md-surface-container'),
  grid: token('chart-grid'),
  base: token('md-outline-variant'),
  muted: token('md-on-surface-variant'),
};
const LINE_COLORS = Object.fromEntries([1, 2, 3, 4, 5, 6].map((key) => [key, token(`chart-${key}`)]));

export const lineColor = (key) => LINE_COLORS[key] ?? LINE_COLORS[1];
export const lineWash = (key) => `${lineColor(key)}30`;

const remPx = () => parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;

export class View {
  constructor(canvas, onResize) {
    this.canvas = canvas;
    this.onResize = onResize;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.width = 0;
    this.height = 0;
    canvas.$view = this;
    View.observer.observe(canvas);
  }

  resize() {
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    this.width = this.canvas.clientWidth;
    this.height = this.canvas.clientHeight;
    if (!this.width || !this.height) return;
    this.canvas.width = Math.round(this.width * ratio);
    this.canvas.height = Math.round(this.height * ratio);
    this.ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  }

  clear() {
    this.ctx.fillStyle = COLORS.card;
    this.ctx.fillRect(0, 0, this.width, this.height);
  }

  dispose() {
    View.observer.unobserve(this.canvas);
  }
}
View.observer = new ResizeObserver((entries) => entries.forEach(({ target }) => {
  target.$view.resize();
  target.$view.onResize();
}));

function trace(ctx, series, x, y, fromTime) {
  const count = series.length;
  let first = 0;
  while (first < count - 2 && series[first + 1].t < fromTime) first += 1;
  first = Math.max(0, first - 1);
  ctx.moveTo(x(series[first].t), y(series[first].v));
  for (let i = first + 1; i < count - 1; i += 1) {
    const px = x(series[i].t);
    const py = y(series[i].v);
    ctx.quadraticCurveTo(px, py, (px + x(series[i + 1].t)) / 2, (py + y(series[i + 1].v)) / 2);
  }
  ctx.lineTo(x(series[count - 1].t), y(series[count - 1].v));
  return first;
}

function drawAxis(ctx, { left, right, height, rem, min, max, y }) {
  ctx.font = `400 ${rem * 0.8125}px Roboto, sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.lineWidth = 1;
  for (const tick of [max, (max + min) / 2, min]) {
    const py = Math.round(y(tick)) + 0.5;
    ctx.strokeStyle = COLORS.grid;
    ctx.beginPath();
    ctx.moveTo(left, py);
    ctx.lineTo(right, py);
    ctx.stroke();
    ctx.fillStyle = COLORS.muted;
    ctx.fillText(String(Math.round(tick)), 0, py);
  }
  ctx.fillStyle = COLORS.muted;
  ctx.textBaseline = 'alphabetic';
  ctx.fillText('2 min ago', left, height - 1);
  ctx.textAlign = 'right';
  ctx.fillText('now', right, height - 1);
  ctx.textAlign = 'left';
}

function drawLine(ctx, line, { x, y, bottom, fromTime }) {
  const { series, color, wash } = line;
  if (wash) {
    ctx.beginPath();
    const first = trace(ctx, series, x, y, fromTime);
    ctx.lineTo(x(series[series.length - 1].t), bottom);
    ctx.lineTo(x(series[first].t), bottom);
    ctx.closePath();
    ctx.fillStyle = wash;
    ctx.fill();
  }
  ctx.beginPath();
  trace(ctx, series, x, y, fromTime);
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.5;
  ctx.stroke();
}

function drawHeadDot(ctx, px, py, color) {
  ctx.beginPath();
  ctx.arc(px, py, 6, 0, Math.PI * 2);
  ctx.fillStyle = COLORS.card;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(px, py, 4, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
}

export function drawStream(view, lines, { span, min, max, axis = false }) {
  /* A never-painted tab defers ResizeObserver callbacks, so catch up here. */
  if (view.canvas.clientWidth !== view.width || view.canvas.clientHeight !== view.height) view.resize();
  const { ctx, width, height } = view;
  if (!width || !height) return;
  view.clear();

  const rem = remPx();
  const left = axis ? rem * 2.25 : 0;
  const right = width - 6;
  const top = axis ? rem * 0.5 : 6;
  const bottom = height - (axis ? rem * 1.5 : 2);
  const head = Date.now();
  const range = max - min || 1;
  const x = (time) => right - ((head - time) / span) * (right - left);
  const y = (value) => bottom - ((value - min) / range) * (bottom - top);

  if (axis) drawAxis(ctx, { left, right, height, rem, min, max, y });

  ctx.strokeStyle = COLORS.base;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(left, Math.round(bottom) + 0.5);
  ctx.lineTo(right, Math.round(bottom) + 0.5);
  ctx.stroke();

  const drawable = lines.filter((line) => line.series.length >= 2);
  ctx.save();
  ctx.beginPath();
  ctx.rect(left, 0, right - left, height);
  ctx.clip();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  for (const line of drawable) drawLine(ctx, line, { x, y, bottom, fromTime: head - span });
  ctx.restore();

  for (const { series, color } of drawable) drawHeadDot(ctx, right, y(series[series.length - 1].v), color);
}
