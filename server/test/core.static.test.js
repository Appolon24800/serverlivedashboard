import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../src/http.js';
import { createState } from '../src/state.js';
import { createHub } from '../src/sse.js';
import { createArt } from '../src/art.js';
import { createPlayer } from '../src/player.js';

async function startServer(overrides = {}) {
  const state = createState();
  const hub = createHub();
  const art = createArt();
  const player = createPlayer({ publish: state.publish });
  state.subscribe((topic, value) => hub.broadcast(topic, value));
  const config = {
    port: 0,
    staticDir: overrides.staticDir ?? null,
    allowedOrigins: new Set(),
    companionToken: null,
  };
  const { server } = createApp({ config, state, hub, art, player });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

test('serves index.html for / and nested files with content types', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'dash-static-'));
  await mkdir(path.join(dir, 'sub'), { recursive: true });
  await writeFile(path.join(dir, 'index.html'), '<h1>hello</h1>');
  await writeFile(path.join(dir, 'styles.css'), 'body{}');
  await writeFile(path.join(dir, 'sub', 'app.js'), 'console.log(1)');
  const s = await startServer({ staticDir: dir });
  t.after(() => { s.server.close(); s.server.closeAllConnections(); });

  const index = await fetch(`${s.base}/`);
  assert.equal(index.status, 200);
  assert.match(index.headers.get('content-type'), /text\/html/);
  assert.equal(await index.text(), '<h1>hello</h1>');

  const css = await fetch(`${s.base}/styles.css`);
  assert.match(css.headers.get('content-type'), /text\/css/);

  const js = await fetch(`${s.base}/sub/app.js`);
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type'), /javascript/);

  const missing = await fetch(`${s.base}/nope.txt`);
  assert.equal(missing.status, 404);
});

test('blocks path traversal', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'dash-static-'));
  const secretDir = await mkdtemp(path.join(tmpdir(), 'dash-secret-'));
  const secret = path.join(secretDir, 'secret.txt');
  await writeFile(secret, 'top secret');
  await writeFile(path.join(dir, 'index.html'), 'ok');
  const s = await startServer({ staticDir: dir });
  t.after(() => { s.server.close(); s.server.closeAllConnections(); });

  const paths = ['/..%2f', '/..%5c', '/%2e%2e%2f', `/..%2f${path.basename(secretDir)}%2fsecret.txt`];
  for (const p of paths) {
    const status = await new Promise((resolve, reject) => {
      const req = http.get(
        { host: '127.0.0.1', port: s.server.address().port, path: p },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode));
        },
      );
      req.on('error', reject);
    });
    assert.ok(status === 403 || status === 404, `${p} must be rejected (got ${status})`);
  }
});
