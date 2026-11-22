'use strict';
import test from 'node:test';
import assert from 'node:assert';
import { create } from '../src/adapters/arr.js';
import { jsonServer, makeCtx, lastPub, pubCount, sleep, waitFor } from './adapters-helpers.js';

const NOW = Date.now();
const ago = (ms) => new Date(NOW - ms).toISOString();

const SERIES = { id: 1, title: 'Show', images: [{ coverType: 'poster', url: '/MediaCover/1/poster.jpg?tvdb=2' }] };
function srec(mins, ep, eventType = 'downloadFolderImported', series = SERIES) {
  return { eventType, date: ago(mins * 60000), series, episode: ep };
}
const ep = (id, s, e, title) => ({ id, seasonNumber: s, episodeNumber: e, title });
function listen(server) {
  return new Promise((r) => server.listen(0, '127.0.0.1', r));
}
const port = (s) => 'http://127.0.0.1:' + s.address().port;

test('arr sonarr filters events, groups episode/season, header auth, caches art', async () => {
  const server = jsonServer({
    '/api/v3/history': (req, res, url, body, bodies) => {
      bodies.push({ key: req.headers['x-api-key'], search: url.search });
      return { records: [
        srec(1, ep(10, 2, 5, 'Pilot')),
        srec(2, ep(10, 2, 5, 'Pilot'), 'episodeGrabbed'),
        srec(5, ep(1, 1, 1, 'One')), srec(20, ep(2, 1, 2, 'Two')),
        srec(40, ep(3, 1, 3, 'Three')), srec(45, ep(1, 1, 1, 'One')),
        srec(8 * 60, ep(4, 1, 4, 'Old')),
      ] };
    },
  });
  await listen(server);
  const ctx = makeCtx({ SONARR_URL: port(server) + '/', SONARR_API_KEY: 'so-key' }, { intervals: { recent: 60 } });
  const adapter = create(ctx);
  assert.equal(adapter.name, 'arr');
  assert.equal(adapter.configured, true);
  adapter.start();
  assert.ok(await waitFor(() => lastPub(ctx, 'recent')));
  let items = lastPub(ctx, 'recent');
  assert.equal(items.length, 3);
  const [e1, e2, e3] = items;
  assert.equal(e1.kind, 'episode');
  assert.equal(e1.title, 'Show');
  assert.equal(e1.subtitle, 'S02E05 · Pilot');
  assert.ok(Math.abs(e1.addedAt - (NOW - 60000)) < 2000);
  assert.equal(e1.source, 'sonarr');
  assert.equal(e1.artUrl, '/api/art/a1');
  assert.equal(e2.kind, 'season');
  assert.equal(e2.subtitle, 'Season 1 · 3 episodes');
  assert.equal(e2.id, 'sonarr:1:1:' + e2.addedAt);
  assert.equal(e3.kind, 'episode');
  assert.equal(e3.subtitle, 'S01E04 · Old');
  assert.notEqual(e3.id, e2.id);
  assert.equal(server.bodies[0].key, 'so-key');
  assert.ok(!server.bodies[0].search.includes('apikey'), 'key must not be a query param');
  assert.equal(ctx.artCalls.length, 1);
  assert.ok(ctx.artCalls[0].url.endsWith('/MediaCover/1/poster.jpg'), 'query stripped');
  assert.equal(ctx.artCalls[0].headers['X-Api-Key'], 'so-key');
  await sleep(150);
  assert.equal(pubCount(ctx, 'recent'), 1, 'unchanged data must not republish');
  assert.equal(ctx.artCalls.length, 1, 'art cached across polls');
  assert.ok(ctx.reports.every((r) => r.ok));
  adapter.stop();
  await new Promise((r) => server.close(r));
});

