'use strict';
import test from 'node:test';
import assert from 'node:assert';
import crypto from 'node:crypto';
import { create } from '../src/adapters/truenas.js';
import { createWsServer, jsonServer, makeCtx, lastPub, waitFor } from './adapters-helpers.js';

const POOLS = [
  { name: 'tank', allocated: 3e12, size: 8e12, status: 'ONLINE' },
  { name: 'media', allocated: 1.5e12, size: 4e12, status: 'DEGRADED' },
];
const APPS = [
  { name: 'jellyfin', state: 'RUNNING', metadata: { icon: 'https://example.com/jellyfin.svg' } },
  { name: 'plex', state: 'CRASHED' },
  { name: 'sonarr', state: 'DEPLOYING', metadata: { icon: 'https://example.com/sonarr.svg' } },
  { name: 'radarr', state: 'STOPPING' },
  { name: 'tautulli', state: 'STOPPED' },
  { name: 'pihole', state: 'RUNNING', metadata: {} },
];
const VMS = [
  { name: 'UbuntuVM', status: 'RUNNING' },
  { name: 'windows', status: 'STOPPED' },
];

function rpcServer() {
  const state = { authKeys: [], failPools: false, gotClose: false };
  const srv = createWsServer((conn) => {
    conn.on('message', (raw) => {
      const m = JSON.parse(raw);
      if (m.method === 'auth.login_with_api_key') {
        state.authKeys.push(m.params[0]);
        conn.send(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: true }));
        return;
      }
      let result;
      if (m.method === 'pool.query') {
        if (state.failPools) {
          conn.send(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: 1, message: 'boom' } }));
          return;
        }
        result = POOLS;
      } else if (m.method === 'app.query') result = APPS;
      else if (m.method === 'vm.query') result = VMS;
      else if (m.method === 'boot.get_state') {
        result = { name: 'boot-pool', allocated: 0.1e12, size: 0.25e12, status: 'ONLINE' };
      } else result = null;
      conn.send(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
    });
    conn.on('close', () => { state.gotClose = true; });
  });
  return { ...srv, state };
}

