'use strict';
import { openPinnedTunnel } from '../pinned-tunnel.js';

const TB = 1e12;
const APP_STATES = {
  RUNNING: 'running',
  DEPLOYING: 'restarting',
  STOPPING: 'restarting',
  CRASHED: 'stopped',
  STOPPED: 'stopped',
};
const RPC_TIMEOUT = 15000;

function create(ctx) {
  const env = ctx.env || {};
  const url = env.TRUENAS_URL;
  const apiKey = env.TRUENAS_API_KEY;
  const configured = Boolean(url && apiKey);
  const iv = Object.assign({ pools: 30000, apps: 10000, t3code: 10000 }, ctx.intervals);
  const ignore = new Set(String(env.APPS_IGNORE || '').split(',').map((s) => s.trim()).filter(Boolean));
  const vmMatch = env.T3CODE_VM_MATCH || env.T3CODE_VM_NAME || 'UbuntuVM';
  const t3Url = env.T3CODE_URL || null;
  const WS = ctx.WebSocket || globalThis.WebSocket;
  const tlsPin = env.TRUENAS_TLS_SHA256 || null;
  let tunnel = null;

  /* TrueNAS revokes a key sent over plain HTTP, so only loopback test servers may skip TLS. */
  async function socketUrl() {
    const parsed = new URL(url);
    if (tlsPin) {
      tunnel ??= await openPinnedTunnel({ host: parsed.hostname, port: Number(parsed.port) || 443, sha256: tlsPin });
      return `ws://127.0.0.1:${tunnel.port}/api/current`;
    }
    const secure = parsed.protocol === 'wss:' || parsed.protocol === 'https:';
    if (!secure && !['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)) {
      throw new Error('TLS required');
    }
    return url.replace(/\/+$/, '') + '/api/current';
  }

  let ws = null;
  let stopped = false;
  let nextId = 1;
  const pending = new Map();
  const timers = {};
  const failCount = {};
  const busy = {};
  let lastOk = null;
  let pollTimersStarted = false;

  function note(ok, message) {
    if (ok) { if (lastOk !== true) { ctx.report(true); lastOk = true; } }
    else { lastOk = false; ctx.report(false, message); }
  }

  function rpc(method, params) {
    return new Promise((resolve, reject) => {
      if (!ws || ws.readyState !== 1) { reject(new Error('socket not open')); return; }
      const id = nextId++;
      const to = setTimeout(() => {
        pending.delete(id);
        reject(new Error(method + ' timeout'));
      }, RPC_TIMEOUT);
      pending.set(id, { resolve, reject, to });
      ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params: params || [] }));
    });
  }

  function settled(id, ok, value) {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    clearTimeout(p.to);
    if (ok) p.resolve(value); else p.reject(new Error('rpc error'));
  }

  function schedule(topic, ms, fn) {
    (async function tick() {
      if (stopped) return;
      if (!busy[topic]) {
        busy[topic] = true;
        try {
          await fn();
          failCount[topic] = 0;
          note(true);
        } catch (e) {
          failCount[topic] = Math.min((failCount[topic] || 0) + 1, 5);
          note(false, 'truenas ' + topic + ' poll failed: ' + (e && e.message ? e.message : 'error'));
        }
        busy[topic] = false;
      }
      const backoff = failCount[topic] ? Math.min(ms * Math.pow(2, failCount[topic]), 60000) : ms;
      timers[topic] = setTimeout(tick, backoff);
    })();
  }

  async function pollPools() {
    const pools = await rpc('pool.query', []);
    /* Raw pool size includes RAIDZ parity, so prefer the root dataset's usable space. */
    const datasets = new Map();
    try {
      const rows = await rpc('pool.dataset.query', [
        [['id', 'in', pools.map((p) => p.name)]],
        { extra: { retrieve_children: false } },
      ]);
      rows.forEach((row) => datasets.set(row.id, row));
    } catch { /* fall back to raw pool figures */ }
    const out = pools.map((p) => {
      const root = datasets.get(p.name);
      const used = root?.used?.parsed;
      const free = root?.available?.parsed;
      const usable = Number.isFinite(used) && Number.isFinite(free);
      return {
        name: p.name,
        used: (usable ? used : p.allocated || 0) / TB,
        total: (usable ? used + free : p.size || 0) / TB,
        health: p.status || 'UNKNOWN',
      };
    });
    try {
      const boot = await rpc('boot.get_state', []);
      if (boot && boot.name && (boot.size != null || boot.allocated != null)) {
        out.push({
          name: boot.name,
          used: (boot.allocated || 0) / TB,
          total: (boot.size || 0) / TB,
          health: boot.status || boot.health || 'ONLINE',
        });
      }
    } catch { /* boot pool is optional */ }
    ctx.publish('pools', out);
  }

  /* Icons come from the app registry; each URL is fetched once and served from the art cache. */
  const iconCache = new Map();

  async function appIcon(url, now = Date.now()) {
    if (!url || !ctx.art) return null;
    const entry = iconCache.get(url);
    if (entry && (entry.path || now < entry.retryAt)) return entry.path;
    let path = null;
    try {
      path = await ctx.art.fetch(url);
    } catch {
      path = null;
    }
    iconCache.set(url, { path, retryAt: now + 3_600_000 });
    return path;
  }

  async function pollApps() {
    const apps = await rpc('app.query', []);
    const out = await Promise.all(apps
      .filter((a) => !ignore.has(a.name))
      .map(async (a) => ({
        name: a.name,
        state: APP_STATES[a.state] || 'stopped',
        icon: await appIcon(a.metadata?.icon),
      })));
    ctx.publish('apps', out);
  }

  async function pollT3code() {
    const rx = new RegExp(String(vmMatch).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const vms = await rpc('vm.query', []);
    const vm = vms.find((v) => rx.test(v.name || ''));
    const vmStatus = typeof vm?.status === 'object' ? vm.status?.state : vm?.status;
    const vmState = vm ? (vmStatus === 'RUNNING' ? 'running' : 'stopped') : 'unknown';
    let online = false;
    let latencyMs = null;
    if (t3Url) {
      const t0 = Date.now();
      try {
        const ctrl = new AbortController();
        const to = setTimeout(() => ctrl.abort(), 3000);
        await fetch(t3Url, { signal: ctrl.signal, redirect: 'manual' });
        clearTimeout(to);
        online = true;
        latencyMs = Date.now() - t0;
      } catch {
        online = false;
        latencyMs = null;
      }
    }
    ctx.publish('t3code', {
      name: env.T3CODE_VM_NAME || (vm ? vm.name : vmMatch),
      vmState,
      online,
      latencyMs,
      checkedAt: Date.now(),
    });
  }

  function startPolls() {
    if (pollTimersStarted) return;
    pollTimersStarted = true;
    schedule('pools', iv.pools, pollPools);
    schedule('apps', iv.apps, pollApps);
    schedule('t3code', iv.t3code, pollT3code);
  }

  function clearPolls() {
    for (const k of Object.keys(timers)) clearTimeout(timers[k]);
    for (const k of Object.keys(timers)) delete timers[k];
  }

  function flushPending() {
    for (const [id, p] of pending) { clearTimeout(p.to); p.reject(new Error('socket closed')); }
    pending.clear();
  }

  let reconnectTimer = null;
  let connectFailures = 0;

  async function connect() {
    if (stopped) return;
    let opened = false;
    let gotAuth = false;
    try {
      const target = await socketUrl();
      if (stopped) return;
      ws = new WS(target);
    } catch (e) {
      ctx.report(false, 'truenas connect failed');
      reconnectTimer = setTimeout(connect, Math.min(1000 * Math.pow(2, ++connectFailures), 60000));
      return;
    }
    ws.addEventListener('open', async () => {
      opened = true;
      try {
        await rpc('auth.login_with_api_key', [apiKey]);
        gotAuth = true;
        connectFailures = 0;
        startPolls();
      } catch (e) {
        ctx.report(false, 'truenas auth failed');
        try { ws.close(); } catch {}
      }
    });
    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg && msg.id != null) settled(msg.id, msg.error == null, msg.result);
    });
    ws.addEventListener('close', () => {
      flushPending();
      clearPolls();
      pollTimersStarted = false;
      if (stopped) return;
      if (opened && gotAuth) connectFailures = 0;
      reconnectTimer = setTimeout(connect, Math.min(1000 * Math.pow(2, Math.min(++connectFailures, 6)), 60000));
    });
    ws.addEventListener('error', () => {});
  }

  return {
    name: 'truenas',
    configured,
    start() {
      if (!configured || stopped) return;
      connect();
    },
    stop() {
      stopped = true;
      clearPolls();
      if (reconnectTimer) clearTimeout(reconnectTimer);
      tunnel?.close();
      tunnel = null;
      flushPending();
      if (ws) { try { ws.close(); } catch {} try { ws.terminate && ws.terminate(); } catch {} }
      ws = null;
    },
  };
}

export { create };
