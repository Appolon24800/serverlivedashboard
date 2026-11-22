'use strict';

/* Reads provider usage limits from T3 Code's server config over its read-only RPC. */
const ORCHESTRATION_PROTOCOL = 2;
const TIMEOUT_MS = 10000;

function toUsage(config) {
  const providers = Array.isArray(config?.providers) ? config.providers : [];
  return providers
    .filter((p) => p.enabled && p.auth?.status === 'authenticated' && p.usageLimits?.windows?.length)
    .map((p) => ({
      id: p.instanceId,
      name: p.displayName || p.driver,
      windows: p.usageLimits.windows.map((w) => {
        const resetsAt = Date.parse(w.resetsAt);
        return {
          label: w.label || w.id,
          used: Number(w.usedPercent) || 0,
          resetsAt: Number.isFinite(resetsAt) ? resetsAt : null,
          period: (Number(w.windowDurationMins) || 0) * 60000,
        };
      }),
    }));
}

function create(ctx) {
  const env = ctx.env || {};
  const url = env.T3USAGE_URL;
  const token = env.T3USAGE_TOKEN;
  const configured = Boolean(url && token);
  const iv = Object.assign({ usage: 60000 }, ctx.intervals);
  const WS = ctx.WebSocket || globalThis.WebSocket;
  const httpFetch = ctx.fetch || globalThis.fetch;
  const base = configured ? String(url).replace(/\/+$/, '') : '';

  let timer = null;
  let stopped = false;
  let failures = 0;
  let lastSig = null;

  async function readConfig() {
    const response = await httpFetch(`${base}/api/auth/websocket-ticket/rpc`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`ticket HTTP ${response.status}`);
    const { ticket } = await response.json();
    if (!ticket) throw new Error('no ticket');
    const socketUrl = `${base.replace(/^http/, 'ws')}/ws?wsTicket=${encodeURIComponent(ticket)}`
      + `&orchestrationProtocol=${ORCHESTRATION_PROTOCOL}`;

    return new Promise((resolve, reject) => {
      const ws = new WS(socketUrl);
      const finish = (fn, value) => {
        clearTimeout(limit);
        try { ws.close(); } catch { /* already closed */ }
        fn(value);
      };
      const limit = setTimeout(() => finish(reject, new Error('rpc timeout')), TIMEOUT_MS);
      ws.addEventListener('open', () => {
        ws.send(JSON.stringify({ _tag: 'Request', id: '1', tag: 'server.getConfig', payload: {}, headers: [] }));
      });
      ws.addEventListener('message', (event) => {
        let parsed;
        try { parsed = JSON.parse(event.data); } catch { return; }
        for (const message of Array.isArray(parsed) ? parsed : [parsed]) {
          if (message._tag === 'Ping') ws.send(JSON.stringify({ _tag: 'Pong' }));
          if (message._tag === 'Exit' && String(message.requestId) === '1') {
            if (message.exit?._tag === 'Success') finish(resolve, message.exit.value);
            else finish(reject, new Error('rpc rejected'));
            return;
          }
        }
      });
      ws.addEventListener('error', () => finish(reject, new Error('socket failed')));
    });
  }

  async function poll() {
    const usage = toUsage(await readConfig());
    const sig = JSON.stringify(usage);
    if (sig !== lastSig) {
      lastSig = sig;
      ctx.publish('usage', usage);
    }
  }

  function schedule(delay) {
    if (stopped) return;
    timer = setTimeout(async () => {
      try {
        await poll();
        failures = 0;
        ctx.report(true);
      } catch (error) {
        /* The computer being off is normal, so the last reading simply stays on screen. */
        failures = Math.min(failures + 1, 4);
        ctx.report(false, `t3 usage: ${error.name === 'TimeoutError' ? 'timeout' : error.message}`);
      }
      schedule(failures ? Math.min(iv.usage * 2 ** failures, 300000) : iv.usage);
    }, delay);
  }

  return {
    name: 't3usage',
    configured,
    start() {
      if (configured && !stopped) schedule(0);
    },
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}

export { create, toUsage };
