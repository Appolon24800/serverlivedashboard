import { test } from 'node:test';
import assert from 'node:assert/strict';
import { create, toUsage } from '../src/adapters/t3usage.js';

const CONFIG = {
  providers: [
    {
      instanceId: 'claudeAgent', displayName: 'Claude', enabled: true,
      auth: { status: 'authenticated', email: 'private@example.test' },
      usageLimits: { windows: [{ id: 'five_hour', label: 'Session', usedPercent: 91, resetsAt: '2026-11-21T22:10:00.000Z', windowDurationMins: 300 }] },
    },
    { instanceId: 'codex', enabled: true, auth: { status: 'unknown' }, usageLimits: { windows: [] } },
    { instanceId: 'off', enabled: false, auth: { status: 'authenticated' }, usageLimits: { windows: [{ id: 'x', usedPercent: 1 }] } },
  ],
};

class FakeSocket {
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
    FakeSocket.tag = request.tag;
    queueMicrotask(() => this.emit('message', {
      data: JSON.stringify([{ _tag: 'Exit', requestId: request.id, exit: { _tag: 'Success', value: CONFIG } }]),
    }));
  }
  close() {}
}

function harness(fetchImpl) {
  const published = [];
  const reports = [];
  const adapter = create({
    env: { T3USAGE_URL: 'https://t3.test:10443/', T3USAGE_TOKEN: 'secret-token-value' },
    publish: (topic, value) => published.push({ topic, value }),
    report: (ok, message) => reports.push({ ok, message }),
    WebSocket: FakeSocket,
    fetch: fetchImpl,
    intervals: { usage: 10000 },
  });
  return { adapter, published, reports };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 25));

test('keeps only authenticated providers with windows and drops account details', () => {
  const usage = toUsage(CONFIG);
  assert.equal(usage.length, 1);
  assert.deepEqual(usage[0], {
    id: 'claudeAgent',
    name: 'Claude',
    windows: [{ label: 'Session', used: 91, resetsAt: Date.parse('2026-11-21T22:10:00.000Z'), period: 18000000 }],
  });
  assert.ok(!JSON.stringify(usage).includes('private@example.test'));
});

test('reads server config through a ticketed protocol 2 socket', async (t) => {
  let auth = null;
  const h = harness(async (_url, options) => {
    auth = options.headers.authorization;
    return { ok: true, json: async () => ({ ticket: 'one-time' }) };
  });
  t.after(() => h.adapter.stop());
  h.adapter.start();
  await settle();
  assert.equal(auth, 'Bearer secret-token-value');
  assert.equal(FakeSocket.tag, 'server.getConfig');
  assert.match(FakeSocket.url, /^wss:\/\/t3\.test:10443\/ws\?wsTicket=one-time&orchestrationProtocol=2$/);
  assert.equal(h.published[0].topic, 'usage');
  assert.equal(h.reports.at(-1).ok, true);
});

test('failure keeps the last value and never exposes the token', async (t) => {
  const h = harness(async () => ({ ok: false, status: 401 }));
  t.after(() => h.adapter.stop());
  h.adapter.start();
  await settle();
  assert.equal(h.published.length, 0);
  assert.equal(h.reports.at(-1).ok, false);
  assert.ok(!h.reports.at(-1).message.includes('secret-token-value'));
});

test('is inactive without configuration', () => {
  const adapter = create({ env: {}, publish() {}, report() {} });
  assert.equal(adapter.configured, false);
  adapter.start();
  adapter.stop();
});
