'use strict';

const TICKS_PER_SECOND = 1e7;
const CHECK_IN_MAX_AGE_MS = 120_000;

/* PositionTicks is the position at the client's last progress report, so it is dated by that report. */
function reportedAt(session, now) {
  const at = Date.parse(session.LastPlaybackCheckIn);
  return Number.isFinite(at) && at <= now && now - at <= CHECK_IN_MAX_AGE_MS ? at : now;
}

function create(ctx) {
  const env = ctx.env || {};
  const url = env.JELLYFIN_URL;
  const apiKey = env.JELLYFIN_API_KEY;
  const configured = Boolean(url && apiKey);
  const iv = Object.assign({ streams: 5000 }, ctx.intervals);
  const base = configured ? url.replace(/\/+$/, '') : '';
  const authHeader = 'MediaBrowser Token="' + apiKey + '"';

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

  async function itemArt(itemId) {
    if (artCache.has(itemId)) return artCache.get(itemId);
    let artUrl = null;
    try {
      artUrl = await ctx.art.fetch(base + '/Items/' + encodeURIComponent(itemId) + '/Images/Primary', {
        Authorization: authHeader,
      });
    } catch { artUrl = null; }
    artCache.set(itemId, artUrl);
    return artUrl;
  }

  function sessionOut(s) {
    const item = s.NowPlayingItem;
    const play = s.PlayState || {};
    const isSeries = item.SeriesName && item.ParentIndexNumber != null && item.IndexNumber != null;
    return {
      id: s.Id,
      title: item.SeriesName || item.Name,
      detail: isSeries ? 'S' + item.ParentIndexNumber + ' E' + item.IndexNumber : 'Film',
      user: s.UserName || '',
      mode: play.PlayMethod === 'DirectStream' ? 'Direct' : 'Transcode',
      paused: Boolean(play.IsPaused),
      duration: item.RunTimeTicks != null ? item.RunTimeTicks / TICKS_PER_SECOND : null,
      position: play.PositionTicks != null ? play.PositionTicks / TICKS_PER_SECOND : null,
      at: reportedAt(s, Date.now()),
      artUrl: null,
    };
  }

  async function poll() {
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 10000);
    let res;
    try {
      res = await fetch(base + '/Sessions', {
        headers: { Authorization: authHeader },
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(to);
    }
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const sessions = await res.json();
    const out = [];
    for (const s of Array.isArray(sessions) ? sessions : []) {
      const item = s.NowPlayingItem;
      if (!item || item.MediaType !== 'Video') continue;
      const entry = sessionOut(s);
      entry.artUrl = await itemArt(item.Id);
      out.push(entry);
    }
    ctx.publish('streams', out);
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
          note(false, 'jellyfin poll failed: ' + (e && e.message ? e.message : 'error'));
        }
        inFlight = false;
      }
      schedule(ms);
    }, backoff);
  }

  return {
    name: 'jellyfin',
    configured,
    start() {
      if (!configured || stopped) return;
      schedule(iv.streams);
    },
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}

export { create };
