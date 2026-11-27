'use strict';

import { sanitizeError } from '../sanitize.js';

/* Reads AI usage from T3 Code over its read-only RPC: each provider's usage windows, and the tokens its
   sessions used. The token needs orchestration:read for the windows and diagnostics:read for the history. */

const ORCHESTRATION_PROTOCOL = 2;
const TIMEOUT_MS = 10000;
/* A cold scan of every session log takes far longer than a config read. */
const STATS_TIMEOUT_MS = 120000;
const STATS_RETRY_MS = 60000;
const STATS_DAYS = 90;
const WINDOW_ORDER = ['session', 'weekly', 'monthly', 'other'];
/* A provider gets a card once it reports windows, or was used on this many days of the history. */
const MIN_ACTIVE_DAYS = 5;
const DAY_MS = 86400000;
const PROVIDERS = {
  claude: { name: 'Claude', vendor: 'Anthropic' },
  codex: { name: 'Codex', vendor: 'OpenAI' },
  opencode: { name: 'OpenCode', vendor: null },
  antigravity: { name: 'Antigravity', vendor: 'Google' },
  pi: { name: 'Pi', vendor: null },
  grok: { name: 'Grok', vendor: 'xAI' },
  cursor: { name: 'Cursor', vendor: null },
  muse: { name: 'Muse Code', vendor: null },
};
const PROVIDER_ORDER = Object.keys(PROVIDERS);
const rank = (id) => { const index = PROVIDER_ORDER.indexOf(id); return index < 0 ? PROVIDER_ORDER.length : index; };
/* The provider a config entry belongs to. T3 Code names Claude's driver claudeAgent but files its
   tokens under claude; every other driver keeps its name. A second instance is keyed `<driver>_<id>`. */
const DRIVERS = { claudeAgent: 'claude' };
const driverOf = (p) => {
  const driver = p.driver ?? String(p.instanceId ?? '').split('_')[0];
  return DRIVERS[driver] ?? driver;
};

function toWindows(windows) {
  return (Array.isArray(windows) ? windows : []).map((w) => {
    const resetsAt = Date.parse(w.resetsAt);
    return {
      id: String(w.id ?? w.label ?? ''),
      label: w.label || w.id,
      ...(w.kind ? { kind: w.kind } : {}),
      ...(w.modelIds?.length || w.providerIds?.length ? { scoped: true } : {}),
      used: Number(w.usedPercent) || 0,
      resetsAt: Number.isFinite(resetsAt) ? resetsAt : null,
      period: (Number(w.windowDurationMins) || 0) * 60000,
    };
  });
}

