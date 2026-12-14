const PLAYING_FRESH_MS = 30_000;
const DESKTOP_TTL_MS = 300_000;
/* A reported position this far from the one the dashboard extrapolates means a seek. */
const SEEK_TOLERANCE_S = 2;

function num(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function str(v) {
  return typeof v === 'string' ? v : null;
}

/* Lyrics belong to a song, not to the source that reports it: the companion can name
   the same track that Sonora is playing through Navidrome. */
const fold = (v) => String(v ?? '').trim().toLowerCase();

function sameSong(a, b) {
  return Boolean(a && b) && fold(a.title) === fold(b.title) && fold(a.artist) === fold(b.artist);
}

export function createPlayer({ publish, now = () => Date.now() } = {}) {
  let desktop = null;
  let navidrome = null;
  let current = null;
  let publishedOnce = false;
  let timer = null;

  function liveDesktop() {
    if (!desktop) return null;
    if (now() - desktop.at > DESKTOP_TTL_MS) {
      desktop = null;
      return null;
    }
    return desktop;
  }

  function shape(source, r, at, playing) {
    return {
      source,
      id: str(r.id),
      title: str(r.title),
      artist: str(r.artist),
      album: str(r.album),
      duration: num(r.duration),
      position: num(r.position),
      at,
      playing,
      artUrl: str(r.artUrl),
      lyrics: r.lyrics ?? null,
      lyricsLoading: Boolean(r.lyricsLoading),
    };
  }

  /* The lyrics object is cached per song by the adapter, so identity tells a new song's
     lyrics from the same ones seen on every poll. */
  function withLyrics(value, song) {
    return sameSong(value, song)
      ? { ...value, id: song.id ?? null, lyrics: song.lyrics ?? null, lyricsLoading: Boolean(song.lyricsLoading) }
      : value;
  }

  function compute() {
    const d = liveDesktop();
    if (d) {
      const fresh = now() - d.at <= PLAYING_FRESH_MS;
      if (fresh && d.report.playing) return withLyrics(shape('desktop', d.report, d.at, true), navidrome);
    }
    if (navidrome && navidrome.playing) {
      return shape('navidrome', navidrome, num(navidrome.at) ?? now(), true);
    }
    if (d && !d.report.stopped) return withLyrics(shape('desktop', d.report, d.at, false), navidrome);
    if (navidrome) return shape('navidrome', navidrome, num(navidrome.at) ?? now(), false);
    return null;
  }

  /* The dashboard advances a playing position by itself, so only a jump needs a new publish. */
  function seeked(a, b) {
    if (a.position === null || b.position === null) return a.position !== b.position;
    const expected = a.position + (a.playing ? (b.at - a.at) / 1000 : 0);
    return Math.abs(b.position - expected) > SEEK_TOLERANCE_S;
  }

  function meaningful(a, b) {
    if ((a === null) !== (b === null)) return true;
    if (a === null || b === null) return false;
    return (
      a.source !== b.source ||
      a.id !== b.id ||
      a.title !== b.title ||
      a.artist !== b.artist ||
      a.album !== b.album ||
      a.duration !== b.duration ||
      a.playing !== b.playing ||
      a.artUrl !== b.artUrl ||
      a.lyrics !== b.lyrics ||
      a.lyricsLoading !== b.lyricsLoading ||
      seeked(a, b)
    );
  }

  function tick(push) {
    const value = compute();
    if (push && (!publishedOnce || meaningful(value, current))) {
      publishedOnce = true;
      current = value;
      publish('player', value);
    }
    return value;
  }

  return {
    setDesktop(report) {
      if (!report || report.stopped) desktop = null;
      else desktop = { report, at: now() };
      tick(true);
    },
    setNavidrome(value) {
      navidrome = value || null;
      tick(true);
    },
    get() {
      return tick(false);
    },
    start() {
      if (timer) return;
      timer = setInterval(() => tick(true), 1000);
      if (timer.unref) timer.unref();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
