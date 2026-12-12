import { test } from 'node:test';
import assert from 'node:assert/strict';
import { create, toHistory, toHub, toUsage } from '../src/adapters/t3usage.js';

/* Shapes copied from T3 Code answers on 2026-11-23. */
const CONFIG = {
  providers: [
    {
      instanceId: 'claudeAgent', driver: 'claudeAgent', displayName: 'Claude', enabled: true,
      auth: { status: 'authenticated', type: 'Claude Pro', label: 'Claude Pro Subscription', email: 'private@example.test', workspaceId: 'private-org' },
      usageLimits: { windows: [{ id: 'five_hour', kind: 'session', label: 'Session', usedPercent: 91, resetsAt: '2026-11-21T22:10:00.000Z', windowDurationMins: 300 }] },
    },
    { instanceId: 'codex', driver: 'codex', displayName: 'Vikou Hub', enabled: true, auth: { status: 'unknown' }, usageLimits: { windows: [], unavailable: { reason: 'unsupported' } } },
    { instanceId: 'off', driver: 'codex', enabled: false, auth: { status: 'authenticated' }, usageLimits: { windows: [{ id: 'x', usedPercent: 1 }] } },
  ],
};

const SOURCES = [
  {
    id: 'zai', kind: 'cliproxy', label: 'Z.ai', accounts: [{
      id: 'private-zai-account', driver: 'antigravity', email: 'private@example.test',
      usageLimits: { windows: [{ id: 'zai-5h', kind: 'session', label: 'Z.ai GLM Coding Max · 5-hour', usedPercent: 11, windowDurationMins: 300 }] },
    }],
  },
  {
    id: 'vikou', kind: 'cliproxy', label: 'Vikou HUB', accounts: [100, 89].map((used, index) => ({
      id: `private-codex-${index}`, driver: 'codex', email: `private-${index}@example.test`,
      usageLimits: { windows: [
        { id: 'primary', kind: 'session', label: 'Session', usedPercent: used, resetsAt: `2026-11-26T14:${index ? '37' : '30'}:00.000Z`, windowDurationMins: 300 },
        { id: 'secondary', kind: 'weekly', label: 'Weekly', usedPercent: index ? 14 : 16, windowDurationMins: 10080 },
      ] },
    })),
  },
];

const SUMMARY = {
  sinceDay: '2026-11-20',
  untilDay: '2026-11-22',
  pricing: { status: 'fresh' },
  buckets: [
    { day: '2026-11-21', provider: 'codex', model: 'gpt-6.2-sol', sourcePath: '/home/private/a.jsonl', costUsd: 1.25, records: 2, unpricedRecords: 0, totals: { uncachedInputTokens: 10, cachedInputTokens: 80, cacheCreationTokens: 0, outputTokens: 10, reasoningTokens: 4 } },
    { day: '2026-11-21', provider: 'codex', model: 'gpt-6.2-sol', sourcePath: '/home/private/b.jsonl', costUsd: 0.75, records: 1, unpricedRecords: 1, totals: { uncachedInputTokens: 5, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 5, reasoningTokens: 0 } },
    { day: '2026-11-22', provider: 'claude', model: 'claude-opus-5-5', costUsd: 3, records: 1, unpricedRecords: 0, totals: { uncachedInputTokens: 1, cachedInputTokens: 2, cacheCreationTokens: 3, outputTokens: 4, reasoningTokens: 0 } },
    { day: '2026-11-22', provider: 'pi', model: 'empty', costUsd: 0, records: 1, unpricedRecords: 0, totals: { uncachedInputTokens: 0, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 0, reasoningTokens: 0 } },
    { day: '2026-10-01', provider: 'claude', model: 'outside', costUsd: 9, records: 1, unpricedRecords: 0, totals: { uncachedInputTokens: 9, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 0, reasoningTokens: 0 } },
  ],
};