test('arr radarr one item per movie with year subtitle', async () => {
  const movie = (id, title, year) => ({ id, title, year, images: [{ coverType: 'poster', url: '/MediaCover/m' + id + '.jpg' }] });
  const server = jsonServer({
    '/api/v3/history': () => ({ records: [
      { eventType: 'downloadFolderImported', date: ago(10 * 60000), movie: movie(7, 'Film', 2019) },
      { eventType: 'downloadFolderImported', date: ago(60 * 60000), movie: movie(7, 'Film', 2019) },
      { eventType: 'movieFileDeleted', date: ago(5 * 60000), movie: movie(9, 'Gone', 2001) },
      { eventType: 'downloadFolderImported', date: ago(30 * 60000), movie: movie(8, 'Other', 2022) },
    ] }),
  });
  await listen(server);
  const ctx = makeCtx({ RADARR_URL: port(server), RADARR_API_KEY: 'ra-key' }, { intervals: { recent: 60 } });
  const adapter = create(ctx);
  adapter.start();
  assert.ok(await waitFor(() => lastPub(ctx, 'recent')));
  const items = lastPub(ctx, 'recent');
  assert.equal(items.length, 2);
  assert.equal(items[0].id, 'radarr:7');
  assert.equal(items[0].kind, 'movie');
  assert.equal(items[0].title, 'Film');
  assert.equal(items[0].subtitle, '2019');
  assert.ok(Math.abs(items[0].addedAt - (NOW - 10 * 60000)) < 2000);
  assert.equal(items[1].id, 'radarr:8');
  adapter.stop();
  await new Promise((r) => server.close(r));
});

test('arr lidarr album grouping and 3-album artist collapse', async () => {
  const artistA = { id: 1, title: 'Artist A', images: [{ coverType: 'poster', url: '/Artists/1.jpg' }] };
  const artistB = { id: 2, title: 'Artist B', images: [{ coverType: 'poster', url: '/Artists/2.jpg' }] };
  const album = (id, title, year) => ({ id, title, year, images: [{ coverType: 'cover', url: '/MediaCover/' + id + '.jpg' }] });
  const lrec = (mins, a, ar, eventType = 'trackFileImported') => ({ eventType, date: ago(mins * 60000), album: a, artist: ar });
  const server = jsonServer({
    '/api/v1/history': () => ({ records: [
      lrec(30, album(101, 'A1', 2021), artistA),
      lrec(60, album(101, 'A1', 2021), artistA),
      lrec(120, album(102, 'A2', 2022), artistA),
      lrec(180, album(103, 'A3', 2023), artistA, 'downloadImported'),
      lrec(60, album(201, 'B1', 2020), artistB),
      lrec(600, album(202, 'B2', 2019), artistB),
      lrec(5, album(999, 'X', 2000), artistB, 'trackRetagged'),
    ] }),
  });
  await listen(server);
  const ctx = makeCtx({ LIDARR_URL: port(server), LIDARR_API_KEY: 'li-key' }, { intervals: { recent: 60 } });
  const adapter = create(ctx);
  adapter.start();
  assert.ok(await waitFor(() => lastPub(ctx, 'recent')));
  const items = lastPub(ctx, 'recent');
  assert.equal(items.length, 3);
  assert.equal(items[0].kind, 'artist');
  assert.equal(items[0].title, 'Artist A');
  assert.equal(items[0].subtitle, '3 albums');
  assert.ok(Math.abs(items[0].addedAt - (NOW - 30 * 60000)) < 2000);
  assert.equal(items[0].artUrl, '/api/art/a1');
  assert.equal(items[1].kind, 'album');
  assert.equal(items[1].subtitle, 'Artist B · 2020');
  assert.equal(items[2].subtitle, 'Artist B · 2019');
  adapter.stop();
  await new Promise((r) => server.close(r));
});

