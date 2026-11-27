'use strict';
import test from 'node:test';
import assert from 'node:assert';
import { create } from '../src/adapters/jellyfin.js';
import { jsonServer, makeCtx, lastPub, waitFor, sleep } from './adapters-helpers.js';

function session(over = {}) {
  return Object.assign({
    Id: 's1',
    UserName: 'alice',
    NowPlayingItem: {
      Id: 'item1',
      Name: 'Episode Name',
      SeriesName: 'Some Show',
      ParentIndexNumber: 2,
      IndexNumber: 5,
      MediaType: 'Video',
      RunTimeTicks: 22 * 1e7,
    },
    PlayState: { PlayMethod: 'Transcode', IsPaused: false, PositionTicks: 9 * 1e7 },
  }, over);
}

const AUDIO_SESSION = {
  Id: 's2',
  UserName: 'bob',
  NowPlayingItem: { Id: 'item2', Name: 'Song', MediaType: 'Audio', RunTimeTicks: 1e7 },
  PlayState: { PlayMethod: 'DirectStream' },
};

test('jellyfin maps sessions, caches art per item, sends auth header', async () => {
  const sessions = [session(), AUDIO_SESSION];
  const server = jsonServer({
    '/Sessions': (req, res, url, body, bodies) => {
      bodies.push({ auth: req.headers.authorization });
      return sessions;
    },
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const env = {
    JELLYFIN_URL: 'http://127.0.0.1:' + server.address().port + '/',
    JELLYFIN_API_KEY: 'jf-token-1',
  };
  const ctx = makeCtx(env, { intervals: { streams: 60 } });
  const adapter = create(ctx);
  assert.equal(adapter.configured, true);
  adapter.start();
  assert.ok(await waitFor(() => lastPub(ctx, 'streams')));
  let streams = lastPub(ctx, 'streams');
  assert.equal(streams.length, 1, 'audio session must be filtered out');
  const s = streams[0];
  assert.equal(s.id, 's1');
  assert.equal(s.title, 'Some Show');
  assert.equal(s.detail, 'S2 E5');
  assert.equal(s.user, 'alice');
  assert.equal(s.mode, 'Transcode');
  assert.equal(s.paused, false);
  assert.equal(s.duration, 22);
  assert.equal(s.position, 9);
  assert.ok(s.at <= Date.now());
  assert.equal(s.artUrl, '/api/art/a1');
  assert.equal(server.bodies[0].auth, 'MediaBrowser Token="jf-token-1"');
  assert.equal(ctx.artCalls.length, 1);
  assert.ok(ctx.artCalls[0].url.endsWith('/Items/item1/Images/Primary'));
  assert.equal(ctx.artCalls[0].headers.Authorization, 'MediaBrowser Token="jf-token-1"');
  await sleep(150);
  streams = lastPub(ctx, 'streams');
  assert.ok(ctx.published.filter((p) => p.topic === 'streams').length >= 2, 'should poll repeatedly');
  assert.equal(ctx.artCalls.length, 1, 'art must be cached per item id');
  adapter.stop();
  await new Promise((r) => server.close(r));
});

test('jellyfin film detail, direct mode, paused, missing ticks', async () => {
  const film = session({
    Id: 'sf',
    UserName: 'carol',
    NowPlayingItem: { Id: 'filmid', Name: 'Big Movie', MediaType: 'Video', RunTimeTicks: 100 * 1e7 },
    PlayState: { PlayMethod: 'DirectStream', IsPaused: true },
  });
  const server = jsonServer({ '/Sessions': () => [film] });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const ctx = makeCtx({
    JELLYFIN_URL: 'http://127.0.0.1:' + server.address().port,
    JELLYFIN_API_KEY: 'tok',
  }, { intervals: { streams: 60 } });
  const adapter = create(ctx);
  adapter.start();
  assert.ok(await waitFor(() => lastPub(ctx, 'streams')));
  const s = lastPub(ctx, 'streams')[0];
  assert.equal(s.title, 'Big Movie');
  assert.equal(s.detail, 'Film');
  assert.equal(s.mode, 'Direct');
  assert.equal(s.paused, true);
  assert.equal(s.position, null);
  adapter.stop();
  await new Promise((r) => server.close(r));
});

test('jellyfin http failure reports error without token, keeps old value', async () => {
  let status = 200;
  const server = jsonServer({
    '/Sessions': (req, res) => {
      if (status === 500) { res.writeHead(500); res.end('nope'); return undefined; }
      return [session()];
    },
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const ctx = makeCtx({
    JELLYFIN_URL: 'http://127.0.0.1:' + server.address().port,
    JELLYFIN_API_KEY: 'leak-check-token',
  }, { intervals: { streams: 60 } });
  const adapter = create(ctx);
  adapter.start();
  assert.ok(await waitFor(() => lastPub(ctx, 'streams')));
  const good = lastPub(ctx, 'streams');
  status = 500;
  const fails = () => ctx.reports.filter((r) => !r.ok);
  assert.ok(await waitFor(() => fails().length > 0), 'expected failure report');
  assert.equal(lastPub(ctx, 'streams'), good);
  for (const r of fails()) assert.ok(!String(r.msg).includes('leak-check-token'), 'token leaked');
  adapter.stop();
  await new Promise((r) => server.close(r));
});

test('jellyfin dates the position by the last playback check-in', async () => {
  const checkIn = Date.now() - 8000;
  const sessions = [
    session({ LastPlaybackCheckIn: new Date(checkIn).toISOString() }),
    session({ Id: 's3', LastPlaybackCheckIn: '0001-01-01T00:00:00.0000000Z' }),
  ];
  const server = jsonServer({ '/Sessions': () => sessions });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const ctx = makeCtx({
    JELLYFIN_URL: 'http://127.0.0.1:' + server.address().port,
    JELLYFIN_API_KEY: 'k',
  }, { intervals: { streams: 60 } });
  const adapter = create(ctx);
  adapter.start();
  assert.ok(await waitFor(() => lastPub(ctx, 'streams')?.length === 2));
  const [recent, unset] = lastPub(ctx, 'streams');
  assert.equal(recent.at, checkIn, 'a recent check-in dates the position');
  assert.ok(Date.now() - unset.at < 1000, 'an unset check-in falls back to the poll time');
  adapter.stop();
  await new Promise((r) => server.close(r));
});

test('jellyfin unconfigured without env', () => {
  const ctx = makeCtx({ JELLYFIN_URL: 'http://x' });
  const adapter = create(ctx);
  assert.equal(adapter.configured, false);
  adapter.start();
  adapter.stop();
  assert.equal(ctx.published.length, 0);
});
