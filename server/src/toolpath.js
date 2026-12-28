import { createInflateRaw, gzip } from 'node:zlib';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';

/* Turns a sliced print into the lines the nozzle lays down, small enough for a tablet to draw.

   The result is little-endian:
     u32 'SLP1', u32 layers, u32 shell lines, u32 inner lines, f32 min x, min y, max x, max y, max z
     u32 per layer: shell lines up to the end of the layer, then the same for inner lines
     12 bytes per line, shell first: i16 x0, y0, x1, y1 and u16 z in 0.01 mm, u8 width, u8 height in 0.01 mm
   Shell lines are the ones seen from outside. Inner lines show only near the layer being printed.
   A print with very many lines keeps the walls of one layer in a few in its shell, each as tall as
   the few together. The walls of the others are inner lines, so the layers being printed stay exact. */
export const MAGIC = 0x31504c53;
export const HEADER_BYTES = 36;
export const LINE_BYTES = 12;
const MAX_SHELL = 350_000;
const GOOD_SHELL = 20_000;
const MAX_STRIDE = 8;
const MAX_LINES = 600_000;
const MAX_LAYERS = 20_000;
const SHELL = /outer wall|external perimeter|overhang|top surface|top solid|bottom surface|support|prime tower|wipe tower|brim|ironing/i;
const WALL = /outer wall|external perimeter|overhang/i;
const SKIPPED = /custom|skirt|flush/i;

/* The G-code of the first plate in a 3MF, as a stream, found through the archive's directory. */
export function openGcode(file) {
  let end = file.length - 22;
  while (end >= 0 && file.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error('print file is not a 3MF');
  let at = file.readUInt32LE(end + 16);
  for (let left = file.readUInt16LE(end + 10); left > 0; left -= 1) {
    if (file.readUInt32LE(at) !== 0x02014b50) throw new Error('print file is damaged');
    const method = file.readUInt16LE(at + 10);
    const packed = file.readUInt32LE(at + 20);
    const nameLength = file.readUInt16LE(at + 28);
    const local = file.readUInt32LE(at + 42);
    if (/^Metadata\/plate_\d+\.gcode$/.test(file.toString('utf8', at + 46, at + 46 + nameLength))) {
      const start = local + 30 + file.readUInt16LE(local + 26) + file.readUInt16LE(local + 28);
      const body = file.subarray(start, start + packed);
      if (method === 0) return Readable.from([body]);
      if (method !== 8) throw new Error('print file uses an unknown compression');
      return Readable.from([body]).pipe(createInflateRaw());
    }
    at += 46 + nameLength + file.readUInt16LE(at + 30) + file.readUInt16LE(at + 32);
  }
  throw new Error('print file has no G-code');
}

/* Growing store of finished lines, in the format that is sent. */
function createLines() {
  let buffer = Buffer.allocUnsafe(LINE_BYTES * 4096);
  let count = 0;
  const unit = (value) => Math.max(-32768, Math.min(32767, Math.round(value * 100)));
  const byte = (value) => Math.max(1, Math.min(255, Math.round(value * 100)));
  return {
    get count() { return count; },
    add(a, b, z, width, height) {
      const at = count * LINE_BYTES;
      if (at === buffer.length) buffer = Buffer.concat([buffer], buffer.length * 2);
      buffer.writeInt16LE(unit(a[0]), at);
      buffer.writeInt16LE(unit(a[1]), at + 2);
      buffer.writeInt16LE(unit(b[0]), at + 4);
      buffer.writeInt16LE(unit(b[1]), at + 6);
      buffer.writeUInt16LE(Math.max(0, Math.min(65535, Math.round(z * 100))), at + 8);
      buffer[at + 10] = byte(width);
      buffer[at + 11] = byte(height);
      count += 1;
    },
    bytes: () => buffer.subarray(0, count * LINE_BYTES),
  };
}

/* Drops the points that stay within the tolerance of a straight line (Douglas-Peucker). */
export function simplify(points, tolerance) {
  if (points.length < 3) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const pending = [[0, points.length - 1]];
  while (pending.length) {
    const [first, last] = pending.pop();
    const [ax, ay] = points[first];
    const dx = points[last][0] - ax;
    const dy = points[last][1] - ay;
    const span = dx * dx + dy * dy;
    let worst = tolerance * tolerance;
    let split = -1;
    for (let index = first + 1; index < last; index += 1) {
      const px = points[index][0] - ax;
      const py = points[index][1] - ay;
      const along = span ? Math.max(0, Math.min(1, (px * dx + py * dy) / span)) : 0;
      const distance = (px - along * dx) ** 2 + (py - along * dy) ** 2;
      if (distance > worst) {
        worst = distance;
        split = index;
      }
    }
    if (split > 0) {
      keep[split] = 1;
      pending.push([first, split], [split, last]);
    }
  }
  return points.filter((_, index) => keep[index]);
}

function arcPoints(from, to, i, j, clockwise, tolerance) {
  const cx = from[0] + i;
  const cy = from[1] + j;
  const radius = Math.hypot(i, j);
  const start = Math.atan2(from[1] - cy, from[0] - cx);
  let sweep = Math.atan2(to[1] - cy, to[0] - cx) - start;
  if (clockwise && sweep >= -1e-6) sweep -= 2 * Math.PI;
  if (!clockwise && sweep <= 1e-6) sweep += 2 * Math.PI;
  const step = 2 * Math.acos(Math.max(.5, 1 - tolerance / Math.max(radius, tolerance)));
  const steps = Math.min(180, Math.max(1, Math.ceil(Math.abs(sweep) / step)));
  const points = [];
  for (let index = 1; index < steps; index += 1) {
    const angle = start + sweep * index / steps;
    points.push([cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)]);
  }
  points.push(to);
  return points;
}

