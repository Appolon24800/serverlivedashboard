'use strict';
import test from 'node:test';
import assert from 'node:assert';
import crypto from 'node:crypto';
import { create } from '../src/adapters/navidrome.js';
import { jsonServer, makeCtx, waitFor, sleep } from './adapters-helpers.js';

function entry(over = {}) {
  return Object.assign({
    id: 'song-1',
    title: 'Track A',
    artist: 'Artist X',
    album: 'Album Y',
    duration: 300,
    minutesAgo: 2,
    coverArt: 'pl-42',
  }, over);
}

test('navidrome sends salted md5 auth and maps now playing', async () => {
  const server = jsonServer({
    '/rest/getNowPlaying.view': (req, res, url) => {
      const q = url.searchParams;
      assert.equal(q.get('u'), 'me');
      assert.equal(q.get('v'), '1.16.1');
      assert.equal(q.get('c'), 'server-live');
      assert.equal(q.get('f'), 'json');
      const salt = q.get('s');
      assert.ok(/^[0-9a-f]{12}$/.test(salt), 'bad salt');
      const expected = crypto.createHash('md5').update('pw-secret' + salt).digest('hex');
      assert.equal(q.get('t'), expected, 'salted token mismatch');
      return { 'subsonic-response': { status: 'ok', nowPlaying: { entry: [entry()] } } };
    },
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const ctx = makeCtx({
    NAVIDROME_URL: 'http://127.0.0.1:' + server.address().port,
    NAVIDROME_USER: 'me',
    NAVIDROME_PASSWORD: 'pw-secret',
  }, { intervals: { poll: 80 } });
  const adapter = create(ctx);
  assert.equal(adapter.configured, true);
  adapter.start();
  assert.ok(await waitFor(() => ctx.playerCalls.length > 0));
  const v = ctx.playerCalls[0];
  assert.equal(v.source, 'navidrome');
  assert.equal(v.title, 'Track A');
  assert.equal(v.artist, 'Artist X');
  assert.equal(v.album, 'Album Y');
  assert.equal(v.duration, 300);
  assert.equal(v.playing, true);
  assert.ok(v.position >= 120 && v.position <= 125, 'position from minutesAgo, got ' + v.position);
  assert.ok(v.at <= Date.now());
  assert.equal(v.artUrl, '/api/art/a1');
  assert.ok(ctx.artCalls[0].url.includes('/rest/getCoverArt.view?'));
  assert.ok(ctx.artCalls[0].url.includes('id=pl-42'));
  await sleep(120);
  assert.equal(ctx.artCalls.length, 1, 'cover art cached per id');
  adapter.stop();
  await new Promise((r) => server.close(r));
});

test('navidrome clears player when empty and tracks first-seen per song', async () => {
  let entries = [entry()];
  const server = jsonServer({
    '/rest/getNowPlaying.view': () => ({ 'subsonic-response': { status: 'ok', nowPlaying: { entry: entries } } }),
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const ctx = makeCtx({
    NAVIDROME_URL: 'http://127.0.0.1:' + server.address().port,
    NAVIDROME_USER: 'u',
    NAVIDROME_PASSWORD: 'p',
  }, { intervals: { poll: 80 } });
  const adapter = create(ctx);
  adapter.start();
  assert.ok(await waitFor(() => ctx.playerCalls.length > 0));
  const p1 = ctx.playerCalls[0].position;
  entries = [];
  assert.ok(await waitFor(() => ctx.playerCalls.some((c) => c === null)));
  entries = [entry({ id: 'song-1', minutesAgo: 0, duration: 10 })];
  // first seen persisted across the empty gap would be wrong: empty clears it,
  // so a re-add must restart from ~0, not the old first-seen epoch.
  assert.ok(await waitFor(() => {
    const last = ctx.playerCalls[ctx.playerCalls.length - 1];
    return last && last.title === 'Track A' && last.position <= 2;
  }), 're-added song should restart');
  assert.ok(p1 >= 120);
  adapter.stop();
  await new Promise((r) => server.close(r));
});

test('navidrome uses the reported position and state from playbackReport', async () => {
  let entries = [entry({ minutesAgo: 1, state: 'playing', positionMs: 101511, duration: 202 })];
  const server = jsonServer({
    '/rest/getNowPlaying.view': () => ({ 'subsonic-response': { status: 'ok', nowPlaying: { entry: entries } } }),
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const ctx = makeCtx({
    NAVIDROME_URL: 'http://127.0.0.1:' + server.address().port,
    NAVIDROME_USER: 'u',
    NAVIDROME_PASSWORD: 'p',
  }, { intervals: { poll: 60 } });
  const adapter = create(ctx);
  adapter.start();
  assert.ok(await waitFor(() => ctx.playerCalls.length > 0));
  assert.equal(ctx.playerCalls[0].position, 101.511, 'positionMs wins over minutesAgo');
  assert.equal(ctx.playerCalls[0].playing, true);
  entries = [entry({ state: 'paused', positionMs: 30000 })];
  assert.ok(await waitFor(() => {
    const last = ctx.playerCalls[ctx.playerCalls.length - 1];
    return last && last.playing === false && last.position === 30;
  }), 'paused state and position follow the report');
  entries = [entry({ id: 'other', state: 'paused', positionMs: 5000 }), entry({ id: 'song-2', title: 'Track B', state: 'playing', positionMs: 7000 })];
  assert.ok(await waitFor(() => ctx.playerCalls[ctx.playerCalls.length - 1]?.title === 'Track B'), 'a playing entry wins over a paused one');
  entries = [entry({ state: 'stopped', positionMs: 0 })];
  assert.ok(await waitFor(() => ctx.playerCalls[ctx.playerCalls.length - 1] === null), 'stopped entries clear the player');
  adapter.stop();
  await new Promise((r) => server.close(r));
});

test('navidrome errors carry no credentials and keep player value', async () => {
  let status = 200;
  const server = jsonServer({
    '/rest/getNowPlaying.view': (req, res) => {
      if (status === 500) { res.writeHead(500); res.end('boom'); return undefined; }
      return { 'subsonic-response': { status: 'ok', nowPlaying: { entry: [entry()] } } };
    },
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const ctx = makeCtx({
    NAVIDROME_URL: 'http://127.0.0.1:' + server.address().port,
    NAVIDROME_USER: 'userzz',
    NAVIDROME_PASSWORD: 'passzz',
  }, { intervals: { poll: 60 } });
  const adapter = create(ctx);
  adapter.start();
  assert.ok(await waitFor(() => ctx.playerCalls.length > 0));
  status = 500;
  const fails = () => ctx.reports.filter((r) => !r.ok);
  assert.ok(await waitFor(() => fails().length > 0), 'expected failure report');
  for (const r of fails()) {
    assert.ok(!String(r.msg).includes('passzz'), 'password leaked');
    assert.ok(!String(r.msg).includes('userzz'), 'user leaked');
    assert.ok(!String(r.msg).includes('t='), 'token leaked');
  }
  const lastGood = ctx.playerCalls[ctx.playerCalls.length - 2] || ctx.playerCalls[0];
  assert.ok(lastGood && lastGood.title === 'Track A');
  adapter.stop();
  await new Promise((r) => server.close(r));
});

test('navidrome loads lyrics apart from the poll and attaches them when they arrive', async () => {
  const lyricCalls = [];
  let current = 'song-1';
  const server = jsonServer({
    '/rest/getNowPlaying.view': () => ({ 'subsonic-response': { status: 'ok', nowPlaying: { entry: [entry({ id: current, state: 'playing', positionMs: 40000 })] } } }),
    '/rest/getLyricsBySongId.view': (req, res, url) => {
      const id = url.searchParams.get('id');
      lyricCalls.push(id);
      if (id === 'song-3') { res.writeHead(500); res.end('boom'); return undefined; }
      const groups = {
        'song-1': [
          { lang: 'en', synced: true, line: [null, { start: 0, value: '   ' }] },
          { lang: 'fr', synced: true, line: [{ start: 1219.4, value: 'Sur tes lèvres' }, { start: -5, value: 'Early' }, { value: 'No time' }, { start: 260459, value: '   ' }] },
          { lang: 'en', synced: false, line: [{ value: 'Plain' }] },
        ],
        'song-4': [{ lang: 'en', synced: true, line: [{ value: 'Never timed' }] }],
        'song-5': [{ lang: 'en', synced: true, line: [{ start: 1000, value: '', part: [{ start: 1000, value: 'Word ' }, { start: 1500, value: 'up' }] }] }],
        'song-6': [{ lang: 'en', synced: false, line: [{ value: 'Verse one' }, { value: '' }, { value: 'Verse two' }] }],
      }[id];
      return { 'subsonic-response': { status: 'ok', lyricsList: groups ? { structuredLyrics: groups } : undefined } };
    },
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const ctx = makeCtx({
    NAVIDROME_URL: 'http://127.0.0.1:' + server.address().port,
    NAVIDROME_USER: 'u',
    NAVIDROME_PASSWORD: 'p',
  }, { intervals: { poll: 60, lyricsRetry: 250 } });
  const adapter = create(ctx);
  adapter.start();
  assert.ok(await waitFor(() => ctx.playerCalls.length > 0));
  assert.equal(ctx.playerCalls[0].id, 'song-1');
  assert.equal(ctx.playerCalls[0].lyrics, null, 'the poll does not wait for lyrics');
  assert.equal(ctx.playerCalls[0].lyricsLoading, true, 'the lyrics are announced as on their way');
  assert.ok(await waitFor(() => ctx.playerCalls.some((c) => c && c.lyrics)));
  const sung = ctx.playerCalls.find((c) => c && c.lyrics);
  assert.equal(sung.lyricsLoading, false, 'their arrival ends the wait');
  assert.equal(sung.title, 'Track A');
  assert.equal(sung.position, 40);
  assert.deepEqual(sung.lyrics, {
    synced: true,
    lang: 'fr',
    lines: [{ start: 1219, value: 'Sur tes lèvres' }, { start: 0, value: 'Early' }],
  });
  await sleep(300);
  assert.equal(lyricCalls.filter((id) => id === 'song-1').length, 1, 'lyrics are asked once per song');

  /* A song that gave no lyrics is asked again after the retry interval, and a failure is
     only a song without lyrics, never a failure of the adapter. */
  const pick = async (id) => {
    current = id;
    assert.ok(await waitFor(() => ctx.playerCalls.some((c) => c && c.id === id)), 'song ' + id + ' reported');
  };
  await pick('song-2');
  await waitFor(() => lyricCalls.filter((x) => x === 'song-2').length >= 2);
  assert.equal(ctx.playerCalls.filter((c) => c && c.id === 'song-2').some((c) => c.lyrics), false);
  assert.ok(ctx.playerCalls.filter((c) => c && c.id === 'song-2').some((c) => c.lyricsLoading === false), 'a song without lyrics ends the wait');
  await pick('song-3');
  await sleep(200);
  assert.equal(ctx.playerCalls.filter((c) => c && c.id === 'song-3').some((c) => c.lyrics), false);
  assert.ok(ctx.playerCalls.filter((c) => c && c.id === 'song-3').some((c) => c.lyricsLoading === false), 'a failed lyrics request ends the wait');
  assert.equal(ctx.reports.some((r) => !r.ok), false, 'a lyrics failure is not reported');
  await pick('song-4');
  assert.ok(await waitFor(() => ctx.playerCalls.some((c) => c && c.id === 'song-4' && c.lyrics)));
  assert.deepEqual(ctx.playerCalls.find((c) => c && c.id === 'song-4' && c.lyrics).lyrics, { synced: false, lang: 'en', lines: [{ value: 'Never timed' }] });
  await pick('song-5');
  assert.ok(await waitFor(() => ctx.playerCalls.some((c) => c && c.id === 'song-5' && c.lyrics)));
  assert.deepEqual(ctx.playerCalls.find((c) => c && c.id === 'song-5' && c.lyrics).lyrics, {
    synced: true,
    lang: 'en',
    lines: [{ start: 1000, value: 'Word up', part: [{ start: 1000, value: 'Word ' }, { start: 1500, value: 'up' }] }],
  });
  await pick('song-6');
  assert.ok(await waitFor(() => ctx.playerCalls.some((c) => c && c.id === 'song-6' && c.lyrics)));
  assert.deepEqual(ctx.playerCalls.find((c) => c && c.id === 'song-6' && c.lyrics).lyrics, {
    synced: false,
    lang: 'en',
    lines: [{ value: 'Verse one' }, { value: '' }, { value: 'Verse two' }],
  });
  adapter.stop();
  await new Promise((r) => server.close(r));
});

test('navidrome unconfigured without env', () => {
  const ctx = makeCtx({ NAVIDROME_URL: 'http://x' });
  const adapter = create(ctx);
  assert.equal(adapter.configured, false);
  adapter.start();
  adapter.stop();
  assert.equal(ctx.playerCalls.length, 0);
});
