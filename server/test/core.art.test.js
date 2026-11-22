import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createArt } from '../src/art.js';

const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

test('put returns an api path and get serves the same bytes', () => {
  const art = createArt();
  const url = art.put(PNG, 'image/png');
  assert.match(url, /^\/api\/art\/[a-f0-9]{16}$/);
  const entry = art.get(url.slice('/api/art/'.length));
  assert.equal(entry.type, 'image/png');
  assert.deepEqual(entry.buffer, PNG);
});

test('put rejects non-image types and empty buffers', () => {
  const art = createArt();
  assert.equal(art.put(PNG, 'text/html'), null);
  assert.equal(art.put(Buffer.alloc(0), 'image/png'), null);
});

test('evicts least recently used items beyond maxItems', () => {
  const art = createArt({ maxItems: 2, maxBytes: 1024 });
  const a = art.put(Buffer.from('aaaa'), 'image/png').slice(9);
  const b = art.put(Buffer.from('bbbb'), 'image/png').slice(9);
  assert.ok(art.get(a), 'a cached');
  assert.ok(art.get(b), 'b cached');
  art.get(a); // touch a: b is now least recently used
  const c = art.put(Buffer.from('cccc'), 'image/png').slice(9);
  assert.equal(art.size, 2);
  assert.ok(art.get(a), 'a survives');
  assert.ok(art.get(c), 'c cached');
  assert.equal(art.get(b), null, 'b evicted');
});

test('evicts items beyond maxBytes', () => {
  const art = createArt({ maxItems: 64, maxBytes: 8 });
  const a = art.put(Buffer.from('aaaa'), 'image/png').slice(9);
  const b = art.put(Buffer.from('bbbb'), 'image/png').slice(9);
  art.put(Buffer.from('cccc'), 'image/png');
  assert.equal(art.size, 2);
  assert.ok(art.bytes <= 8);
  assert.equal(art.get(a), null, 'oldest evicted first');
  assert.ok(art.get(b));
});

test('fetch downloads image content into the cache', async () => {
  const art = createArt();
  const server = http.createServer((req, res) => {
    if (req.url === '/img.png') {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(PNG);
    } else if (req.url === '/big.png') {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': String(6 * 1024 * 1024) });
      res.end(Buffer.alloc(6 * 1024 * 1024));
    } else if (req.url === '/html') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html/>');
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const url = await art.fetch(`${base}/img.png`);
    assert.match(url, /^\/api\/art\/[a-f0-9]{16}$/);
    assert.ok(art.get(url.slice(9)));
    assert.equal(await art.fetch(`${base}/missing.png`), null);
    assert.equal(await art.fetch(`${base}/html`), null);
    assert.equal(await art.fetch(`${base}/big.png`), null);
    assert.equal(await art.fetch('http://127.0.0.1:1/nope'), null);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});