class FakeSocket {
  static tags = [];
  static rejectStats = false;
  static sources = [];
  static rejectSubscription = false;
  constructor(url) {
    FakeSocket.url = url;
    this.listeners = {};
    queueMicrotask(() => this.emit('open', {}));
  }
  addEventListener(name, fn) { this.listeners[name] = fn; }
  emit(name, event) { this.listeners[name]?.(event); }
  send(raw) {
    const request = JSON.parse(raw);
    if (request._tag !== 'Request') return;
    FakeSocket.tags.push(request.tag);
    if (request.tag === 'subscribeServerConfig' && !FakeSocket.rejectSubscription) {
      FakeSocket.configPayload = request.payload;
      queueMicrotask(() => this.emit('message', { data: JSON.stringify({
        _tag: 'Chunk', requestId: request.id, values: [{ version: 1, type: 'snapshot', config: CONFIG }],
      }) }));
      queueMicrotask(() => this.emit('message', { data: JSON.stringify({
        _tag: 'Chunk', requestId: request.id, values: [{ version: 1, type: 'usageLimitSourcesUpdated', payload: { sources: FakeSocket.sources } }],
      }) }));
      return;
    }
    const stats = request.tag === 'server.getUsageSummary';
    FakeSocket.payload = stats ? request.payload : FakeSocket.payload;
    const exit = (stats && FakeSocket.rejectStats) || (request.tag === 'subscribeServerConfig' && FakeSocket.rejectSubscription)
      ? { _tag: 'Failure', cause: [] }
      : { _tag: 'Success', value: stats ? SUMMARY : CONFIG };
    queueMicrotask(() => this.emit('message', {
      data: JSON.stringify([{ _tag: 'Exit', requestId: request.id, exit }]),
    }));
  }
  close() {}
}

function harness(fetchImpl) {
  const published = [];
  const reports = [];
  const adapter = create({
    env: { T3USAGE_URL: 'https://t3.test:10443/', T3USAGE_TOKEN: 'secret-token-value', T3USAGE_TIMEZONE: 'Europe/Paris' },
    publish: (topic, value) => published.push({ topic, value }),
    report: (ok, message) => reports.push({ ok, message }),
    WebSocket: FakeSocket,
    fetch: fetchImpl,
    intervals: { usage: 10000 },
  });
  return { adapter, published, reports };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 40));
const last = (list, topic) => list.filter((item) => item.topic === topic).at(-1)?.value;

test('Home cards keep only signed-in providers with windows and drop account details', () => {
  const usage = toUsage(CONFIG);
  assert.deepEqual(usage, [{
    id: 'claudeAgent',
    name: 'Claude',
    windows: [{ id: 'five_hour', label: 'Session', kind: 'session', used: 91, resetsAt: Date.parse('2026-11-21T22:10:00.000Z'), period: 18000000 }],
  }]);
  assert.ok(!JSON.stringify(usage).includes('private'));
});

test('cards come from the usage windows and from often-used providers, with no account details', () => {
  const hub = toHub(CONFIG, new Map([['claude', 10], ['codex', 12], ['pi', 1]]), 'ok');
  assert.equal(hub.history, 'ok');
  assert.deepEqual(hub.subscriptions, [
    {
      id: 'claude', provider: 'Anthropic', name: 'Claude', plan: 'Claude Pro Subscription',
      windows: [{ id: 'five_hour', label: 'Session', kind: 'session', used: 91, resetsAt: Date.parse('2026-11-21T22:10:00.000Z'), period: 18000000 }],
    },
    /* Codex keeps its tool's name even though its instance is called "Vikou Hub". */
    { id: 'codex', provider: 'OpenAI', name: 'Codex', plan: null, windows: [] },
  ]);
  assert.deepEqual(hub.names, { claude: 'Claude', codex: 'Codex', pi: 'Pi' });
  assert.ok(!JSON.stringify(hub).includes('private'));
  assert.deepEqual(toHub({ providers: [] }, new Map(), 'denied').subscriptions, []);
});