/* Hub quota sources can report accounts even when a provider's own probe is unavailable. */
function limitProviders(config) {
  const providers = Array.isArray(config?.providers) ? config.providers : [];
  const direct = providers
    .filter((provider) => provider.enabled && provider.auth?.status === 'authenticated' && provider.usageLimits?.windows?.length)
    .map((provider) => ({
      id: provider.instanceId,
      driver: driverOf(provider),
      name: provider.displayName || provider.driver,
      plan: typeof provider.usageLimits.plan === 'string' ? provider.usageLimits.plan : provider.auth.label ?? null,
      windows: provider.usageLimits.windows,
    }));
  const accounts = [];
  for (const [sourceIndex, source] of (config?.usageLimitSources ?? []).entries()) {
    const sourceLabel = source.label === source.origin?.replace(/^https?:\/\//, '') ? null : source.label;
    for (const account of source.accounts ?? []) {
      if (!account.usageLimits?.windows?.length) continue;
      const driver = DRIVERS[account.driver] ?? account.driver;
      accounts.push({ id: driver, driver, name: PROVIDERS[driver]?.name ?? source.label, source: sourceLabel, plan: account.plan ?? null, windows: account.usageLimits.windows });
    }
    for (const [accountIndex, account] of (source.quotaAccounts ?? []).entries()) {
      const provider = providers.find((item) => item.instanceId === account.providerInstanceId);
      if (!account.windows?.length) continue;
      const driver = provider ? driverOf(provider) : `http-quota-${sourceIndex}-${accountIndex}`;
      accounts.push({
        id: driver,
        driver,
        name: PROVIDERS[driver]?.name ?? account.label,
        source: provider ? sourceLabel : null,
        plan: null,
        windows: account.windows,
      });
    }
  }

  // A linked hub can report the same account as the native provider probe.
  const linked = new Set(accounts.map((account) => account.driver));
  accounts.unshift(...direct.filter((account) => !linked.has(account.driver)));
  const groups = new Map();
  for (const account of accounts) {
    if (!groups.has(account.driver)) groups.set(account.driver, { ...account, windows: new Map() });
    const group = groups.get(account.driver);
    if (group.plan !== account.plan) group.plan = null;
    if (group.source !== account.source) group.source = null;
    for (const window of account.windows) {
      const key = JSON.stringify([window.kind, window.label || window.id, window.windowDurationMins, window.modelIds?.slice().sort(), window.providerIds?.slice().sort()]);
      if (!group.windows.has(key)) group.windows.set(key, []);
      group.windows.get(key).push(window);
    }
  }
  return [...groups.values()].map((group) => ({
    ...group,
    windows: [...group.windows.values()].sort(([a], [b]) =>
      WINDOW_ORDER.indexOf(a.kind) - WINDOW_ORDER.indexOf(b.kind)).map((windows) => {
      const [first] = toWindows(windows);
      if (windows.length === 1) return first;
      const resets = windows.map((window) => Date.parse(window.resetsAt)).filter(Number.isFinite);
      return {
        ...first,
        used: windows.reduce((sum, window) => sum + (Number(window.usedPercent) || 0), 0) / windows.length,
        resetsAt: resets.length ? Math.min(...resets) : null,
        accountCount: windows.length,
      };
    }),
  }));
}

/* Home and AI Hub share each provider's account-pooled windows. */
function toUsage(config) {
  return limitProviders(config).map(({ id, name, windows }) => ({ id, name, windows }));
}

/* One card per linked provider: those that report windows, and those used often enough to matter.
   The plan is whatever T3 Code could learn about the account. Account details stay behind. */
function toHub(config, activeDays, history) {
  const providers = Array.isArray(config?.providers) ? config.providers : [];
  /* A provider is named after its tool, not after one of its configured instances. An instance can be
     called anything, and T3 Code files the tokens by tool whatever instance was used. */
  const knownAs = (id, fallback = id) => PROVIDERS[id]?.name ?? providers.find((p) => driverOf(p) === id && p.displayName)?.displayName ?? fallback;
  const subscriptions = new Map();
  for (const provider of limitProviders(config)) {
    const id = provider.driver;
    subscriptions.set(id, { id, provider: provider.source ?? PROVIDERS[id]?.vendor ?? null, name: knownAs(id, provider.name), plan: provider.plan, windows: provider.windows });
  }
  for (const [id, days] of activeDays) {
    if (days < MIN_ACTIVE_DAYS || subscriptions.has(id)) continue;
    subscriptions.set(id, { id, provider: PROVIDERS[id]?.vendor ?? null, name: knownAs(id), plan: null, windows: [] });
  }
  return {
    history,
    /* Every provider with tokens, including those too rarely used for a card, which the chart groups. */
    names: Object.fromEntries([...activeDays.keys()].map((id) => [id, knownAs(id)])),
    subscriptions: [...subscriptions.values()].sort((a, b) => rank(a.id) - rank(b.id) || a.id.localeCompare(b.id)),
  };
}

function dayRange(sinceDay, untilDay) {
  const days = [];
  const end = Date.parse(`${untilDay}T00:00:00Z`);
  for (let at = Date.parse(`${sinceDay}T00:00:00Z`); at <= end; at += DAY_MS) {
    days.push(new Date(at).toISOString().slice(0, 10));
  }
  return days;
}

/* Merges buckets to day, provider and model, which also drops local file paths.
   Rows are [day, provider, model, input, cached, cache writes, output, price, requests without a price]. */
function toHistory(summary) {
  const days = dayRange(summary.sinceDay, summary.untilDay);
  const dayIndex = new Map(days.map((day, index) => [day, index]));
  const merged = new Map();
  const usedDays = new Map();
  for (const bucket of Array.isArray(summary.buckets) ? summary.buckets : []) {
    const day = dayIndex.get(bucket.day);
    const totals = bucket.totals ?? {};
    const parts = [totals.uncachedInputTokens, totals.cachedInputTokens, totals.cacheCreationTokens, totals.outputTokens]
      .map((value) => Number(value) || 0);
    const provider = String(bucket.provider ?? 'other');
    if (day === undefined || !parts.some(Boolean)) continue;
    const key = `${day}\0${provider}\0${bucket.model}`;
    const row = merged.get(key) ?? { day, provider, model: String(bucket.model), parts: [0, 0, 0, 0], cost: 0, unpriced: 0 };
    parts.forEach((value, index) => { row.parts[index] += value; });
    row.cost += Number(bucket.costUsd) || 0;
    row.unpriced += Number(bucket.unpricedRecords) || 0;
    merged.set(key, row);
    if (!usedDays.has(provider)) usedDays.set(provider, new Set());
    usedDays.get(provider).add(day);
  }
  const rows = [...merged.values()]
    .sort((a, b) => a.day - b.day || rank(a.provider) - rank(b.provider) || a.model.localeCompare(b.model))
    .map((row) => [row.day, row.provider, row.model, ...row.parts, Math.round(row.cost * 10000) / 10000, row.unpriced]);
  return {
    history: { days, rows },
    activeDays: new Map([...usedDays].map(([id, used]) => [id, used.size])),
  };
}

function statsWindow(now, timeZone) {
  const untilDay = new Intl.DateTimeFormat('en-CA', { timeZone }).format(now);
  const since = Date.parse(`${untilDay}T00:00:00Z`) - (STATS_DAYS - 1) * DAY_MS;
  return { sinceDay: new Date(since).toISOString().slice(0, 10), untilDay, timeZone, resolution: 'day', awaitRefresh: true };
}

function create(ctx) {
  const env = ctx.env || {};
  const url = env.T3USAGE_URL;
  const token = env.T3USAGE_TOKEN;
  const configured = Boolean(url && token);
  const timeZone = env.T3USAGE_TIMEZONE || 'Europe/Paris';
  const iv = Object.assign({ usage: 60000, tokenStats: 600000 }, ctx.intervals);
  const WS = ctx.WebSocket || globalThis.WebSocket;
  const httpFetch = ctx.fetch || globalThis.fetch;
  const base = configured ? String(url).replace(/\/+$/, '') : '';

  let timer = null;
  let statsTimer = null;
  let stopped = false;
  let failures = 0;
  let lastSig = null;
  let lastConfig = null;
  let lastStats = null;
  let statsState = 'pending';
  let lastHub = null;
  let lastHistorySig = null;
  let lastStatsError = null;

  async function rpc(tag, payload, timeoutMs) {
    const response = await httpFetch(`${base}/api/auth/websocket-ticket/rpc`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(response.status === 401 || response.status === 403 ? 'rpc rejected' : `ticket HTTP ${response.status}`);
    const { ticket } = await response.json();
    if (!ticket) throw new Error('no ticket');
    const socketUrl = `${base.replace(/^http/, 'ws')}/ws?wsTicket=${encodeURIComponent(ticket)}`
      + `&orchestrationProtocol=${ORCHESTRATION_PROTOCOL}`;

    return new Promise((resolve, reject) => {
      const ws = new WS(socketUrl);
      let settled = false;
      let snapshot = null;
      let sources;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(limit);
        try { ws.close(); } catch { /* already closed */ }
        fn(value);
      };
      const limit = setTimeout(() => {
        if (snapshot) finish(resolve, { ...snapshot, usageLimitSources: sources ?? snapshot.usageLimitSources });
        else finish(reject, new Error('rpc timeout'));
      }, timeoutMs);
      ws.addEventListener('open', () => {
        ws.send(JSON.stringify({ _tag: 'Request', id: '1', tag, payload, headers: [] }));
      });
      ws.addEventListener('message', (event) => {
        let parsed;
        try { parsed = JSON.parse(event.data); } catch { return; }
        for (const message of Array.isArray(parsed) ? parsed : [parsed]) {
          if (message._tag === 'Ping') ws.send(JSON.stringify({ _tag: 'Pong' }));
          if (message._tag === 'Chunk' && String(message.requestId) === '1') {
            for (const event of message.values ?? []) {
              if (event.type === 'snapshot') snapshot = event.config;
              if (event.type === 'usageLimitSourcesUpdated') sources = event.payload?.sources;
              if (snapshot && Array.isArray(sources ?? snapshot.usageLimitSources)) {
                finish(resolve, { ...snapshot, usageLimitSources: sources ?? snapshot.usageLimitSources });
                return;
              }
            }
          }
          if (message._tag === 'Exit' && String(message.requestId) === '1') {
            if (message.exit?._tag === 'Success') finish(resolve, message.exit.value);
            else finish(reject, new Error('rpc rejected'));
            return;
          }
        }
      });
      ws.addEventListener('error', () => finish(reject, new Error('socket failed')));
      ws.addEventListener('close', () => {
        if (snapshot) finish(resolve, snapshot);
        else finish(reject, new Error('socket closed'));
      });
    });
  }

  /* Cards and history are published from the same provider list, so they always agree on names. */
  function publishHub() {
    if (!lastConfig && !lastStats) return;
    const hub = toHub(lastConfig, lastStats?.activeDays ?? new Map(), statsState);
    const sig = JSON.stringify(hub);
    if (sig === lastHub) return;
    lastHub = sig;
    ctx.publish('hub', hub);
  }

  async function poll() {
    let config;
    try {
      config = await rpc('subscribeServerConfig', { usageLimitSources: true }, TIMEOUT_MS);
    } catch {
      config = await rpc('server.getConfig', {}, TIMEOUT_MS);
    }
    // The fallback lacks hub sources. Keep their last reading until the stream sends a new list.
    lastConfig = { ...config, usageLimitSources: config.usageLimitSources ?? lastConfig?.usageLimitSources };
    const usage = toUsage(lastConfig);
    const sig = JSON.stringify(usage);
    if (sig !== lastSig) {
      lastSig = sig;
      ctx.publish('usage', usage);
    }
    publishHub();
  }

  async function pollStats() {
    const stats = toHistory(await rpc('server.getUsageSummary', statsWindow(new Date(), timeZone), STATS_TIMEOUT_MS));
    lastStats = stats;
    statsState = 'ok';
    publishHub();
    const sig = JSON.stringify(stats.history);
    if (sig !== lastHistorySig) {
      lastHistorySig = sig;
      ctx.publish('hubHistory', stats.history);
    }
  }

  /* History needs a wider token scope, so its failure must never affect the usage windows. */
  function scheduleStats(delay) {
    if (stopped) return;
    statsTimer = setTimeout(async () => {
      let failed = false;
      try {
        await pollStats();
        lastStatsError = null;
      } catch (error) {
        failed = true;
        const reason = error.name === 'TimeoutError' ? 'timeout' : error.message;
        /* A refused read means the token lacks diagnostics:read, which only a new token fixes. */
        statsState = reason === 'rpc rejected' ? 'denied' : 'failed';
        publishHub();
        if (reason !== lastStatsError) {
          lastStatsError = reason;
          const hint = reason === 'rpc rejected' ? ' (does the token have diagnostics:read?)' : '';
          console.warn(`[t3usage] token history unavailable: ${sanitizeError(reason)}${hint}`);
        }
      }
      /* T3 Code answers 503 while it starts, so a failed read comes back soon. */
      scheduleStats(failed ? (statsState === 'denied' ? iv.tokenStats : Math.min(iv.tokenStats, STATS_RETRY_MS)) : iv.tokenStats);
    }, delay);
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
      if (configured && !stopped) {
        schedule(0);
        scheduleStats(0);
      }
    },
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      if (statsTimer) clearTimeout(statsTimer);
      timer = null;
      statsTimer = null;
    },
  };
}

export { create, toHistory, toHub, toUsage };