/* Reads G-code from any async source of text or bytes. Returns null when it holds nothing to draw. */
export async function parseToolpath(source, { tolerance = .04, stride = 1, layers = 0 } = {}) {
  const shell = createLines();
  const inner = createLines();
  const ends = [];
  const min = [Infinity, Infinity];
  const max = [-Infinity, -Infinity];
  let top = 0;
  let layer = 0;
  let layerZ = null;
  let height = .2;
  let width = .42;
  let kind = null;
  let wall = false;
  let position = [0, 0];
  let z = 0;
  let extruded = 0;
  let relativeE = true;
  let relativeXY = false;
  let run = [];

  function finishRun() {
    if (run.length > 1 && kind) {
      /* The layers left over at the top are too few for a group of their own. */
      const grouped = wall && stride > 1 && layer <= layers - layers % stride;
      const store = kind === 'shell' && !(grouped && layer % stride) ? shell : inner;
      const tall = grouped && store === shell ? height * stride : height;
      const points = simplify(run, tolerance);
      const at = layerZ ?? z;
      for (let index = 1; index < points.length; index += 1) {
        if (store === inner && shell.count + inner.count >= MAX_LINES) break;
        store.add(points[index - 1], points[index], at, width, tall);
      }
      if (shell.count > MAX_SHELL) throw new Error('print has too many lines to draw');
      for (const [x, y] of points) {
        min[0] = Math.min(min[0], x);
        min[1] = Math.min(min[1], y);
        max[0] = Math.max(max[0], x);
        max[1] = Math.max(max[1], y);
      }
      top = Math.max(top, at);
    }
    run = [];
  }

  function comment(line) {
    const text = line.slice(1).trim();
    if (text === 'CHANGE_LAYER' || text === 'LAYER_CHANGE') {
      finishRun();
      if (layer > 0) ends.push([shell.count, inner.count]);
      layer += 1;
      if (layer > MAX_LAYERS) throw new Error('print has too many layers to draw');
      layerZ = null;
      kind = null;
      return;
    }
    const colon = text.indexOf(':');
    if (colon < 0) return;
    const name = text.slice(0, colon);
    const value = text.slice(colon + 1).trim();
    if (name === 'FEATURE' || name === 'TYPE') {
      finishRun();
      wall = WALL.test(value);
      kind = layer === 0 || SKIPPED.test(value) ? null : SHELL.test(value) ? 'shell' : 'inner';
    } else if (name === 'LINE_WIDTH' || name === 'WIDTH') {
      finishRun();
      width = Number(value) || width;
    } else if (name === 'LAYER_HEIGHT' || name === 'HEIGHT') {
      finishRun();
      height = Number(value) || height;
    } else if (name === 'Z_HEIGHT' || name === 'Z') layerZ = Number(value) || null;
  }

  function move(command, line) {
    let x = null;
    let y = null;
    let e = null;
    let i = 0;
    let j = 0;
    for (const word of line.split(';', 1)[0].split(/\s+/)) {
      const value = Number(word.slice(1));
      if (!Number.isFinite(value) || word.length < 2) continue;
      if (word[0] === 'X') x = value;
      else if (word[0] === 'Y') y = value;
      else if (word[0] === 'Z') z = relativeXY ? z + value : value;
      else if (word[0] === 'E') e = value;
      else if (word[0] === 'I') i = value;
      else if (word[0] === 'J') j = value;
    }
    const to = relativeXY
      ? [position[0] + (x ?? 0), position[1] + (y ?? 0)]
      : [x ?? position[0], y ?? position[1]];
    const pushed = e === null ? 0 : relativeE ? e : e - extruded;
    if (e !== null) extruded = relativeE ? extruded + e : e;
    if (pushed > 0 && kind && (to[0] !== position[0] || to[1] !== position[1])) {
      if (!run.length) run.push(position);
      if (command > 1) run.push(...arcPoints(position, to, i, j, command === 2, tolerance));
      else run.push(to);
    } else if (run.length) finishRun();
    position = to;
  }

  function handle(line) {
    if (line[0] === ';') comment(line);
    else if (line[0] === 'G') {
      const command = Number(line.slice(1).split(/[\s;]/, 1)[0]);
      if (command <= 3) move(command, line);
      else if (command === 90 || command === 91) relativeXY = command === 91;
      else if (command === 92) {
        const e = line.match(/E(-?[\d.]+)/);
        if (e) extruded = Number(e[1]);
      }
    } else if (line.startsWith('M82')) relativeE = false;
    else if (line.startsWith('M83')) relativeE = true;
  }

  let rest = '';
  for await (const chunk of source) {
    const lines = (rest + chunk.toString('latin1')).split('\n');
    rest = lines.pop();
    for (const line of lines) handle(line.trim());
    /* Other sources keep publishing while a long print is read. */
    await new Promise((resolve) => setImmediate(resolve));
  }
  handle(rest.trim());
  finishRun();
  if (layer > 0) ends.push([shell.count, inner.count]);
  if (!shell.count) return null;

  const head = Buffer.alloc(HEADER_BYTES + ends.length * 8);
  [MAGIC, ends.length, shell.count, inner.count].forEach((value, index) => head.writeUInt32LE(value, index * 4));
  [min[0], min[1], max[0], max[1], top].forEach((value, index) => head.writeFloatLE(value, 16 + index * 4));
  ends.forEach(([shellEnd, innerEnd], index) => {
    head.writeUInt32LE(shellEnd, HEADER_BYTES + index * 4);
    head.writeUInt32LE(innerEnd, HEADER_BYTES + (ends.length + index) * 4);
  });
  return Buffer.concat([head, shell.bytes(), inner.bytes()]);
}

function* pieces(buffer, size = 64 * 1024) {
  for (let at = 0; at < buffer.length; at += size) yield buffer.subarray(at, at + size);
}

export async function buildShape({ path, buffer }) {
  const open = () => (/\.gcode$/i.test(path) ? Readable.from(pieces(buffer)) : openGcode(buffer));
  let shape = await parseToolpath(open());
  const lines = shape?.readUInt32LE(8) ?? 0;
  if (lines > GOOD_SHELL) {
    const stride = Math.min(MAX_STRIDE, Math.ceil(lines / GOOD_SHELL));
    shape = await parseToolpath(open(), { tolerance: .1, stride, layers: shape.readUInt32LE(4) });
  }
  return shape && promisify(gzip)(shape);
}
