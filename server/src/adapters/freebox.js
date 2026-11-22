'use strict';
import crypto from 'node:crypto';

const AUTH_CODES = new Set(['auth_required', 'invalid_session']);
const PERMISSION_RE = /rights|permission|forbidden/i;

function create(ctx) {
  const env = ctx.env || {};
  const url = env.FREEBOX_URL;
  const appToken = env.FREEBOX_APP_TOKEN;
  const appId = env.FREEBOX_APP_ID || 'server-live-dashboard';
  const configured = Boolean(url && appToken);
  const iv = Object.assign({ connection: 2000, system: 60000 }, ctx.intervals);
  const root = configured ? url.replace(/\/+$/, '') : '';

  let apiBase = null;
  let sessionToken = null;
  let loginPromise = null;
  let connTimer = null;
  let sysTimer = null;
  let connBusy = false;
  let sysBusy = false;
  let connFailures = 0;
  let sysFailures = 0;
  let lastOk = null;
  let stopped = false;
  let last = null;
  let sysUptime = null;
  let sysAt = 0;

  function note(ok, message) {
    if (ok) { if (lastOk !== true) { ctx.report(true); lastOk = true; } }
    else { lastOk = false; ctx.report(false, message); }
  }

  async function httpJson(u, opts = {}) {
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 10000);
    let res;
    try {
      res = await fetch(u, {
        method: opts.method || 'GET',
        headers: opts.headers || {},
        body: opts.body,
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(to);
    }
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    if (res.status === 403) { const e = new Error('freebox: auth required'); e.auth = true; throw e; }
    if (!data) throw new Error('HTTP ' + res.status);
    /* /api_version is the one endpoint without the success/result wrapper. */
    if (opts.raw) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return data;
    }
    if (data.success !== true) {
      const e = new Error('freebox: ' + (data.error_code || 'request failed'));
      e.code = data.error_code || '';
      if (AUTH_CODES.has(data.error_code)) e.auth = true;
      throw e;
    }
    return data.result;
  }

  async function discover() {
    if (apiBase) return;
    const info = await httpJson(root + '/api_version', { raw: true });
    const major = String((info && info.api_version) || '').split('.')[0];
    if (!info || !info.api_base_url || !major) throw new Error('freebox: bad api_version');
    const rel = '/' + String(info.api_base_url).replace(/^\/+|\/+$/g, '') + '/';
    apiBase = root + rel + 'v' + major + '/';
  }

  async function login() {
    const ch = await httpJson(apiBase + 'login/');
    const challenge = ch && ch.challenge;
    if (!challenge) throw new Error('freebox: no challenge');
    const password = crypto.createHmac('sha1', appToken).update(challenge).digest('hex');
    const out = await httpJson(apiBase + 'login/session/', {
      method: 'POST',
      body: JSON.stringify({ app_id: appId, password }),
    });
    if (!out || !out.session_token) throw new Error('freebox: no session token');
    sessionToken = out.session_token;
  }

  function ensureSession() {
    if (sessionToken) return Promise.resolve();
    if (!loginPromise) loginPromise = login().finally(() => { loginPromise = null; });
    return loginPromise;
  }

  async function api(path) {
    await discover();
    await ensureSession();
    const call = () => httpJson(apiBase + path, { headers: { 'X-Fbx-App-Auth': sessionToken } });
    try {
      return await call();
    } catch (e) {
      if (!e.auth) throw e;
      sessionToken = null;
      await ensureSession();
      return await call();
    }
  }

  async function pollSystem() {
    try {
      const r = await api('system/');
      const main = Array.isArray(r) ? r[0] : r;
      sysUptime = main && Number.isFinite(main.uptime_val) ? main.uptime_val : null;
      sysAt = Date.now();
      sysFailures = 0;
    } catch (e) {
      if (e && e.code && PERMISSION_RE.test(e.code)) { sysUptime = null; return; }
      sysFailures = Math.min(sysFailures + 1, 5);
      note(false, 'freebox system poll failed: ' + e.message);
    }
  }

  async function pollConnection() {
    let r;
    try {
      r = await api('connection/');
      connFailures = 0;
      note(true);
    } catch (e) {
      connFailures = Math.min(connFailures + 1, 5);
      note(false, 'freebox poll failed: ' + e.message);
      return;
    }
    const uptime = sysUptime != null ? sysUptime + Math.floor((Date.now() - sysAt) / 1000) : null;
    last = {
      online: r.state === 'up',
      state: r.state,
      media: r.media != null ? r.media : null,
      uptime,
      down: ((r.rate_down || 0) * 8) / 1e6,
      up: ((r.rate_up || 0) * 8) / 1e6,
      maxDown: r.bandwidth_down != null ? r.bandwidth_down / 1e6 : null,
      maxUp: r.bandwidth_up != null ? r.bandwidth_up / 1e6 : null,
      totalDown: r.bytes_down != null ? r.bytes_down : (last ? last.totalDown : 0),
      totalUp: r.bytes_up != null ? r.bytes_up : (last ? last.totalUp : 0),
      at: Date.now(),
    };
    ctx.publish('freebox', last);
  }

  function scheduleConn() {
    if (stopped) return;
    const ms = connFailures ? Math.min(iv.connection * Math.pow(2, connFailures), 60000) : iv.connection;
    connTimer = setTimeout(async () => {
      if (stopped) return;
      if (!connBusy) {
        connBusy = true;
        try { await pollConnection(); } catch {}
        connBusy = false;
      }
      scheduleConn();
    }, ms);
  }

  function scheduleSys(firstDelay) {
    if (stopped) return;
    const ms = firstDelay ?? (sysFailures ? Math.min(iv.system * Math.pow(2, sysFailures), 300000) : iv.system);
    sysTimer = setTimeout(async () => {
      if (stopped) return;
      if (!sysBusy) {
        sysBusy = true;
        try { await pollSystem(); } catch {}
        sysBusy = false;
      }
      scheduleSys();
    }, ms);
  }

  return {
    name: 'freebox',
    configured,
    start() {
      if (!configured || stopped) return;
      scheduleConn();
      scheduleSys(iv.connection + 500);
    },
    stop() {
      stopped = true;
      if (connTimer) clearTimeout(connTimer);
      if (sysTimer) clearTimeout(sysTimer);
      connTimer = null;
      sysTimer = null;
    },
  };
}

export { create };
