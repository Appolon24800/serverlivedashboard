import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync, gunzipSync, gzipSync } from 'node:zlib';
import { once } from 'node:events';
import { buildShape, parseToolpath, simplify, HEADER_BYTES, LINE_BYTES } from '../src/toolpath.js';
import { printPaths, create as createBambu, publishPacket } from '../src/adapters/bambu.js';
import { createShapes } from '../src/shapes.js';
import { createApp } from '../src/http.js';
import { parseShape } from '../../printmodel.js';

const GCODE = `M83
G1 X5 Y5 E9
; CHANGE_LAYER
; Z_HEIGHT: 0.2
; LAYER_HEIGHT: 0.2
; FEATURE: Outer wall
; LINE_WIDTH: 0.42
G1 X10 Y10 F42000
G1 X20 Y10 E.5
G1 X30 Y10 E.5
G1 X30 Y20 E.5
G1 E-.8 F1800
; FEATURE: Sparse infill
G1 X0 Y0
G1 X4 Y4 E.2
; CHANGE_LAYER
; Z_HEIGHT: 0.4
; FEATURE: Outer wall
G1 X10 Y0
G3 X10 Y20 I0 J10 E1
; FEATURE: Custom
G1 X90 Y90 E5
`;

/* The smallest archive the reader accepts: one compressed entry and its directory. */
function archive(name, text) {
  const body = deflateRawSync(Buffer.from(text));
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(name.length, 26);
  const entry = Buffer.alloc(46);
  entry.writeUInt32LE(0x02014b50, 0);
  entry.writeUInt16LE(8, 10);
  entry.writeUInt32LE(body.length, 20);
  entry.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(30 + name.length + body.length, 16);
  return Buffer.concat([local, Buffer.from(name), body, entry, Buffer.from(name), end]);
}
const bufferOf = (bytes) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length);

test('a sliced print becomes lines per layer, without start code, travel or retraction', async () => {
  const shape = parseShape(bufferOf(gunzipSync(await buildShape({ path: '/a.gcode.3mf', buffer: archive('Metadata/plate_1.gcode', GCODE) }))));
  assert.equal(shape.layers, 2);
  assert.equal(shape.shellEnds[0], 2, 'two straight moves in line are one');
  assert.deepEqual([...shape.innerEnds], [1, 1]);
  assert.ok(shape.shell > 10, 'the arc is followed');
  const { minX, minY, maxX, maxY, maxZ } = shape.box;
  assert.deepEqual([minX, minY, maxX, maxY].map(Math.round), [0, 0, 30, 20]);
  assert.ok(Math.abs(maxZ - .4) < 1e-6);
  const first = new DataView(shape.lines.buffer, shape.lines.byteOffset, LINE_BYTES);
  assert.deepEqual([0, 2, 4, 6].map((at) => first.getInt16(at, true)), [1000, 1000, 3000, 1000]);
  assert.deepEqual([first.getUint16(8, true), first.getUint8(10), first.getUint8(11)], [20, 42, 20]);
});

test('text split anywhere reads the same, and a file without a print gives nothing', async () => {
  const whole = await parseToolpath([Buffer.from(GCODE)]);
  const pieces = await parseToolpath(GCODE.match(/[^]{1,7}/g).map((part) => Buffer.from(part)));
  assert.deepEqual(pieces, whole);
  assert.ok(whole.length > HEADER_BYTES);
  assert.equal(await parseToolpath([Buffer.from('G1 X1 Y1 E1\n')]), null);
  await assert.rejects(buildShape({ path: '/a.3mf', buffer: Buffer.alloc(40) }), /not a 3MF/);
});