test('truenas publishes pools, apps, t3code and reports ok', async () => {
  const { server, state } = rpcServer();
  const t3 = jsonServer({ '/': () => 'ok' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  await new Promise((r) => t3.listen(0, '127.0.0.1', r));
  const t3Port = t3.address().port;
  const env = {
    TRUENAS_URL: 'http://127.0.0.1:' + server.address().port,
    TRUENAS_API_KEY: 'sekrit-key',
    APPS_IGNORE: 'pihell', // should not match anything
    T3CODE_VM_NAME: 'UbuntuVM',
    T3CODE_URL: 'http://127.0.0.1:' + t3Port + '/',
  };
  const ctx = makeCtx(env, { intervals: { pools: 40000, apps: 40000, t3code: 40000 } });
  const adapter = create(ctx);
  assert.equal(adapter.configured, true);
  adapter.start();
  assert.ok(await waitFor(() => lastPub(ctx, 'pools') && lastPub(ctx, 'apps') && lastPub(ctx, 't3code')));
  assert.deepEqual(state.authKeys, ['sekrit-key']);
  const pools = lastPub(ctx, 'pools');
  assert.equal(pools.length, 3);
  assert.deepEqual(pools[0], { name: 'tank', used: 3, total: 8, health: 'ONLINE' });
  assert.deepEqual(pools[1], { name: 'media', used: 1.5, total: 4, health: 'DEGRADED' });
  assert.deepEqual(pools[2], { name: 'boot-pool', used: 0.1, total: 0.25, health: 'ONLINE' });
  assert.deepEqual(lastPub(ctx, 'apps'), [
    { name: 'jellyfin', state: 'running', icon: '/api/art/a1' },
    { name: 'plex', state: 'stopped', icon: null },
    { name: 'sonarr', state: 'restarting', icon: '/api/art/a2' },
    { name: 'radarr', state: 'restarting', icon: null },
    { name: 'tautulli', state: 'stopped', icon: null },
    { name: 'pihole', state: 'running', icon: null },
  ]);
  const t3v = lastPub(ctx, 't3code');
  assert.equal(t3v.name, 'UbuntuVM');
  assert.equal(t3v.vmState, 'running');
  assert.equal(t3v.online, true);
  assert.equal(typeof t3v.latencyMs, 'number');
  assert.ok(t3v.checkedAt <= Date.now());
  assert.ok(ctx.reports.some((r) => r.ok === true));
  adapter.stop();
  await new Promise((r) => server.close(r));
  await new Promise((r) => t3.close(r));
});

test('truenas ignores APPS_IGNORE and handles unknown vm / no T3CODE_URL', async () => {
  const { server } = rpcServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const env = {
    TRUENAS_URL: 'http://127.0.0.1:' + server.address().port + '/',
    TRUENAS_API_KEY: 'k',
    APPS_IGNORE: 'plex, pihile' , // only plex ignored
    T3CODE_VM_MATCH: 'nope',
  };
  const ctx = makeCtx(env, { intervals: { pools: 40000, apps: 40000, t3code: 40000 } });
  const adapter = create(ctx);
  adapter.start();
  assert.ok(await waitFor(() => lastPub(ctx, 'apps')));
  assert.ok(!lastPub(ctx, 'apps').some((a) => a.name === 'plex'));
  const t3v = lastPub(ctx, 't3code');
  assert.equal(t3v.vmState, 'unknown');
  assert.equal(t3v.online, false);
  assert.equal(t3v.latencyMs, null);
  adapter.stop();
  await new Promise((r) => server.close(r));
});

test('truenas failure keeps last value, reports error without api key', async () => {
  const { server, state } = rpcServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const env = {
    TRUENAS_URL: 'http://127.0.0.1:' + server.address().port,
    TRUENAS_API_KEY: 'topsecret-abc123',
    T3CODE_VM_MATCH: 'UbuntuVM',
  };
  const ctx = makeCtx(env, { intervals: { pools: 60, apps: 40000, t3code: 40000 } });
  const adapter = create(ctx);
  adapter.start();
  assert.ok(await waitFor(() => lastPub(ctx, 'pools')));
  const goodPools = lastPub(ctx, 'pools');
  state.failPools = true;
  const badReports = () => ctx.reports.filter((r) => !r.ok);
  assert.ok(await waitFor(() => badReports().length > 0), 'expected a failure report');
  assert.equal(lastPub(ctx, 'pools'), goodPools);
  for (const r of badReports()) {
    assert.ok(!String(r.msg).includes('topsecret-abc123'), 'api key leaked: ' + r.msg);
  }
  state.failPools = false;
  assert.ok(await waitFor(() => ctx.reports.some((r) => r.ok)));
  adapter.stop();
  await new Promise((r) => server.close(r));
});

test('truenas unconfigured without env', async () => {
  const ctx = makeCtx({});
  const adapter = create(ctx);
  assert.equal(adapter.configured, false);
  adapter.start();
  adapter.stop();
  assert.equal(ctx.published.length, 0);
});

test('truenas reconnects after disconnect', async () => {
  const { server, conns, state } = rpcServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const env = {
    TRUENAS_URL: 'http://127.0.0.1:' + server.address().port,
    TRUENAS_API_KEY: 'k2',
    T3CODE_VM_MATCH: 'UbuntuVM',
  };
  const ctx = makeCtx(env, { intervals: { pools: 40000, apps: 40000, t3code: 40000 } });
  const adapter = create(ctx);
  adapter.start();
  assert.ok(await waitFor(() => lastPub(ctx, 'apps')));
  conns[conns.length - 1].close();
  assert.ok(await waitFor(() => lastPub(ctx, 'apps') && state.authKeys.length >= 2), 'did not re-auth');
  adapter.stop();
  await new Promise((r) => server.close(r));
});

// keep crypto import used for parity with other suites
void crypto;