test('token history merges by day, provider and model without local paths', () => {
  const { history, activeDays } = toHistory(SUMMARY);
  assert.deepEqual(history.days, ['2026-11-20', '2026-11-21', '2026-11-22']);
  /* Rows are [day, provider, model, input, cached, cache writes, output, price, requests without a price]. */
  assert.deepEqual(history.rows, [
    [1, 'codex', 'gpt-6.2-sol', 15, 80, 0, 15, 2, 1],
    [2, 'claude', 'claude-opus-5-5', 1, 2, 3, 4, 3, 0],
  ]);
  assert.deepEqual([...activeDays], [['codex', 1], ['claude', 1]]);
  assert.ok(!JSON.stringify(history).includes('/home/private'));
  assert.deepEqual(toHistory({}).history.rows, []);
});

test('reads the config and the token history through a ticketed protocol 2 socket', async (t) => {
  let auth = null;
  const h = harness(async (_url, options) => {
    auth = options.headers.authorization;
    return { ok: true, json: async () => ({ ticket: 'one-time' }) };
  });
  t.after(() => h.adapter.stop());
  h.adapter.start();
  await settle();
  assert.equal(auth, 'Bearer secret-token-value');
  assert.ok(FakeSocket.tags.includes('subscribeServerConfig'));
  assert.deepEqual(FakeSocket.configPayload, { usageLimitSources: true });
  assert.ok(FakeSocket.tags.includes('server.getUsageSummary'));
  assert.match(FakeSocket.url, /^wss:\/\/t3\.test:10443\/ws\?wsTicket=one-time&orchestrationProtocol=2$/);
  assert.deepEqual(Object.keys(FakeSocket.payload).sort(), ['awaitRefresh', 'resolution', 'sinceDay', 'timeZone', 'untilDay']);
  assert.equal(FakeSocket.payload.timeZone, 'Europe/Paris');
  assert.ok(h.published.some((item) => item.topic === 'usage'));
  assert.equal(last(h.published, 'hub').history, 'ok');
  assert.equal(last(h.published, 'hub').subscriptions[0].id, 'claude');
  assert.equal(last(h.published, 'hubHistory').rows.length, 2);
  assert.equal(h.reports.at(-1).ok, true);
});

test('failure keeps the last value and never exposes the token', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const h = harness(async () => ({ ok: false, status: 401 }));
  t.after(() => h.adapter.stop());
  h.adapter.start();
  await settle();
  assert.equal(h.published.length, 0);
  assert.equal(h.reports.at(-1).ok, false);
  assert.ok(!JSON.stringify(h.reports).includes('secret-token-value'));
  assert.ok(!JSON.stringify(console.warn.mock.calls).includes('secret-token-value'));
});

test('a refused history leaves the usage windows working and says why', async (t) => {
  FakeSocket.rejectStats = true;
  t.after(() => { FakeSocket.rejectStats = false; });
  t.mock.method(console, 'warn', () => {});
  const h = harness(async () => ({ ok: true, json: async () => ({ ticket: 'one-time' }) }));
  t.after(() => h.adapter.stop());
  h.adapter.start();
  await settle();
  assert.ok(h.published.some((item) => item.topic === 'usage'));
  assert.ok(!h.published.some((item) => item.topic === 'hubHistory'));
  assert.equal(last(h.published, 'hub').history, 'denied');
  assert.equal(last(h.published, 'hub').subscriptions[0].windows.length, 1, 'the cards are still there');
  assert.equal(h.reports.at(-1).ok, true);
  assert.match(JSON.stringify(console.warn.mock.calls), /diagnostics:read/);
});

test('is inactive without configuration', () => {
  const adapter = create({ env: {}, publish() {}, report() {} });
  assert.equal(adapter.configured, false);
  adapter.start();
  adapter.stop();
});


