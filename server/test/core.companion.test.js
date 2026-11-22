import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/http.js';
import { createState } from '../src/state.js';
import { createHub } from '../src/sse.js';
import { createArt } from '../src/art.js';
import { createPlayer } from '../src/player.js';

const TOKEN = 'test-companion-token';

function startServer(overrides = {}) {
  const state = createState();
  const hub = createHub();
  const art = overrides.art ?? createArt();
  const player = createPlayer({ publish: state.publish, now: overrides.now });
  state.subscribe((topic, value) => hub.broadcast(topic, value));
  const config = {
    port: 0,
    staticDir: null,
    allowedOrigins: new Set(),
    companionToken: overrides.companionToken ?? null,
  };
  const { server } = createApp({ config, state, hub, art, player });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, state, hub, art, player, base: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

function post(s, body, headers = {}) {
  return fetch(`${s.base}/api/companion/now-playing`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

test('returns 404 when no companion token is configured', async (t) => {
  const s = await startServer();
  t.after(() => { s.server.close(); s.server.closeAllConnections(); });
  const res = await post(s, { title: 'x' }, { Authorization: 'Bearer anything' });
  assert.equal(res.status, 404);
});

test('returns 401 for missing, malformed, or wrong credentials', async (t) => {
  const s = await startServer({ companionToken: TOKEN });
  t.after(() => { s.server.close(); s.server.closeAllConnections(); });
  assert.equal((await post(s, { title: 'x' })).status, 401);
  assert.equal((await post(s, { title: 'x' }, { Authorization: TOKEN })).status, 401);
  assert.equal((await post(s, { title: 'x' }, { Authorization: 'Basic abc' })).status, 401);
  assert.equal((await post(s, { title: 'x' }, { Authorization: `Bearer ${TOKEN}x` })).status, 401);
});

test('accepts a valid report and updates the player topic', async (t) => {
  const s = await startServer({ companionToken: TOKEN });
  t.after(() => { s.server.close(); s.server.closeAllConnections(); });
  const res = await post(
    s,
    { title: 'Song', artist: 'Artist', album: 'Album', duration: 200, position: 10, playing: true },
    { Authorization: `Bearer ${TOKEN}` },
  );
  assert.equal(res.status, 200);
  const snap = await (await fetch(`${s.base}/api/snapshot`)).json();
  assert.equal(snap.player.source, 'desktop');
  assert.equal(snap.player.title, 'Song');
  assert.equal(snap.player.playing, true);
});

test('stores art and serves it back from /api/art/:id', async (t) => {
  const s = await startServer({ companionToken: TOKEN });
  t.after(() => { s.server.close(); s.server.closeAllConnections(); });
  const res = await post(
    s,
    { title: 'Song', playing: true, artBase64: Buffer.from([137, 80, 78, 71]).toString('base64'), artType: 'image/png' },
    { Authorization: `Bearer ${TOKEN}` },
  );
  assert.equal(res.status, 200);
  const snap = await (await fetch(`${s.base}/api/snapshot`)).json();
  assert.match(snap.player.artUrl, /^\/api\/art\/[a-f0-9]+$/);
  const artRes = await fetch(`${s.base}${snap.player.artUrl}`);
  assert.equal(artRes.status, 200);
  assert.equal(artRes.headers.get('content-type'), 'image/png');
  assert.match(artRes.headers.get('cache-control'), /max-age=31536000/);
  assert.deepEqual(Buffer.from(await artRes.arrayBuffer()), Buffer.from([137, 80, 78, 71]));
});

test('rejects unsupported art types and invalid json', async (t) => {
  const s = await startServer({ companionToken: TOKEN });
  t.after(() => { s.server.close(); s.server.closeAllConnections(); });
  const badArt = await post(
    s,
    { title: 'x', artBase64: 'AAAA', artType: 'image/gif' },
    { Authorization: `Bearer ${TOKEN}` },
  );
  assert.equal(badArt.status, 400);
  const badJson = await fetch(`${s.base}/api/companion/now-playing`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: '{not json',
  });
  assert.equal(badJson.status, 400);
});

test('returns 413 for bodies over 1 MB', async (t) => {
  const s = await startServer({ companionToken: TOKEN });
  t.after(() => { s.server.close(); s.server.closeAllConnections(); });
  const res = await post(
    s,
    JSON.stringify({ title: 'x', pad: 'a'.repeat(1024 * 1024 + 64) }),
    { Authorization: `Bearer ${TOKEN}` },
  );
  assert.equal(res.status, 413);
});
