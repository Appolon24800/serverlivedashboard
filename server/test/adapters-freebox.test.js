'use strict';
import test from 'node:test';
import assert from 'node:assert';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { create } from '../src/adapters/freebox.js';
import { jsonServer, makeCtx, lastPub, pubCount, waitFor } from './adapters-helpers.js';

const APP_TOKEN = 'topsecret-freebox-app-token';
const hmac = (chal) => crypto.createHmac('sha1', APP_TOKEN).update(chal).digest('hex');
const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', r));
const close = (srv) => new Promise((r) => srv.close(r));
const url = (srv) => 'http://127.0.0.1:' + srv.address().port;

function freeboxServer() {
  const state = { logins: 0, sessions: 0, sessionCalls: [], connAuth: [], failConn: false, expireOnce: false, connState: 'up', systemMode: 'ok' };
  const routes = {
    '/api_version': () => ({ api_base_url: '/api/', api_version: '16.1', box_model: 'fbxgw9-r1' }),
    '/api/v16/login/': () => { state.logins += 1; return { success: true, result: { challenge: 'chal-' + state.logins } }; },
    '/api/v16/login/session/': (req, res, u, body) => {
      state.sessionCalls.push(JSON.parse(body));
      state.sessions += 1;
      return { success: true, result: { session_token: 'sess-' + state.sessions } };
    },
    '/api/v16/connection/': (req, res) => {
      state.connAuth.push(req.headers['x-fbx-app-auth']);
      if (state.expireOnce && state.connAuth.length === 1) {
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ success: false, error_code: 'invalid_session', msg: 'expired' }));
        return;
      }
      if (state.failConn) { res.writeHead(500).end('boom'); return; }
      return {
        success: true,
        result: {
          state: state.connState, media: 'fiber', rate_down: 1250000, rate_up: 250000,
          bandwidth_down: 1000000000, bandwidth_up: 500000000, bytes_down: 123456789, bytes_up: 9876543,
          ipv4_pub: '1.2.3.4', ipv6_pub: '2001:db8::1',
        },
      };
    },
    '/api/v16/system/': () => {
      if (state.systemMode === 'noperm') return { success: false, error_code: 'insufficient_rights', msg: 'no' };
      return { success: true, result: [{ uptime_val: 100, sensor_status: 'fair' }] };
    },
  };
  return { server: jsonServer(routes), state };
}

test('freebox logs in with hmac, publishes converted units, excludes ip fields', async () => {
  const { server, state } = freeboxServer();
  await listen(server);
  const ctx = makeCtx({ FREEBOX_URL: url(server), FREEBOX_APP_TOKEN: APP_TOKEN }, { intervals: { connection: 40, system: 30 } });
  const adapter = create(ctx);
  assert.equal(adapter.configured, true);
  adapter.start();
  assert.ok(await waitFor(() => { const v = lastPub(ctx, 'freebox'); return v && v.uptime != null; }));
  assert.equal(state.sessionCalls.length, 1);
  assert.equal(state.sessionCalls[0].app_id, 'server-live-dashboard');
  assert.equal(state.sessionCalls[0].password, hmac('chal-1'));
  const v = lastPub(ctx, 'freebox');
  assert.deepEqual(Object.keys(v).sort(), ['at', 'down', 'maxDown', 'maxUp', 'media', 'online', 'state', 'totalDown', 'totalUp', 'up', 'uptime']);
  assert.equal(v.online, true); assert.equal(v.state, 'up'); assert.equal(v.media, 'fiber');
  assert.equal(v.down, 10); assert.equal(v.up, 2); assert.equal(v.maxDown, 1000); assert.equal(v.maxUp, 500);
  assert.equal(v.totalDown, 123456789); assert.equal(v.totalUp, 9876543); assert.ok(v.uptime >= 100);
  assert.ok(ctx.reports.some((r) => r.ok));
  adapter.stop();
  await close(server);
});

test('freebox renews session once after invalid_session', async () => {
  const { server, state } = freeboxServer();
  state.expireOnce = true;
  await listen(server);
  const ctx = makeCtx({ FREEBOX_URL: url(server), FREEBOX_APP_TOKEN: APP_TOKEN }, { intervals: { connection: 40, system: 60000 } });
  const adapter = create(ctx);
  adapter.start();
  assert.ok(await waitFor(() => state.connAuth.includes('sess-2')));
  assert.equal(state.connAuth[0], 'sess-1');
  assert.equal(state.sessionCalls.length, 2);
  assert.equal(state.sessionCalls[1].password, hmac('chal-2'));
  assert.equal(lastPub(ctx, 'freebox').online, true);
  adapter.stop();
  await close(server);
});

test('freebox keeps working with uptime null on system permission error', async () => {
  const { server, state } = freeboxServer();
  state.systemMode = 'noperm';
  await listen(server);
  const ctx = makeCtx({ FREEBOX_URL: url(server), FREEBOX_APP_TOKEN: APP_TOKEN }, { intervals: { connection: 40, system: 50 } });
  const adapter = create(ctx);
  adapter.start();
  assert.ok(await waitFor(() => pubCount(ctx, 'freebox') >= 3));
  assert.equal(lastPub(ctx, 'freebox').uptime, null);
  assert.equal(lastPub(ctx, 'freebox').online, true);
  assert.ok(state.logins >= 1);
  assert.ok(ctx.reports.every((r) => r.ok === true), JSON.stringify(ctx.reports));
  adapter.stop();
  await close(server);
});

