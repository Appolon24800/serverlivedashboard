import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadAdapters } from '../src/loader.js';
import { createState } from '../src/state.js';
import { sanitizeError } from '../src/sanitize.js';

test('loads available adapters and tolerates missing modules', async (t) => {
  const state = createState();
  const logged = [];
  const log = {
    log: (msg) => logged.push(msg),
    error: (msg) => logged.push(msg),
  };
  const adapters = await loadAdapters(
    { env: process.env, publish: state.publish, art: {}, player: {} },
    log,
  );
  t.after(() => adapters.stop());
  const names = adapters.adapters.map((a) => a.name);
  assert.ok(names.includes('system'), 'system adapter must load');
  for (const missing of ['truenas', 'jellyfin', 'navidrome', 'github', 'arr', 'freebox', 't3usage', 'weather', 'bambu']) {
    if (!names.includes(missing)) {
      assert.ok(
        logged.some((l) => l.includes(missing)),
        `missing adapter ${missing} is logged by name`,
      );
    }
  }
});

test('system adapter reports into sources and the snapshot', async (t) => {
  const state = createState();
  const adapters = await loadAdapters(
    { env: { ...process.env, HOST_PROC: '/nonexistent-proc', HOST_SYS: '/nonexistent-sys' }, publish: state.publish, art: {}, player: {} },
    { log: () => {}, error: () => {} },
  );
  t.after(() => adapters.stop());
  await adapters.start();
  const snap = state.getSnapshot();
  assert.ok(snap.sources.system, 'system reports into sources');
  assert.equal(snap.sources.system.ok, true);
  assert.equal(snap.sources.system.configured, true);
  assert.equal(snap.sources.system.error, null);
  assert.ok(Number.isFinite(snap.sources.system.lastOk));
});

test('sanitizeError strips secrets and caps length', () => {
  const url = sanitizeError(new Error('connect ECONNREFUSED https://user:secretpw@truenas.local/api/v2'));
  assert.ok(!url.includes('secretpw'), 'credentials stripped');
  assert.ok(url.includes('truenas.local'), 'host kept');

  const token = sanitizeError(new Error('api_key=abcdef0123456789abcdef0123456789 failed'));
  assert.ok(!token.includes('abcdef0123456789'), 'token stripped');

  const long = sanitizeError(new Error(`x`.repeat(500)));
  assert.ok(long.length <= 160, `capped to 160, got ${long.length}`);

  const b64 = sanitizeError(new Error('bad token AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'));
  assert.ok(!b64.includes('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'));
});
