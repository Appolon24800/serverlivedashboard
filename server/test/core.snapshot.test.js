import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/http.js';
import { createState } from '../src/state.js';
import { createHub } from '../src/sse.js';
import { createArt } from '../src/art.js';
import { createPlayer } from '../src/player.js';

function startServer(overrides = {}) {
  const state = createState();
  const hub = createHub();
  const art = overrides.art ?? createArt();
  const player = createPlayer({ publish: state.publish, now: overrides.now });
  state.subscribe((topic, value) => hub.broadcast(topic, value));
  const config = {
    port: 0,
    staticDir: overrides.staticDir ?? null,
    allowedOrigins: overrides.allowedOrigins ?? new Set(['https://appassets.androidplatform.net']),
    companionToken: overrides.companionToken ?? null,
  };
  const { server } = createApp({ config, state, hub, art, player });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, state, hub, art, player, base: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

test('healthz returns ok', async () => {
  const s = await startServer();
  const res = await fetch(`${s.base}/healthz`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  s.server.close();
  s.server.closeAllConnections();
});

test('snapshot has all keys with defaults before data', async () => {
  const s = await startServer();
  const res = await fetch(`${s.base}/api/snapshot`);
  assert.equal(res.status, 200);
  const snap = await res.json();
  assert.deepEqual(Object.keys(snap).sort(), [
    'apps', 'commits', 'cs2', 'duolingo', 'freebox', 'git', 'history', 'hub', 'hubHistory', 'markets', 'player', 'pools', 'printer', 'pronote', 'recent', 'sources',
    'streams', 'system', 't3code', 'usage', 'weather',
  ]);
  assert.deepEqual(snap.history, []);
  assert.deepEqual(snap.pools, []);
  assert.deepEqual(snap.apps, []);
  assert.deepEqual(snap.streams, []);
  assert.deepEqual(snap.recent, []);
  assert.deepEqual(snap.usage, []);
  assert.deepEqual(snap.hub, { subscriptions: [] });
  assert.equal(snap.hubHistory, null);
  assert.equal(snap.freebox, null);
  assert.equal(snap.duolingo, null);
  assert.equal(snap.pronote, null);
  assert.equal(snap.system, null);
  assert.equal(snap.t3code, null);
  assert.equal(snap.player, null);
  assert.deepEqual(snap.git, { prs: [], days: [] });
  assert.deepEqual(snap.sources, {});
  s.server.close();
  s.server.closeAllConnections();
});

test('publishing a topic updates the snapshot', async () => {
  const s = await startServer();
  s.state.publish('pools', [{ name: 'tank', used: 1 }]);
  s.state.publish('system', { t: 1, cpu: 5 });
  const snap = await (await fetch(`${s.base}/api/snapshot`)).json();
  assert.deepEqual(snap.pools, [{ name: 'tank', used: 1 }]);
  assert.equal(snap.system.cpu, 5);
  s.server.close();
  s.server.closeAllConnections();
});

test('a partly filled history returns its samples in order', async () => {
  const s = await startServer();
  for (let i = 0; i < 3; i += 1) s.state.publish('history', { i });
  const snap = await (await fetch(`${s.base}/api/snapshot`)).json();
  assert.deepEqual(snap.history, [{ i: 0 }, { i: 1 }, { i: 2 }]);
  s.server.close();
  s.server.closeAllConnections();
});

test('history keeps only the last 180 samples in a ring', async () => {
  const s = await startServer();
  for (let i = 0; i < 200; i += 1) s.state.publish('history', { i });
  const snap = await (await fetch(`${s.base}/api/snapshot`)).json();
  assert.equal(snap.history.length, 180);
  assert.equal(snap.history[0].i, 20);
  assert.equal(snap.history[179].i, 199);
  s.server.close();
  s.server.closeAllConnections();
});
