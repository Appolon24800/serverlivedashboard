import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../src/http.js';
import { createState } from '../src/state.js';
import { createHub } from '../src/sse.js';
import { createArt } from '../src/art.js';
import { createPlayer } from '../src/player.js';

function startServer() {
  const state = createState();
  const hub = createHub();
  const art = createArt();
  const player = createPlayer({ publish: state.publish });
  state.subscribe((topic, value) => hub.broadcast(topic, value));
  const config = { port: 0, staticDir: null, allowedOrigins: new Set(), companionToken: null };
  const { server } = createApp({ config, state, hub, art, player });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, state, hub, base: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

function sseClient(base) {
  return new Promise((resolve, reject) => {
    const req = http.get(`${base}/api/events`, (res) => {
      let buf = '';
      const waiters = [];
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buf += chunk;
        for (let i = waiters.length - 1; i >= 0; i -= 1) {
          if (buf.includes(waiters[i][0])) {
            waiters[i][1]();
            waiters.splice(i, 1);
          }
        }
      });
      resolve({
        res,
        text: () => buf,
        waitFor(pattern, timeoutMs = 3000) {
          if (buf.includes(pattern)) return Promise.resolve();
          return new Promise((resolveWait, rejectWait) => {
            const timer = setTimeout(
              () => rejectWait(new Error(`timeout waiting for ${pattern}`)),
              timeoutMs,
            );
            waiters.push([pattern, () => { clearTimeout(timer); resolveWait(); }]);
          });
        },
      });
    });
    req.on('error', reject);
  });
}

test('sse broadcasts published topics with event and data lines', async (t) => {
  const s = await startServer();
  t.after(() => { s.server.close(); s.server.closeAllConnections(); });
  const client = await sseClient(s.base);
  t.after(() => client.res.destroy());
  await client.waitFor(': connected');
  s.state.publish('system', { t: 42, cpu: 7.5 });
  await client.waitFor('event: system');
  assert.ok(client.text().includes('data: {"t":42,"cpu":7.5}'));
  s.state.publish('streams', [{ name: 'x' }]);
  await client.waitFor('event: streams');
});

test('history topic is never broadcast', async (t) => {
  const s = await startServer();
  t.after(() => { s.server.close(); s.server.closeAllConnections(); });
  const client = await sseClient(s.base);
  t.after(() => client.res.destroy());
  await client.waitFor(': connected');
  s.state.publish('history', { i: 1 });
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.ok(!client.text().includes('event: history'));
  assert.ok(!client.text().includes('data: {"i":1}'));
});

test('sse caps at 16 clients and returns 503 beyond that', async (t) => {
  const s = await startServer();
  t.after(() => { s.server.close(); s.server.closeAllConnections(); });
  const clients = [];
  for (let i = 0; i < 16; i += 1) {
    const c = await sseClient(s.base);
    await c.waitFor(': connected');
    clients.push(c);
  }
  t.after(() => clients.forEach((c) => c.res.destroy()));
  assert.equal(s.hub.size, 16);
  const res = await fetch(`${s.base}/api/events`);
  assert.equal(res.status, 503);
  await res.arrayBuffer();
});

test('clients are removed on disconnect', async (t) => {
  const s = await startServer();
  t.after(() => { s.server.close(); s.server.closeAllConnections(); });
  const c = await sseClient(s.base);
  await c.waitFor(': connected');
  assert.equal(s.hub.size, 1);
  c.res.destroy();
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(s.hub.size, 0);
});