test('hub sources supply Codex and Antigravity windows independently of provider sign-in state', () => {
  const config = {
    ...CONFIG,
    providers: [...CONFIG.providers, { instanceId: 'antigravity', driver: 'antigravity', enabled: false, auth: { status: 'unknown' } }],
    usageLimitSources: SOURCES,
  };
  const hub = toHub(config, new Map(), 'ok');
  const codex = hub.subscriptions.find(provider => provider.id === 'codex');
  assert.equal(codex.windows[0].used, 94.5);
  assert.equal(codex.windows[0].accountCount, 2);
  assert.equal(codex.windows[0].resetsAt, Date.parse('2026-11-26T14:30:00.000Z'));
  assert.equal(codex.windows[1].used, 15);
  assert.equal(hub.subscriptions.find(provider => provider.id === 'antigravity').windows[0].used, 11);
  const usage = toUsage(config);
  assert.equal(usage.find(provider => provider.id === 'codex').windows[0].used, 94.5);
  assert.ok(!JSON.stringify({ hub, usage }).includes('private'));
});

test('the subscribed source stream reaches both Home and AI Hub', async (t) => {
  FakeSocket.sources = SOURCES;
  t.after(() => { FakeSocket.sources = []; });
  const h = harness(async () => ({ ok: true, json: async () => ({ ticket: 'one-time' }) }));
  t.after(() => h.adapter.stop());
  h.adapter.start();
  await settle();
  assert.equal(last(h.published, 'hub').subscriptions.find(provider => provider.id === 'codex').windows.length, 2);
  assert.equal(last(h.published, 'usage').find(provider => provider.id === 'antigravity').windows.length, 1);
});

test('standalone HTTP quotas keep their product name without publishing source account IDs', () => {
  const quota = { id: 'private-quota', label: 'Z.ai GLM Coding Max', windows: SOURCES[0].accounts[0].usageLimits.windows };
  const config = { ...CONFIG, usageLimitSources: [...SOURCES, { kind: 'http', quotaAccounts: [quota] }] };
  const hub = toHub(config, new Map(), 'ok');
  const product = hub.subscriptions.find(({ name }) => name === quota.label);
  assert.equal(product.windows[0].used, 11);
  assert.equal(toUsage(config).find(({ id }) => id === product.id).name, quota.label);
  assert.ok(!JSON.stringify(hub).includes(quota.id));
});

test('older servers that reject the source subscription keep the config fallback', async (t) => {
  FakeSocket.rejectSubscription = true;
  t.after(() => { FakeSocket.rejectSubscription = false; });
  const h = harness(async () => ({ ok: true, json: async () => ({ ticket: 'one-time' }) }));
  t.after(() => h.adapter.stop());
  h.adapter.start();
  await settle();
  assert.ok(FakeSocket.tags.includes('server.getConfig'));
  assert.equal(last(h.published, 'usage')[0].name, 'Claude');
  assert.equal(h.reports.at(-1).ok, true);
});

test('several servers share the accounts of the first and add the providers only others report', () => {
  const quota = (label, used) => ({ kind: 'http', quotaAccounts: [{ id: 'private-quota', label, windows: [{ id: 'q', label: 'Quota', usedPercent: used }] }] });
  const desktop = { ...CONFIG, usageLimitSources: [quota('Z.ai GLM Coding Max', 10)] };
  const vm = {
    providers: [
      { ...CONFIG.providers[0], usageLimits: { windows: [{ ...CONFIG.providers[0].usageLimits.windows[0], usedPercent: 50 }] } },
      { instanceId: 'grok', driver: 'grok', displayName: 'Grok', enabled: true, auth: { status: 'authenticated' }, usageLimits: { windows: [{ id: 'w', label: 'Weekly', usedPercent: 7 }] } },
    ],
    usageLimitSources: [quota('Other quota', 40), quota('Z.ai GLM Coding Max', 90)],
  };
  const usage = toUsage([desktop, vm]);
  assert.deepEqual(usage.map(({ id, name, windows }) => [id, name, windows[0].used]), [
    ['claudeAgent', 'Claude', 91],
    ['http-quota-0-0', 'Z.ai GLM Coding Max', 10],
    ['grok', 'Grok', 7],
    /* The VM numbers its first quota like the desktop's, so it gets its own id. */
    ['http-quota-0-0-1', 'Other quota', 40],
  ]);
  const hub = toHub([desktop, vm], new Map(), 'ok');
  assert.deepEqual(hub.subscriptions.map(({ id }) => id), ['claude', 'grok', 'http-quota-0-0', 'http-quota-0-0-1']);
  assert.equal(new Set(usage.map(({ id }) => id)).size, usage.length, 'Home keys its slides by id');
});

