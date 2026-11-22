/*
 * Canvas plumbing for chart widgets, in the spirit of the dashboard's View
 * class: device-pixel-ratio aware, redrawn by a ResizeObserver.
 */

const remPx = () => parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;

export class View {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.width = 0;
    this.height = 0;
    const observer = new ResizeObserver(() => {
      this.resize();
      this.onResize?.();
    });
    observer.observe(canvas);
    this.resize();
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
}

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

export function drawStream(view, lines, { span, min, max, axis = false }) {
  if (view.canvas.clientWidth !== view.width || view.canvas.clientHeight !== view.height) view.resize();
  const { ctx, width: w, height: h } = view;
  if (!w || !h || !lines.length) return;
  const rem = remPx();
  const background = '#2b1c1a';
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, w, h);

  const left = axis ? rem * 2.25 : 0;
  const right = w - 6;
  const top = axis ? rem * 0.5 : 6;
  const bottom = h - (axis ? rem * 1.5 : 2);
  const now = Date.now();
  const head = now;
  const x = (time) => right - ((head - time) / span) * (right - left);
  const y = (value) => bottom - ((value - min) / (max - min)) * (bottom - top);

  if (axis) {
    ctx.font = `400 ${rem * 0.8125}px Roboto, sans-serif`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.lineWidth = 1;
    for (const tick of [max, (max + min) / 2, min]) {
      const py = Math.round(y(tick)) + 0.5;
      ctx.strokeStyle = '#402f2d';
      ctx.beginPath();
      ctx.moveTo(left, py);
      ctx.lineTo(right, py);
      ctx.stroke();
      ctx.fillStyle = '#dfbfbc';
      ctx.fillText(String(Math.round(tick)), 0, py);
    }
    ctx.fillStyle = '#dfbfbc';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText('2 min ago', left, h - 1);
    ctx.textAlign = 'right';
    ctx.fillText('now', right, h - 1);
    ctx.textAlign = 'left';
  }

  ctx.strokeStyle = '#58413f';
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
  for (const line of lines) {
    if (line.series.length < 2) continue;
    if (line.wash) {
      ctx.beginPath();
      const first = trace(ctx, line.series, x, y, fromTime);
      ctx.lineTo(x(line.series[line.series.length - 1].t), bottom);
      ctx.lineTo(x(line.series[first].t), bottom);
      ctx.closePath();
      ctx.fillStyle = line.wash;
      ctx.fill();
    }
    ctx.beginPath();
    trace(ctx, line.series, x, y, fromTime);
    ctx.strokeStyle = line.color;
    ctx.lineWidth = 2.5;
    ctx.stroke();
  }
  ctx.restore();

  for (const line of lines) {
    if (line.series.length < 2) continue;
    const last = line.series[line.series.length - 1];
    const py = y(last.v);
    ctx.beginPath();
    ctx.arc(right, py, 6, 0, Math.PI * 2);
    ctx.fillStyle = background;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(right, py, 4, 0, Math.PI * 2);
    ctx.fillStyle = line.color;
    ctx.fill();
  }
}
