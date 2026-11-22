'use strict';
import crypto from 'node:crypto';

const SIX_H = 6 * 3600 * 1000;
const DAY = 24 * 3600 * 1000;
const LIMIT = 24;
const NAVIDROME_ALBUMS = 100;
const COVER_SIZE = 600;

function historyPath(name) {
  if (name === 'lidarr') {
    return '/api/v1/history?page=1&pageSize=200&sortKey=date&sortDirection=descending&includeArtist=true&includeAlbum=true';
  }
  /* eventType=3 keeps every record a download import, so the page reaches further back. */
  if (name === 'radarr') {
    return '/api/v3/history?page=1&pageSize=60&sortKey=date&sortDirection=descending&includeMovie=true&eventType=3';
  }
  return '/api/v3/history?page=1&pageSize=100&sortKey=date&sortDirection=descending&includeSeries=true&includeEpisode=true&eventType=3';
}

function item(id, source, kind, title, subtitle, addedAt, imageCands) {
  return { id, source, kind, title, subtitle, addedAt, imageCands };
}

/* Lidarr names artists with artistName and dates albums with releaseDate. */
const artistName = (artist) => artist.artistName || artist.title || 'Unknown artist';

function releaseYear(entity) {
  if (entity.year) return String(entity.year);
  const year = Number.parseInt(String(entity.releaseDate || '').slice(0, 4), 10);
  return year > 0 ? String(year) : '';
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function create(ctx) {
  const env = ctx.env || {};
  const iv = Object.assign({ recent: 300000 }, ctx.intervals);

  const services = [];
  for (const [name, urlKey, keyKey] of [
    ['sonarr', 'SONARR_URL', 'SONARR_API_KEY'],
    ['radarr', 'RADARR_URL', 'RADARR_API_KEY'],
    ['lidarr', 'LIDARR_URL', 'LIDARR_API_KEY'],
  ]) {
    const url = env[urlKey];
    const key = env[keyKey];
    if (url && key) services.push({ name, base: String(url).replace(/\/+$/, ''), key, path: historyPath(name) });
  }
  /* Lidarr's history is mostly retag and delete events, so recent imports fall off its first page. */
  if (env.NAVIDROME_URL && env.NAVIDROME_USER && env.NAVIDROME_PASSWORD) {
    const lidarr = services.findIndex((svc) => svc.name === 'lidarr');
    if (lidarr >= 0) services.splice(lidarr, 1);
    services.push({
      name: 'navidrome',
      base: String(env.NAVIDROME_URL).replace(/\/+$/, ''),
      key: env.NAVIDROME_PASSWORD,
      user: env.NAVIDROME_USER,
    });
  }
  const configured = services.length > 0;

  const artCache = new Map();
  const lastItems = new Map();
  let timer = null;
  let inFlight = false;
  let failures = 0;
  let stopped = false;
  let lastSig = null;

  function safeMessage(e, key) {
    const raw = e && e.message ? String(e.message) : 'error';
    return key ? raw.split(key).join('***') : raw;
  }

  async function fetchJson(svc, url = svc.base + svc.path, headers = { 'X-Api-Key': svc.key }) {
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 10000);
    let res;
    try {
      res = await fetch(url, { headers, signal: ctrl.signal });
    } finally {
      clearTimeout(to);
    }
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  }

  function subsonicQuery(svc) {
    const salt = crypto.randomBytes(6).toString('hex');
    const token = crypto.createHash('md5').update(svc.key + salt).digest('hex');
    return 'u=' + encodeURIComponent(svc.user) + '&t=' + token + '&s=' + salt + '&v=1.16.1&c=server-live&f=json';
  }

  async function navidromeAlbums(svc) {
    const url = svc.base + '/rest/getAlbumList2.view?' + subsonicQuery(svc) + '&type=newest&size=' + NAVIDROME_ALBUMS;
    const body = await fetchJson(svc, url, {});
    const sub = body && body['subsonic-response'];
    if (!sub || sub.status !== 'ok') throw new Error('subsonic request rejected');
    const albums = (sub.albumList2 && sub.albumList2.album) || [];
    return Array.isArray(albums) ? albums : [albums];
  }

  async function navidromeCover(svc, coverArt) {
    if (!coverArt) return null;
    if (artCache.has(coverArt)) return artCache.get(coverArt);
    let out = null;
    try {
      out = await ctx.art.fetch(svc.base + '/rest/getCoverArt.view?' + subsonicQuery(svc) +
        '&id=' + encodeURIComponent(coverArt) + '&size=' + COVER_SIZE);
    } catch {
      out = null;
    }
    if (out) artCache.set(coverArt, out);
    return out;
  }

  function findImage(cands) {
    for (const [images, type, localPath] of cands) {
      const hit = (Array.isArray(images) ? images : []).find((i) => i && i.coverType === type && i.url);
      if (hit) return hit;
      /* History records often omit local image URLs, so use the app's media cover API. */
      if (localPath) return { url: localPath };
    }
    return null;
  }

  async function artFor(svc, cands) {
    const img = findImage(cands);
    if (!img) return null;
    let resolved;
    try {
      resolved = new URL(img.url, svc.base + '/');
    } catch {
      return null;
    }
    const key = resolved.origin + resolved.pathname;
    if (artCache.has(key)) return artCache.get(key);
    let out = null;
    try {
      out = await ctx.art.fetch(key, { 'X-Api-Key': svc.key });
    } catch {
      out = null;
    }
    artCache.set(key, out);
    return out;
  }

  function groupSonarr(records) {
    const good = records
      .filter((r) => r.eventType === 'downloadFolderImported' && r.series && r.episode && r.date)
      .sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
    const chains = [];
    const byKey = new Map();
    for (const r of good) {
      const key = r.series.id + ':' + r.episode.seasonNumber;
      const at = Date.parse(r.date);
      let chain = byKey.get(key);
      if (!chain || chain.newest - at > SIX_H) {
        chain = { newest: at, records: [] };
        chains.push(chain);
        byKey.set(key, chain);
      }
      chain.records.push(r);
    }
    return chains.map((c) => {
      const first = c.records[0];
      const series = first.series;
      const season = first.episode.seasonNumber;
      const episodes = new Set(c.records.map((r) => r.episode.id));
      const id = 'sonarr:' + series.id + ':' + season + ':' + c.newest;
      const cands = [[series.images, 'poster', 'api/v3/mediacover/' + series.id + '/poster.jpg']];
      if (episodes.size === 1) {
        const ep = first.episode;
        return item(id, 'sonarr', 'episode', series.title,
          ['S' + pad2(ep.seasonNumber) + 'E' + pad2(ep.episodeNumber), ep.title].filter(Boolean).join(' · '), c.newest, cands);
      }
      return item(id, 'sonarr', 'season', series.title,
        'Season ' + season + ' · ' + episodes.size + ' episodes', c.newest, cands);
    });
  }

  function groupRadarr(records) {
    const byMovie = new Map();
    for (const r of records) {
      if (r.eventType !== 'downloadFolderImported' || !r.movie || !r.date) continue;
      const at = Date.parse(r.date);
      const cur = byMovie.get(r.movie.id);
      if (!cur || at > cur.at) byMovie.set(r.movie.id, { movie: r.movie, at });
    }
    return [...byMovie.values()].map(({ movie, at }) => item(
      'radarr:' + movie.id, 'radarr', 'movie', movie.title,
      releaseYear(movie), at,
      [[movie.images, 'poster', 'api/v3/mediacover/' + movie.id + '/poster.jpg']]));
  }

  /* Albums by one artist within a day of each other, newest first. */
  function chainByArtist(albums) {
    const chains = [];
    const byArtist = new Map();
    for (const a of [...albums].sort((x, y) => y.at - x.at)) {
      let chain = byArtist.get(a.artist.id);
      if (!chain || chain.newest - a.at > DAY) {
        chain = { newest: a.at, items: [] };
        chains.push(chain);
        byArtist.set(a.artist.id, chain);
      }
      chain.items.push(a);
    }
    return chains;
  }

  function groupNavidrome(albums) {
    const dated = albums
      .map((album) => ({ album, artist: { id: album.artistId || album.artist }, at: Date.parse(album.created) }))
      .filter((a) => a.album.id && Number.isFinite(a.at));
    const out = [];
    for (const chain of chainByArtist(dated)) {
      if (chain.items.length >= 3) {
        const { album, artist } = chain.items[0];
        const covered = chain.items.find((a) => a.album.coverArt);
        out.push(item('navidrome:artist:' + artist.id + ':' + chain.newest, 'navidrome', 'artist',
          album.artist || 'Unknown artist', chain.items.length + ' albums', chain.newest,
          covered ? covered.album.coverArt : null));
        continue;
      }
      for (const { album, at } of chain.items) {
        out.push(item('navidrome:album:' + album.id, 'navidrome', 'album', album.name,
          [album.artist, releaseYear(album)].filter(Boolean).join(' · '), at, album.coverArt || null));
      }
    }
    return out;
  }

  function groupLidarr(records) {
    const byAlbum = new Map();
    for (const r of records) {
      const ok = r.eventType === 'trackFileImported' || r.eventType === 'downloadImported';
      if (!ok || !r.album || !r.artist || !r.date) continue;
      const at = Date.parse(r.date);
      const cur = byAlbum.get(r.album.id);
      if (!cur || at > cur.at) byAlbum.set(r.album.id, { album: r.album, artist: r.artist, at });
    }
    const out = [];
    for (const chain of chainByArtist([...byAlbum.values()])) {
      if (chain.items.length >= 3) {
        const artist = chain.items[0].artist;
        out.push(item('lidarr:artist:' + artist.id + ':' + chain.newest, 'lidarr', 'artist',
          artistName(artist), chain.items.length + ' albums', chain.newest,
          [[artist.images, 'poster', 'api/v1/mediacover/artist/' + artist.id + '/poster.jpg']]));
        continue;
      }
      for (const { album, artist, at } of chain.items) {
        out.push(item('lidarr:album:' + album.id, 'lidarr', 'album', album.title,
          [artistName(artist), releaseYear(album)].filter(Boolean).join(' · '), at,
          [[album.images, 'cover', 'api/v1/mediacover/album/' + album.id + '/cover.jpg']]));
      }
    }
    return collapseBulk(out.sort((a, b) => b.addedAt - a.addedAt));
  }

  /* A library import dumps many artists at once; one card must not bury every other addition. */
  function collapseBulk(items, windowMs = 3600_000) {
    if (items.length < 4) return items;
    const newest = items[0].addedAt;
    let split = 0;
    while (split < items.length && newest - items[split].addedAt <= windowMs) split += 1;
    if (split < 4) return items;
    const bulk = items.slice(0, split);
    const artists = new Set(bulk.map((i) => String(i.subtitle || '').split(' · ')[0]).filter(Boolean));
    return [item('lidarr:bulk:' + newest, 'lidarr', 'music', bulk.length + ' albums',
      artists.size === 1 ? [...artists][0] : artists.size + ' artists', newest, bulk[0].imageCands),
    ...items.slice(split)];
  }

  async function serviceGroups(svc) {
    if (svc.name === 'navidrome') return groupNavidrome(await navidromeAlbums(svc));
    const data = await fetchJson(svc);
    const records = Array.isArray(data && data.records) ? data.records : [];
    return svc.name === 'sonarr' ? groupSonarr(records)
      : svc.name === 'radarr' ? groupRadarr(records) : groupLidarr(records);
  }

  async function serviceItems(svc) {
    const groups = await serviceGroups(svc);
    const out = [];
    /* Only the newest groups can reach the dashboard, so only they need cover art. */
    for (const g of groups.sort((a, b) => b.addedAt - a.addedAt).slice(0, LIMIT)) {
      const cands = g.imageCands;
      delete g.imageCands;
      g.artUrl = svc.name === 'navidrome' ? await navidromeCover(svc, cands) : await artFor(svc, cands);
      out.push(g);
    }
    return out;
  }

  async function poll() {
    const failed = [];
    await Promise.all(services.map(async (svc) => {
      try {
        lastItems.set(svc.name, await serviceItems(svc));
      } catch (e) {
        failed.push(svc.name + ': ' + safeMessage(e, svc.key));
      }
    }));
    const merged = [];
    for (const svc of services) merged.push(...(lastItems.get(svc.name) || []));
    merged.sort((a, b) => b.addedAt - a.addedAt);
    const list = merged.slice(0, LIMIT);
    const sig = JSON.stringify(list);
    if (sig !== lastSig) {
      lastSig = sig;
      ctx.publish('recent', list);
    }
    if (failed.length) {
      failures = Math.min(failures + 1, 5);
      for (const m of failed) ctx.report(false, m);
      return;
    }
    failures = 0;
    ctx.report(true);
  }

  function schedule(ms, firstDelay) {
    if (stopped) return;
    const backoff = firstDelay ?? (failures ? Math.min(ms * Math.pow(2, failures), 60000) : ms);
    timer = setTimeout(async () => {
      if (stopped) return;
      if (!inFlight) {
        inFlight = true;
        try {
          await poll();
        } catch {
          failures = Math.min(failures + 1, 5);
        }
        inFlight = false;
      }
      schedule(ms);
    }, backoff);
  }

  return {
    name: 'arr',
    configured,
    start() {
      if (!configured || stopped) return;
      schedule(iv.recent, 0);
    },
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}

export { create };