test('arr collapses a same-hour lidarr bulk import into one card', async () => {
  const albums = [];
  for (let i = 0; i < 6; i += 1) {
    const artist = { id: i, title: 'Artist ' + i, images: [] };
    albums.push({ eventType: 'trackFileImported', date: ago((i + 1) * 60000), album: { id: 500 + i, title: 'L' + i, year: 2020, images: [] }, artist });
  }
  const older = { id: 90, title: 'Old One', year: 2001, images: [] };
  albums.push({ eventType: 'trackFileImported', date: ago(3 * 24 * 3600 * 1000), album: older, artist: { id: 90, title: 'Old Artist', images: [] } });
  const server = jsonServer({ '/api/v1/history': () => ({ records: albums }) });
  await listen(server);
  const ctx = makeCtx({ LIDARR_URL: port(server), LIDARR_API_KEY: 'li-key' }, { intervals: { recent: 60 } });
  const adapter = create(ctx);
  adapter.start();
  assert.ok(await waitFor(() => lastPub(ctx, 'recent')));
  const items = lastPub(ctx, 'recent');
  assert.equal(items.length, 2);
  assert.equal(items[0].kind, 'music');
  assert.equal(items[0].title, '6 albums');
  assert.equal(items[0].subtitle, '6 artists');
  assert.equal(items[1].title, 'Old One');
  adapter.stop();
  await new Promise((r) => server.close(r));
});

test('arr takes albums from navidrome instead of lidarr when both are configured', async () => {
  const album = (id, name, artist, hours, coverArt) => ({
    id, name, artist, artistId: artist, year: 1998, coverArt, created: ago(hours * 3600 * 1000),
  });
  const queries = [];
  const lidarrCalls = [];
  const navidrome = jsonServer({
    '/rest/getAlbumList2.view': (req, res, url) => {
      queries.push(url.searchParams);
      return { 'subsonic-response': { status: 'ok', albumList2: { album: [
        album('old', 'Older', 'Solo', 200, 'al-old'),
        album('new', 'Duvet', 'boa', 1, 'al-new'),
        album('bare', 'No Cover', 'Solo', 2, undefined),
        album('t1', 'T1', 'Band', 50, 'al-t1'),
        album('t2', 'T2', 'Band', 51, 'al-t2'),
        album('t3', 'T3', 'Band', 52, 'al-t3'),
      ] } } };
    },
  });
  const lidarr = jsonServer({ '/api/v1/history': () => { lidarrCalls.push(1); return { records: [] }; } });
  await listen(navidrome);
  await listen(lidarr);
  const ctx = makeCtx({
    LIDARR_URL: port(lidarr), LIDARR_API_KEY: 'li-key',
    NAVIDROME_URL: port(navidrome), NAVIDROME_USER: 'me', NAVIDROME_PASSWORD: 'secret',
  }, { intervals: { recent: 60 } });
  const adapter = create(ctx);
  adapter.start();
  assert.ok(await waitFor(() => lastPub(ctx, 'recent')));
  const items = lastPub(ctx, 'recent');
  assert.deepEqual(items.map((i) => i.title), ['Duvet', 'No Cover', 'Band', 'Older']);
  assert.equal(items[0].subtitle, 'boa · 1998');
  assert.ok(items[0].artUrl);
  assert.equal(items[1].artUrl, null);
  assert.equal(items[2].kind, 'artist');
  assert.equal(items[2].subtitle, '3 albums');
  assert.equal(queries[0].get('type'), 'newest');
  assert.equal(queries[0].get('u'), 'me');
  assert.equal(queries[0].has('p'), false, 'password must not be sent');
  assert.equal(lidarrCalls.length, 0);
  adapter.stop();
  await new Promise((r) => navidrome.close(r));
  await new Promise((r) => lidarr.close(r));
});

test('arr merges services newest-first and caps at 24', async () => {
  const sonarr = jsonServer({ '/api/v3/history': () => ({ records: [srec(1, ep(10, 1, 1, 'New'))] }) });
  const movies = [];
  for (let i = 0; i < 30; i++) movies.push({ eventType: 'downloadFolderImported', date: ago((10 + i) * 60000), movie: { id: 100 + i, title: 'M' + i, year: 2000, images: [] } });
  const radarr = jsonServer({ '/api/v3/history': () => ({ records: movies }) });
  await listen(sonarr);
  await listen(radarr);
  const ctx = makeCtx({
    SONARR_URL: port(sonarr), SONARR_API_KEY: 'so-key',
    RADARR_URL: port(radarr), RADARR_API_KEY: 'ra-key',
  }, { intervals: { recent: 60 } });
  const adapter = create(ctx);
  adapter.start();
  assert.ok(await waitFor(() => lastPub(ctx, 'recent')));
  const items = lastPub(ctx, 'recent');
  assert.equal(items.length, 24);
  assert.equal(items[0].source, 'sonarr');
  for (let i = 1; i < items.length; i++) assert.ok(items[i - 1].addedAt >= items[i].addedAt, 'newest first');
  assert.equal(items[1].id, 'radarr:100');
  assert.equal(items[23].id, 'radarr:122');
  adapter.stop();
  await new Promise((r) => sonarr.close(r));
  await new Promise((r) => radarr.close(r));
});