test('a dense print keeps one wall in a few, as tall as the few, and the rest as inner lines', async () => {
  const layers = Array.from({ length: 5 }, (_, index) => `; CHANGE_LAYER
; Z_HEIGHT: ${(index + 1) / 5}
; LAYER_HEIGHT: 0.2
; FEATURE: Outer wall
G1 X0 Y0
G1 X10 Y0 E1
; FEATURE: Top surface
G1 X0 Y5
G1 X10 Y5 E1
`).join('');
  const shape = parseShape(bufferOf(await parseToolpath([Buffer.from(`M83\n${layers}`)], { stride: 2, layers: 5 })));
  assert.deepEqual([...shape.shellEnds], [1, 3, 4, 6, 8]);
  assert.deepEqual([...shape.innerEnds], [1, 1, 2, 2, 2]);
  assert.equal(shape.lines[1 * LINE_BYTES + 11], 40, 'the kept wall covers two layers');
  assert.equal(shape.lines[6 * LINE_BYTES + 11], 20, 'the layer left over keeps its height');
});

test('simplifying keeps corners', () => {
  assert.deepEqual(simplify([[0, 0], [5, .01], [10, 0], [10, 10]], .04), [[0, 0], [10, 0], [10, 10]]);
});

test('the print file is looked for by its names and never with control characters', () => {
  assert.deepEqual(printPaths({ gcode_file: 'plate.gcode.3mf', subtask_name: 'plate' }).slice(0, 2), ['/plate.gcode.3mf', '/cache/plate.gcode.3mf']);
  assert.deepEqual(printPaths({ gcode_file: '/data/Metadata/plate_1.gcode', subtask_name: 'Box' })[0], '/Box.gcode.3mf');
  assert.deepEqual(printPaths({ gcode_file: 'a\r\nDELE b.3mf' }), []);
  assert.deepEqual(printPaths({}), []);
});

test('the adapter reads the file once per print and keeps a steady finish time', async () => {
  const handlers = {};
  const socket = {
    once: (name, fn) => { handlers[name] = fn; }, on: (name, fn) => { handlers[name] = fn; },
    write() {}, setTimeout() {}, destroy() {}, getPeerCertificate: () => ({ fingerprint256: 'AA' }),
  };
  const published = [];
  let reads = 0;
  const adapter = createBambu({
    env: { BAMBU_HOST: 'h', BAMBU_SERIAL: 's', BAMBU_ACCESS_CODE: 'c', BAMBU_TLS_SHA256: 'aa' },
    publish: (topic, value) => published.push(value),
    report() {},
    shapes: createShapes(),
    tlsConnect: () => socket,
    fetchPrinterFile: async (_, paths) => { reads += 1; return { path: paths[0], buffer: archive('Metadata/plate_1.gcode', GCODE) }; },
  });
  adapter.start();
  handlers.secureConnect();
  const say = (print) => handlers.data(publishPacket('device/s/report', JSON.stringify({ print })));
  say({ gcode_state: 'RUNNING', gcode_file: 'a.gcode.3mf', subtask_name: 'a', mc_remaining_time: 30, layer_num: 1, total_layer_num: 2 });
  await new Promise((resolve) => setTimeout(resolve, 100));
  say({ layer_num: 2, mc_remaining_time: 29 });
  say({ mc_remaining_time: 50 });
  adapter.stop();
  assert.equal(reads, 1);
  assert.equal(published[0].shapeUrl, null);
  assert.match(published[1].shapeUrl, /^\/api\/printer\/shape\/[a-f0-9]{16}$/);
  assert.equal(published[2].layer, 2);
  assert.equal(published[2].etaAt, published[0].etaAt);
  assert.ok(published[3].etaAt > published[0].etaAt + 15 * 60_000);
  assert.equal(published.at(-1), null);
});

test('the shape is served packed or plain, and only under its own id', async () => {
  const shapes = createShapes();
  const path = shapes.put('0123456789abcdef', gzipSync('shape'));
  const { server } = createApp({ config: { allowedOrigins: new Set() }, shapes });
  server.listen(0);
  await once(server, 'listening');
  const root = `http://127.0.0.1:${server.address().port}`;
  const packed = await fetch(root + path);
  assert.equal(packed.headers.get('content-encoding'), 'gzip');
  assert.equal(await packed.text(), 'shape');
  const plain = await fetch(root + path, { headers: { 'accept-encoding': 'identity' } });
  assert.equal(plain.headers.get('content-encoding'), null);
  assert.equal(await plain.text(), 'shape');
  assert.equal((await fetch(`${root}/api/printer/shape/ffffffffffffffff`)).status, 404);
  server.close();
});
