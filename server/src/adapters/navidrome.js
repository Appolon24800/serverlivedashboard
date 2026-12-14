'use strict';
import crypto from 'node:crypto';

/* Lyrics are optional, so a song that gave none is not asked again for a while:
   a provider that failed once is not hammered, and a later play can still find them. */
const LYRICS_RETRY_MS = 600_000;
const LYRICS_ITEMS = 64;
const LYRICS_MAX_LINES = 400;
const LYRICS_TIMEOUT_MS = 10000;

const text = (value) => (typeof value === 'string' ? value : value == null ? '' : String(value));

function create(ctx) {
  const env = ctx.env || {};
  const url = env.NAVIDROME_URL;
  const user = env.NAVIDROME_USER;
  const password = env.NAVIDROME_PASSWORD;
  const configured = Boolean(url && user && password);
  const iv = Object.assign({ poll: 3000, lyricsRetry: LYRICS_RETRY_MS }, ctx.intervals);
  const base = configured ? url.replace(/\/+$/, '') : '';

  const firstSeen = new Map();
  const artCache = new Map();
  const lyricsCache = new Map();
  const lyricsLoading = new Set();
  let lastReport = null;
  let timer = null;
  let inFlight = false;
  let failures = 0;
  let lastOk = null;
  let stopped = false;

  function note(ok, message) {
    if (ok) { if (lastOk !== true) { ctx.report(true); lastOk = true; } }
    else { lastOk = false; ctx.report(false, message); }
  }

  function authQuery(salt) {
    const token = crypto.createHash('md5').update(password + salt).digest('hex');
    return 'u=' + encodeURIComponent(user) + '&t=' + token + '&s=' + salt +
      '&v=1.16.1&c=server-live&f=json';
  }

  async function coverArt(entry, salt) {
    if (!entry.coverArt) return null;
    if (artCache.has(entry.coverArt)) return artCache.get(entry.coverArt);
    let artUrl = null;
    try {
      artUrl = await ctx.art.fetch(
        base + '/rest/getCoverArt.view?' + authQuery(salt) + '&id=' + encodeURIComponent(entry.coverArt)
      );
    } catch { artUrl = null; }
    artCache.set(entry.coverArt, artUrl);
    return artUrl;
  }

  /* positionMs comes from playbackReport and already includes the time since the client's last report. */
  function reportedPosition(entry) {
    if (typeof entry.positionMs !== 'number' || !Number.isFinite(entry.positionMs)) return null;
    const position = Math.max(0, entry.positionMs / 1000);
    return entry.duration != null ? Math.min(entry.duration, position) : position;
  }

  /* Older clients only give minutesAgo, so the position is estimated from when the song was first seen. */
  function estimatedPosition(entry, now) {
    if (!firstSeen.has(entry.id)) {
      firstSeen.set(entry.id, now - (entry.minutesAgo || 0) * 60000);
    }
    const elapsed = Math.max(0, Math.round((now - firstSeen.get(entry.id)) / 1000));
    return entry.duration != null ? Math.min(entry.duration, elapsed) : elapsed;
  }

  /* Navidrome returns one group per language. The first synced group is the one to
     sing along to. A line can carry word parts (songLyrics 2), which are kept as they come. */
  function parseLyrics(sub) {
    let groups = sub && sub.lyricsList && sub.lyricsList.structuredLyrics;
    if (!groups) return null;
    if (!Array.isArray(groups)) groups = [groups];
    let plain = null;
    for (const group of groups) {
      if (!group?.line) continue;
      const parsed = parseGroup(group);
      if (parsed?.synced) return parsed;
      plain ??= parsed;
    }
    return plain;
  }

  function parseGroup(group) {
    const raw = Array.isArray(group.line) ? group.line : [group.line];
    const timed = group.synced === true;
    const lines = raw.slice(0, LYRICS_MAX_LINES).filter(Boolean).map((item) => {
      const line = {};
      if (typeof item.start === 'number' && Number.isFinite(item.start)) line.start = Math.max(0, Math.round(item.start));
      if (Array.isArray(item.part) && item.part.length) {
        line.part = item.part
          .filter((part) => part && Number.isFinite(part.start))
          .map((part) => ({ start: Math.max(0, Math.round(part.start)), value: text(part.value) }));
      }
      line.value = text(item.value).trim() ? text(item.value) : (line.part || []).map((part) => part.value).join('');
      return line;
    });
    const nonEmpty = lines.filter((line) => line.value.trim() !== '');
    /* A synced line without a time cannot be placed, so it is left out. */
    const placed = timed ? nonEmpty.filter((line) => typeof line.start === 'number') : [];
    if (!nonEmpty.length) return null;
    const synced = timed && placed.length > 0;
    return {
      synced,
      lang: typeof group.lang === 'string' ? group.lang : null,
      lines: synced ? placed : lines,
    };
  }

  /* Lyrics never reject: a miss here leaves the player as it is and is not a failure of the adapter. */
  async function fetchLyrics(id, salt) {
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), LYRICS_TIMEOUT_MS);
    try {
      const res = await fetch(base + '/rest/getLyricsBySongId.view?' + authQuery(salt) + '&id=' + encodeURIComponent(id), { signal: ctrl.signal });
      if (!res.ok) return null;
      const body = await res.json();
      const sub = body && body['subsonic-response'];
      if (!sub || sub.status === 'failed') return null;
      return parseLyrics(sub);
    } catch {
      return null;
    } finally {
      clearTimeout(to);
    }
  }

  /* Lyrics load apart from the poll, so a slow lyrics provider never delays playback.
     The player is told again when they arrive for the song still playing. */
  function ensureLyrics(entry, salt) {
    const id = entry.id;
    if (!id) return null;
    const cached = lyricsCache.get(id);
    if (cached && (cached.lyrics || Date.now() - cached.at < iv.lyricsRetry)) return cached.lyrics;
    if (lyricsLoading.has(id)) return cached ? cached.lyrics : null;
    lyricsLoading.add(id);
    fetchLyrics(id, salt).then((lyrics) => {
      lyricsLoading.delete(id);
      lyricsCache.set(id, { at: Date.now(), lyrics });
      while (lyricsCache.size > LYRICS_ITEMS) lyricsCache.delete(lyricsCache.keys().next().value);
      /* A new report, not the poll's: the player compares a report with the one it has,
         and would find the poll's unchanged. */
      if (lastReport && lastReport.id === id) {
        lastReport = { ...lastReport, lyrics, lyricsLoading: false };
        ctx.player.setNavidrome(lastReport);
      }
    }).finally(() => lyricsLoading.delete(id));
    return cached ? cached.lyrics : null;
  }

  async function poll() {
    const salt = crypto.randomBytes(6).toString('hex');
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 10000);
    let res;
    try {
      res = await fetch(base + '/rest/getNowPlaying.view?' + authQuery(salt), { signal: ctrl.signal });
    } finally {
      clearTimeout(to);
    }
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const body = await res.json();
    const sub = body && body['subsonic-response'];
    if (!sub || sub.status === 'failed') throw new Error('subsonic request rejected');
    let entries = (sub.nowPlaying && sub.nowPlaying.entry) || [];
    if (!Array.isArray(entries)) entries = entries ? [entries] : [];
    /* Navidrome reports every listener; the dashboard only shows this account.
       Clients with the OpenSubsonic playbackReport extension also send a state; stopped ones are skipped. */
    entries = entries.filter((item) => (!item.username || item.username.toLowerCase() === user.toLowerCase()) && item.state !== 'stopped');
    const now = Date.now();
    if (!entries.length) {
      firstSeen.clear();
      lastReport = null;
      ctx.player.setNavidrome(null);
      return;
    }
    const live = new Set(entries.map((e) => e.id));
    for (const id of firstSeen.keys()) if (!live.has(id)) firstSeen.delete(id);
    const entry = entries.find((item) => item.state === 'playing') || entries[0];
    const position = reportedPosition(entry) ?? estimatedPosition(entry, now);
    const artUrl = await coverArt(entry, salt);
    lastReport = {
      source: 'navidrome',
      id: typeof entry.id === 'string' ? entry.id : null,
      title: entry.title || '',
      artist: entry.artist || '',
      album: entry.album || '',
      duration: entry.duration != null ? entry.duration : null,
      position,
      at: now,
      playing: entry.state ? entry.state === 'playing' : true,
      artUrl,
      lyrics: null,
      lyricsLoading: false,
    };
    lastReport.lyrics = ensureLyrics(entry, salt);
    lastReport.lyricsLoading = Boolean(lastReport.id && lyricsLoading.has(lastReport.id));
    ctx.player.setNavidrome(lastReport);
  }

  function schedule(ms) {
    if (stopped) return;
    const backoff = failures ? Math.min(ms * Math.pow(2, failures), 60000) : ms;
    timer = setTimeout(async () => {
      if (stopped) return;
      if (!inFlight) {
        inFlight = true;
        try {
          await poll();
          failures = 0;
          note(true);
        } catch (e) {
          failures = Math.min(failures + 1, 5);
          note(false, 'navidrome poll failed: ' + (e && e.message ? e.message : 'error'));
        }
        inFlight = false;
      }
      schedule(ms);
    }, backoff);
  }

  return {
    name: 'navidrome',
    configured,
    start() {
      if (!configured || stopped) return;
      schedule(iv.poll);
    },
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}

export { create };
