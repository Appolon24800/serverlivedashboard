'use strict';
import crypto from 'node:crypto';

function create(ctx) {
  const env = ctx.env || {};
  const url = env.NAVIDROME_URL;
  const user = env.NAVIDROME_USER;
  const password = env.NAVIDROME_PASSWORD;
  const configured = Boolean(url && user && password);
  const iv = Object.assign({ poll: 3000 }, ctx.intervals);
  const base = configured ? url.replace(/\/+$/, '') : '';

  const firstSeen = new Map();
  const artCache = new Map();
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
      ctx.player.setNavidrome(null);
      return;
    }
    const live = new Set(entries.map((e) => e.id));
    for (const id of firstSeen.keys()) if (!live.has(id)) firstSeen.delete(id);
    const entry = entries.find((item) => item.state === 'playing') || entries[0];
    const position = reportedPosition(entry) ?? estimatedPosition(entry, now);
    const artUrl = await coverArt(entry, salt);
    ctx.player.setNavidrome({
      source: 'navidrome',
      title: entry.title || '',
      artist: entry.artist || '',
      album: entry.album || '',
      duration: entry.duration != null ? entry.duration : null,
      position,
      at: now,
      playing: entry.state ? entry.state === 'playing' : true,
      artUrl,
    });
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
