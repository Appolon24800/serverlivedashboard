import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/http.js';
import { createState } from '../src/state.js';
import { createHub } from '../src/sse.js';
import { createArt } from '../src/art.js';
import { createPlayer } from '../src/player.js';

function startServer(allowedOrigins) {
  const state = createState();
  const hub = createHub();
  const art = createArt();
  const player = createPlayer({ publish: state.publish });
  state.subscribe((topic, value) => hub.broadcast(topic, value));
  const config = { port: 0, staticDir: null, allowedOrigins, companionToken: null };
  const { server } = createApp({ config, state, hub, art, player });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, base: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

const ORIGIN = 'https://appassets.androidplatform.net';

test('allowed origin gets CORS headers on GET', async (t) => {
  const s = await startServer(new Set([ORIGIN]));
  t.after(() => { s.server.close(); s.server.closeAllConnections(); });
  const res = await fetch(`${s.base}/healthz`, { headers: { Origin: ORIGIN } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), ORIGIN);
  assert.equal(res.headers.get('vary'), 'Origin');
});

test('disallowed origin gets no CORS headers', async (t) => {
  const s = await startServer(new Set([ORIGIN]));
  t.after(() => { s.server.close(); s.server.closeAllConnections(); });
  const res = await fetch(`${s.base}/healthz`, { headers: { Origin: 'https://evil.example' } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), null);
});

test('OPTIONS preflight from an allowed origin succeeds', async (t) => {
  const s = await startServer(new Set([ORIGIN]));
  t.after(() => { s.server.close(); s.server.closeAllConnections(); });
  const res = await fetch(`${s.base}/api/companion/now-playing`, {
    method: 'OPTIONS',
    headers: { Origin: ORIGIN, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization' },
  });
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('access-control-allow-origin'), ORIGIN);
  assert.match(res.headers.get('access-control-allow-methods'), /POST/);
  assert.match(res.headers.get('access-control-allow-headers'), /Authorization/i);
});

test('OPTIONS from a disallowed origin gets no CORS headers', async (t) => {
  const s = await startServer(new Set([ORIGIN]));
  t.after(() => { s.server.close(); s.server.closeAllConnections(); });
  const res = await fetch(`${s.base}/api/snapshot`, {
    method: 'OPTIONS',
    headers: { Origin: 'https://evil.example' },
  });
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('access-control-allow-origin'), null);
});