test('arr partial failure keeps last good items, reports service error without token', async () => {
  let broken = false;
  let radarrRecords = [{ eventType: 'downloadFolderImported', date: ago(20 * 60000), movie: { id: 5, title: 'First', year: 2001, images: [] } }];
  const sonarr = jsonServer({
    '/api/v3/history': (req, res) => {
      if (broken) { res.writeHead(500).end('boom'); return undefined; }
      return { records: [srec(2, ep(10, 2, 5, 'Pilot'))] };
    },
  });
  const radarr = jsonServer({ '/api/v3/history': () => ({ records: radarrRecords }) });
  await listen(sonarr);
  await listen(radarr);
  const ctx = makeCtx({
    SONARR_URL: port(sonarr), SONARR_API_KEY: 'so-secret',
    RADARR_URL: port(radarr), RADARR_API_KEY: 'ra-key',
  }, { intervals: { recent: 60 } });
  const adapter = create(ctx);
  adapter.start();
  assert.ok(await waitFor(() => lastPub(ctx, 'recent') && lastPub(ctx, 'recent').length === 2));
  broken = true;
  radarrRecords = [{ eventType: 'downloadFolderImported', date: ago(1 * 60000), movie: { id: 6, title: 'Second', year: 2002, images: [] } }];
  const fails = () => ctx.reports.filter((r) => !r.ok);
  assert.ok(await waitFor(() => fails().length > 0), 'expected failure report');
  assert.ok(fails().every((r) => r.msg.startsWith('sonarr: ')), JSON.stringify(fails()));
  assert.ok(fails().every((r) => !String(r.msg).includes('so-secret')), 'token leaked');
  assert.ok(await waitFor(() => lastPub(ctx, 'recent') && lastPub(ctx, 'recent').length === 2 && lastPub(ctx, 'recent')[0].id === 'radarr:6'));
  const items = lastPub(ctx, 'recent');
  assert.equal(items[1].id, 'sonarr:1:2:' + items[1].addedAt, 'sonarr last good items retained');
  assert.equal(items[1].subtitle, 'S02E05 · Pilot');
  adapter.stop();
  await new Promise((r) => sonarr.close(r));
  await new Promise((r) => radarr.close(r));
});

test('arr art failure yields null without failing the poll', async () => {
  const server = jsonServer({ '/api/v3/history': () => ({ records: [srec(1, ep(10, 1, 1, 'Pilot'))] }) });
  await listen(server);
  const ctx = makeCtx({ SONARR_URL: port(server), SONARR_API_KEY: 'k' }, { intervals: { recent: 60 }, artFail: true });
  const adapter = create(ctx);
  adapter.start();
  assert.ok(await waitFor(() => lastPub(ctx, 'recent')));
  assert.equal(lastPub(ctx, 'recent')[0].artUrl, null);
  assert.ok(ctx.reports.every((r) => r.ok), JSON.stringify(ctx.reports));
  adapter.stop();
  await new Promise((r) => server.close(r));
});

test('arr unconfigured without env is a no-op', () => {
  const ctx = makeCtx({ SONARR_URL: 'http://x', SONARR_API_KEY: '' });
  const adapter = create(ctx);
  assert.equal(adapter.configured, false);
  adapter.start();
  adapter.stop();
  assert.equal(ctx.published.length, 0);
  assert.equal(ctx.reports.length, 0);
});