test('freebox failure keeps last value, reports safely, recovers', async () => {
  const { server, state } = freeboxServer();
  await listen(server);
  const ctx = makeCtx({ FREEBOX_URL: url(server), FREEBOX_APP_TOKEN: APP_TOKEN }, { intervals: { connection: 40, system: 60000 } });
  const adapter = create(ctx);
  adapter.start();
  assert.ok(await waitFor(() => lastPub(ctx, 'freebox')));
  const good = lastPub(ctx, 'freebox');
  const goodCount = pubCount(ctx, 'freebox');
  state.failConn = true;
  const bad = () => ctx.reports.filter((r) => !r.ok);
  assert.ok(await waitFor(() => bad().length > 0), 'expected failure report');
  assert.equal(lastPub(ctx, 'freebox'), good);
  assert.equal(pubCount(ctx, 'freebox'), goodCount);
  for (const r of bad()) {
    assert.ok(!String(r.msg).includes(APP_TOKEN), 'app token leaked: ' + r.msg);
    assert.ok(!String(r.msg).includes('sess-'), 'session token leaked: ' + r.msg);
  }
  state.failConn = false;
  assert.ok(await waitFor(() => pubCount(ctx, 'freebox') > goodCount));
  assert.ok(await waitFor(() => ctx.reports.some((r) => r.ok)));
  adapter.stop();
  await close(server);
});

test('freebox publishes online false only when the router reports link down', async () => {
  const { server, state } = freeboxServer();
  state.connState = 'down';
  await listen(server);
  const ctx = makeCtx({ FREEBOX_URL: url(server), FREEBOX_APP_TOKEN: APP_TOKEN }, { intervals: { connection: 40, system: 60000 } });
  const adapter = create(ctx);
  adapter.start();
  assert.ok(await waitFor(() => lastPub(ctx, 'freebox')));
  const v = lastPub(ctx, 'freebox');
  assert.equal(v.online, false); assert.equal(v.state, 'down');
  adapter.stop();
  await close(server);
});

test('freebox unconfigured without url or token', async () => {
  assert.equal(create(makeCtx({ FREEBOX_URL: 'http://127.0.0.1:1' })).configured, false);
  assert.equal(create(makeCtx({ FREEBOX_APP_TOKEN: 'x' })).configured, false);
  const ctx = makeCtx({});
  const adapter = create(ctx);
  assert.equal(adapter.configured, false);
  adapter.start();
  adapter.stop();
  assert.equal(ctx.published.length, 0);
});

function authorizeServer(status) {
  const state = { status, authBodies: [] };
  const TOKEN = 'tool-secret-app-token';
  const routes = {
    '/api_version': () => ({ api_base_url: '/api/', api_version: '16.1', box_model: 'fbxgw9-r1' }),
    '/api/v16/login/authorize/': (req, res, u, body) => {
      if (req.method === 'POST') {
        state.authBodies.push(JSON.parse(body));
        return { success: true, result: { app_token: TOKEN, track_id: 7 } };
      }
      return { success: true, result: { status: state.status } };
    },
    '/api/v16/login/authorize/7': () => ({ success: true, result: { status: state.status } }),
  };
  return { server: jsonServer(routes), state, TOKEN };
}

function runTool(routerUrl, outFile) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, ['tools/freebox-authorize.mjs', routerUrl, outFile]);
    let out = ''; let err = '';
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, out, err }));
  });
}

test('authorize tool writes token with 0600 on granted, never prints it', async () => {
  const { server, state, TOKEN } = authorizeServer('granted');
  await listen(server);
  const outFile = path.join(os.tmpdir(), 'fbx-auth-' + process.pid + '-' + Date.now() + '.txt');
  const r = await runTool(url(server), outFile);
  assert.equal(r.code, 0, r.err);
  assert.ok(!r.out.includes(TOKEN) && !r.err.includes(TOKEN), 'token printed');  assert.equal(state.authBodies.length, 1);
  assert.deepEqual(state.authBodies[0], { app_id: 'server-live-dashboard', app_name: 'Server Live Dashboard', app_version: '1.0', device_name: 'TrueNAS' });
  assert.equal(fs.readFileSync(outFile, 'utf8'), TOKEN);
  assert.equal(fs.statSync(outFile).mode & 0o777, 0o600);
  fs.unlinkSync(outFile);
  await close(server);
});

test('authorize tool exits non-zero on denied without writing the file', async () => {
  const { server } = authorizeServer('denied');
  await listen(server);
  const outFile = path.join(os.tmpdir(), 'fbx-deny-' + process.pid + '-' + Date.now() + '.txt');
  const r = await runTool(url(server), outFile);
  assert.notEqual(r.code, 0);
  assert.match(r.err, /denied/i);
  assert.equal(fs.existsSync(outFile), false);
  await close(server);
});

test('authorize tool refuses to overwrite an existing file', async () => {
  const { server, TOKEN } = authorizeServer('granted');
  await listen(server);
  const outFile = path.join(os.tmpdir(), 'fbx-exist-' + process.pid + '-' + Date.now() + '.txt');
  fs.writeFileSync(outFile, 'old-content');
  const r = await runTool(url(server), outFile);
  assert.notEqual(r.code, 0);
  assert.match(r.err, /existing/i);
  assert.equal(fs.readFileSync(outFile, 'utf8'), 'old-content');
  fs.unlinkSync(outFile);
  assert.ok(!r.err.includes(TOKEN) && !r.out.includes(TOKEN));
  await close(server);
});