class HostSocket {
  static down = new Set();
  static summaries = {};
  static configs = {};
  constructor(url) {
    this.host = new URL(url).hostname;
    this.listeners = {};
    queueMicrotask(() => (HostSocket.down.has(this.host) ? this.emit('error', {}) : this.emit('open', {})));
  }
  addEventListener(name, fn) { this.listeners[name] = fn; }
  emit(name, event) { this.listeners[name]?.(event); }
  send(raw) {
    const request = JSON.parse(raw);
    if (request._tag !== 'Request') return;
    const value = request.tag === 'server.getUsageSummary' ? HostSocket.summaries[this.host] : HostSocket.configs[this.host];
    queueMicrotask(() => this.emit('message', {
      data: JSON.stringify([{ _tag: 'Exit', requestId: request.id, exit: { _tag: 'Success', value } }]),
    }));
  }
  close() {}
}

test('the history adds up every server and keeps a server that went off', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const day = (untilDay, buckets) => ({ sinceDay: '2026-11-20', untilDay, buckets });
  const bucket = (dayName, provider, input) => ({ day: dayName, provider, model: 'm', sourcePath: '/home/private/x.jsonl', costUsd: 1, unpricedRecords: 0, totals: { uncachedInputTokens: input, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 1 } });
  HostSocket.summaries = {
    'pc.test': day('2026-11-21', [bucket('2026-11-21', 'claude', 10), bucket('2026-11-21', 'claude', 5)]),
    'vm.test': day('2026-11-22', [bucket('2026-11-21', 'claude', 100), bucket('2026-11-22', 'codex', 7)]),
  };
  HostSocket.configs = { 'pc.test': CONFIG, 'vm.test': { providers: [] } };
  t.after(() => { HostSocket.down.clear(); });
  const published = [];
  const reports = [];
  const adapter = create({
    env: { T3USAGE_URL: 'https://pc.test:10443, http://vm.test:3773/', T3USAGE_TOKEN: 'pc-secret,vm-secret' },
    publish: (topic, value) => published.push({ topic, value }),
    report: (ok, message) => reports.push({ ok, message }),
    WebSocket: HostSocket,
    fetch: async (url, options) => {
      assert.equal(options.headers.authorization, url.startsWith('https://pc.test') ? 'Bearer pc-secret' : 'Bearer vm-secret');
      return { ok: true, json: async () => ({ ticket: 'one-time' }) };
    },
    intervals: { usage: 30, tokenStats: 30 },
  });
  t.after(() => adapter.stop());
  adapter.start();
  await settle();
  const history = last(published, 'hubHistory');
  assert.deepEqual(history.days, ['2026-11-20', '2026-11-21', '2026-11-22']);
  assert.deepEqual(history.rows, [[1, 'claude', 'm', 115, 0, 0, 3, 3, 0], [2, 'codex', 'm', 7, 0, 0, 1, 1, 0]]);
  assert.equal(last(published, 'usage')[0].name, 'Claude');
  assert.equal(reports.at(-1).ok, true);

  HostSocket.down.add('pc.test');
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(last(published, 'hubHistory').rows, history.rows, 'the desktop keeps its last reading');
  assert.equal(last(published, 'usage')[0].windows[0].used, 91);
  assert.equal(reports.at(-1).ok, false);
  assert.match(reports.at(-1).message, /\(pc\.test\): socket failed/);
  assert.ok(!JSON.stringify({ published, reports }).includes('secret'));
  assert.ok(!JSON.stringify(published).includes('/home/private'));
});
