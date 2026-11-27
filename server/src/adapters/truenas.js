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
/* app.stats arrives every ~2.3 s. CPU and network are smoothed so the busiest list does not jump. */
const STATS_SMOOTH_MS = 15000;
const STATS_PUBLISH_MS = 5000;
const STATS_STALE_MS = 30000;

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

  /* Live per-app usage from the app.stats event: cpu is a percent of the whole host, network is bytes per second. */
  const stats = new Map();
  let lastApps = null;
  let lastStatsPublish = 0;
  let usageShown = false;

  function smooth(previous, value, weight) {
    return previous === null || previous === undefined ? value : previous + (value - previous) * weight;
  }

  function onStats(rows, now = Date.now()) {
    if (!Array.isArray(rows)) return;
    for (const row of rows) {
      if (!row || typeof row.app_name !== 'string') continue;
      const old = stats.get(row.app_name);
      const weight = old ? 1 - Math.exp(-(now - old.at) / STATS_SMOOTH_MS) : 1;
      const networks = Array.isArray(row.networks) ? row.networks : [];
      const sum = (key) => networks.reduce((total, n) => total + (Number(n[key]) || 0), 0);
      stats.set(row.app_name, {
        at: now,
        cpu: smooth(old?.cpu, Number(row.cpu_usage) || 0, weight),
        memory: Number(row.memory) || 0,
        rx: smooth(old?.rx, sum('rx_bytes'), weight),
        tx: smooth(old?.tx, sum('tx_bytes'), weight),
      });
    }
    if (lastApps && (!usageShown || now - lastStatsPublish >= STATS_PUBLISH_MS)) publishApps(now);
  }

  function withStats(app, now) {
    const s = stats.get(app.name);
    const live = s && app.state === 'running' && now - s.at <= STATS_STALE_MS;
    return {
      ...app,
      cpu: live ? Math.round(s.cpu * 100) / 100 : null,
      memory: live ? s.memory : null,
      rx: live ? Math.round(s.rx) : null,
      tx: live ? Math.round(s.tx) : null,
    };
  }

  function publishApps(now = Date.now()) {
    lastStatsPublish = now;
    usageShown = stats.size > 0;
    ctx.publish('apps', lastApps.map((app) => withStats(app, now)));
  }

  /* Read-only keys may lack the event; apps then publish without usage. */
  async function subscribeStats() {
    try {
      await rpc('core.subscribe', ['app.stats']);
    } catch { /* usage stays null */ }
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
    lastApps = await Promise.all(apps
      .filter((a) => !ignore.has(a.name))
      .map(async (a) => ({
        name: a.name,
        state: APP_STATES[a.state] || 'stopped',
        icon: await appIcon(a.metadata?.icon),
        update: Boolean(a.upgrade_available || a.image_updates_available),
      })));
    publishApps();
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
        subscribeStats();
      } catch (e) {
        ctx.report(false, 'truenas auth failed');
        try { ws.close(); } catch {}
      }
    });
    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg && msg.id != null) settled(msg.id, msg.error == null, msg.result);
      else if (msg?.method === 'collection_update' && msg.params?.collection === 'app.stats') onStats(msg.params.fields);
    });
    ws.addEventListener('close', () => {
      flushPending();
      stats.clear();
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
