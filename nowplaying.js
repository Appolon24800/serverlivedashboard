/* Now playing: the page that holds the dashboard while music plays.

   Sonora-style springs move each verse. Each visual line has one clipped
   copy for karaoke. The background stays still between track changes. */

const clamp = (value, least, most) => Math.min(Math.max(value, least), most);

// ---------- the app's constants ----------

const BASE_TEXT = 14;
const LEADING = 1.25;

// ui::Motion, at the default pace.
const CONTROL = 0.11;
const BASE = 0.2;

// The lyrics sheet.
const PIN = 0.25;
const FULLSCREEN_VERSE_GROWTH = 3;
const ACTIVE_VERSE_GROWTH = 2;
const PLAIN_LYRICS_GROWTH = 1.15;
const PLAIN_REST_PAD = 72;
const PLAIN_TAIL = 10;
const PLAIN_STEP = 2;
const VERSE_GAP = 0.6;
const VERSE_PADDING = 0.15;
const VERSE_SIDE_PADDING = 0.45;
const VERSE_FADE = 1.25;
const PAST = 0.4;
const AHEAD = 0.7;
const QUIET = 0.72;
const REVEAL = 1.2;
/* The lyrics scale from the panel they have: this many rows fill its height, and this
   many verse sizes across its width leave room for about thirty characters a line. */
const LYRICS_ROWS = 10;
const LYRICS_ACROSS = 17;
const LYRICS_FRAME_MOST = 2;
const TITLE = 1.69;
const BODY = 1;
const REM = 16;
/* The cover's column. The cover fills the height the column has left, keeps at most this
   share of the page, and never exceeds this many rem. Its title, artist and progress line
   follow the cover's scale, of which COVER_BASE make the design cover. */
const COVER_MARGIN = 1.5;
const COVER_SHARE = 0.38;
const COVER_MOST = 32.5;
const COVER_BASE = 23;
/* What the column holds beside the cover, in covers' scales, as nowplaying.css lays it
   out: a gap, the title, the artist, a gap, the track and the times. */
const COLUMN_BESIDE_COVER = 1.25 + 1.5 * 1.2 + 0.25 + 0.875 * 1.2 + 1.25 + 0.25 + 0.25 + 0.6875 * 1.2;
/* The page's padding under the column, in rem, as nowplaying.css sets it. */
const COLUMN_BELOW = 1.5;

// Karaoke.
const PACE_HEADROOM = 2;
const PACE_LEAST = 10;
const PACE_LAG = 0.4;
const INSTRUMENTAL_BREAK = 5;
const SETTLE = 4;

// Row lag while the sheet scrolls itself.
const LAG = 24;
const LAG_SHARE = 0.28;
const LAG_TRAIL = 0.9;
const LAG_STAGGER = 0.35;
const LAG_LEAST = 0.05;
const LAG_STALL = 0.064;

// A line of LRC says when it starts and nothing about how long it takes, so its
// fill is spread over an estimate from its length and a share of the room it has.
const SING_LEAD = 0.35;
const SING_CHAR = 0.068;
const SING_SHARE = 0.25;
// A whole line in brackets this close behind a verse is its backing vocal.
const LANE_WINDOW = 12;

// ---------- motion ----------

// A cubic bezier timing curve, solved the way ui::motion does.
const cubicBezier = (progress, x1, y1, x2, y2) => {
  if (progress === 0 || progress === 1) return progress;
  const axis = (t, a, b) => {
    const remaining = 1 - t;
    return 3 * remaining * remaining * t * a + 3 * remaining * t * t * b + t * t * t;
  };
  const slope = (t) => {
    const remaining = 1 - t;
    return 3 * remaining * remaining * x1 + 6 * remaining * t * (x2 - x1) + 3 * t * t * (1 - x2);
  };
  let parameter = progress;
  for (let index = 0; index < 6; index++) {
    const gradient = slope(parameter);
    if (Math.abs(gradient) <= Number.EPSILON) break;
    parameter = clamp(parameter - (axis(parameter, x1, x2) - progress) / gradient, 0, 1);
  }
  return axis(parameter, y1, y2);
};
const easeOutExpo = (t) => cubicBezier(clamp(t, 0, 1), 0.16, 1, 0.3, 1);
const easeInOut = (t) =>
  (t < 0.5 ? 2 * t * t : 1 - ((-2 * t + 2) * (-2 * t + 2)) / 2);

// ---------- springs, from gpui ----------

const TOLERANCE = 1e-4;

class Spring {
  constructor(stiffness, damping, mass = 1) {
    this.stiffness = stiffness;
    this.damping = damping;
    this.mass = mass;
  }

  canonical() {
    return [
      Math.sqrt(this.stiffness / this.mass),
      this.damping / (2 * Math.sqrt(this.stiffness * this.mass)),
    ];
  }

  propagator(delta) {
    const [frequency, ratio] = this.canonical();
    if (ratio < 1 - TOLERANCE) {
      const decay = ratio * frequency;
      const damped = frequency * Math.sqrt(1 - ratio * ratio);
      const exponential = Math.exp(-decay * delta);
      const sine = Math.sin(damped * delta);
      const cosine = Math.cos(damped * delta);
      const sineOver = sine / damped;
      return [
        [exponential * (cosine + decay * sineOver), exponential * sineOver],
        [-exponential * frequency * frequency * sineOver, exponential * (cosine - decay * sineOver)],
      ];
    }
    if (ratio > 1 + TOLERANCE) {
      const root = Math.sqrt(ratio * ratio - 1);
      const sum = ratio + root;
      const slow = -frequency / sum;
      const fast = -frequency * sum;
      const denominator = slow - fast;
      const slowExp = Math.exp(slow * delta);
      const fastExp = Math.exp(fast * delta);
      return [
        [(-fast * slowExp + slow * fastExp) / denominator, (slowExp - fastExp) / denominator],
        [slow * fast * (fastExp - slowExp) / denominator, (slow * slowExp - fast * fastExp) / denominator],
      ];
    }
    const exponential = Math.exp(-frequency * delta);
    return [
      [exponential * (1 + frequency * delta), exponential * delta],
      [-exponential * frequency * frequency * delta, exponential * (1 - frequency * delta)],
    ];
  }

  step(state, target, delta) {
    const [[a, b], [c, d]] = this.propagator(delta);
    const displacement = state.position - target;
    return {
      position: target + a * displacement + b * state.velocity,
      velocity: c * displacement + d * state.velocity,
    };
  }

  settled(state, target, epsilon) {
    const [frequency] = this.canonical();
    return (
      Math.abs(state.position - target) <= epsilon &&
      Math.abs(state.velocity) <= epsilon * frequency
    );
  }
}

const LYRICS_SCROLL = new Spring(170, 23, 1);
const LYRICS_ROW = new Spring(210, 22, 1);
const lagSpring = (along) => {
  const frequency = 1 - LAG_STAGGER * clamp(along, 0, 1);
  return new Spring(
    LYRICS_ROW.stiffness * frequency * frequency,
    LYRICS_ROW.damping * frequency,
    LYRICS_ROW.mass,
  );
};

// ---------- from structured lyrics to the sheet ----------

const bare = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
const backstage = (text) => /^[([（].*[)\]）]$/.test(text);
const seconds = (ms) => (typeof ms === 'number' && Number.isFinite(ms) ? ms / 1000 : null);

/* A line that says the track has no words. A lyrics provider answers an instrumental
   track with a sheet of nothing else, as the Navidrome lyrics plugin does. */
const wordless = (text) => {
  const words = bare(text).toLowerCase();
  return /^(?:instrumental(?: version)?|no lyrics(?: available)?|lyrics (?:unavailable|not found))?$/.test(
    words.replace(/^[\s\p{P}\p{S}\u200b]+|[\s\p{P}\p{S}\u200b]+$/gu, ''),
  );
};

/* Wide CJK characters wrap and sweep individually, keeping closing punctuation
   and small tsu attached to the preceding glyph, matching Sonora's verse.rs. */
const isWide = (char) => {
  const code = char.codePointAt(0);
  return (
    (code >= 0x2E80 && code <= 0x303E) ||
    (code >= 0x3041 && code <= 0x33FF) ||
    (code >= 0x3400 && code <= 0x4DBF) ||
    (code >= 0x4E00 && code <= 0x9FFF) ||
    (code >= 0xA000 && code <= 0xA4CF) ||
    (code >= 0xAC00 && code <= 0xD7AF) ||
    (code >= 0xF900 && code <= 0xFAFF) ||
    (code >= 0xFF00 && code <= 0xFF60)
  );
};
const CJK_ATTACH_RIGHT = new Set([...'、。，．！？：；」』）】〉》〕・ー…々ゝゞっッ']);
const CJK_ATTACH_LEFT = new Set([...'「『（【〈《〔']);
const canSplitCjk = (left, right) =>
  isWide(left) && isWide(right) && !CJK_ATTACH_RIGHT.has(right) && !CJK_ATTACH_LEFT.has(left);

const graphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter() : null;
function splitFragments(text) {
  const chars = graphemes ? Array.from(graphemes.segment(text), item => item.segment) : [...text];
  const fragments = [];
  let start = 0;
  let spacing = false;
  let previous = null;
  for (let index = 0; index < chars.length; index++) {
    const ch = chars[index];
    if (/\s/.test(ch)) {
      spacing = true;
    } else if (spacing || (previous !== null && canSplitCjk(previous, ch))) {
      fragments.push(chars.slice(start, index).join(''));
      start = index;
      spacing = false;
    }
    previous = ch;
  }
  if (start < chars.length) fragments.push(chars.slice(start).join(''));
  return fragments;
}

/* One CJK character carries roughly a syllable (~2.6 Latin letters) for pacing. */
const weightedLength = (text) => {
  let total = 0;
  for (const ch of text.trim()) total += isWide(ch) ? 2.6 : 1;
  return Math.max(total, 1);
};

/* Without word timings, each fragment takes a share of the line from its length
   and its vowels, and the last fragment of a song holds its note. */
function wordsOf(text, start, end, hold) {
  const parts = splitFragments(text);
  const weights = parts.map((part) => {
    const vowels = (part.match(/[aeiouy]+/gi) || []).length;
    return weightedLength(part) + vowels * 0.5;
  });
  if (hold && weights.length) weights[weights.length - 1] *= 2.2;
  const total = weights.reduce((sum, value) => sum + value, 0) || 1;
  let at = start;
  return parts.map((part, index) => {
    const length = ((end - start) * weights[index]) / total;
    const word = { text: part, start: at, end: at + length };
    at += length;
    return word;
  });
}

function wordsFor(line, hold) {
  const parts = line.parts;
  if (parts && parts.length) {
    const rawWords = parts.map((part, index) => ({
      text: part.value,
      start: part.start / 1000,
      end: index + 1 < parts.length ? parts[index + 1].start / 1000 : line.end,
    }));
    /* Word timings only help when they spell the line, spaces included. */
    if (bare(rawWords.map((word) => word.text).join('')) === line.text) {
      const expanded = [];
      rawWords.forEach((word) => {
        const fragments = splitFragments(word.text);
        if (fragments.length <= 1) {
          expanded.push(word);
          return;
        }
        const weights = fragments.map((frag) => weightedLength(frag));
        const total = weights.reduce((sum, value) => sum + value, 0) || 1;
        let at = word.start;
        fragments.forEach((frag, index) => {
          const length = (Math.max(word.end - word.start, 0) * weights[index]) / total;
          expanded.push({ text: frag, start: at, end: at + length });
          at += length;
        });
      });
      return expanded;
    }
  }
  return wordsOf(line.text, line.start, line.end, hold);
}

/* Builds what the sheet sings from Navidrome's structured lyrics: the verses with
   their word timings, the breaks between them, and where the song ends. Lyrics
   without times become a plain list. */
function songOf(lyrics, duration) {
  const source = Array.isArray(lyrics?.lines) ? lyrics.lines.filter(Boolean) : [];
  const raw = source.map((line) => ({
    rawValue: String(line.value ?? ''),
    text: bare(line.value),
    start: seconds(line.start),
    parts: Array.isArray(line.part) && line.part.length ? line.part : null,
  }));

  if (raw.every(line => line.rawValue.split(/\r?\n/).every(wordless))) {
    return { timed: false, lines: [], breaks: [], end: duration || 0 };
  }
  const timed = lyrics.synced === true && raw.every((line) => line.start !== null);
  if (!timed) {
    /* Plain lyrics can arrive either one line per entry or with embedded newlines;
       split on line breaks and collapse repeated blank lines into one stanza gap. */
    const split = [];
    raw.forEach((line) => {
      line.rawValue.split(/\r?\n/).forEach((part) => {
        const clean = bare(part);
        if (clean) split.push(clean);
        else if (split.length && split[split.length - 1] !== '') split.push('');
      });
    });
    while (split.length && split[split.length - 1] === '') split.pop();
    return {
      timed: false,
      end: duration || 0,
      breaks: [],
      lines: split.map((text, index) => ({ index, text, words: [], lanes: [] })),
    };
  }
  const end = duration || raw[raw.length - 1].start + 10;
  const nextStart = (index) => (index + 1 < raw.length ? raw[index + 1].start : end);
  const lines = [];
  raw.forEach((line, index) => {
    if (!line.text) return;
    const previous = lines[lines.length - 1];
    if (previous && backstage(line.text) && !backstage(previous.text)
      && line.start >= previous.start && line.start - previous.start <= LANE_WINDOW) {
      previous.lanes.push({ text: line.text, start: line.start, end: nextStart(index) });
      return;
    }
    const room = nextStart(index) - line.start;
    const sung = Math.min(room, SING_LEAD + weightedLength(line.text) * SING_CHAR + room * SING_SHARE);
    lines.push({ ...line, index: lines.length, end: line.start + sung, words: [], lanes: [] });
  });
  const breaks = [];
  lines.forEach((line, index) => {
    // Let the browser shape bidirectional text and wrap long unspaced runs.
    // These verses light as a whole because a left-to-right clip would misalign.
    const natural = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/u.test(line.text)
      || (/\S{16}/u.test(line.text) && splitFragments(line.text).some(part => [...part.trim()].length > 15));
    line.words = natural ? [] : wordsFor(line, index === lines.length - 1);
    const before = index === 0 ? 0 : lines[index - 1].end;
    if (line.start - before >= INSTRUMENTAL_BREAK) breaks.push({ before: index, start: before, end: line.start });
  });
  return { timed, lines, breaks, end };
}

// ---------- the page ----------

const css = ([r, g, b, a]) => `rgba(${r}, ${g}, ${b}, ${Math.round(a * 10000) / 10000})`;
const mix = (from, to, delta) =>
  from.map((channel, index) => channel + (to[index] - channel) * delta);
const MUSIC_NOTE =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="18" r="4"/><path d="M12 18V2l7 4"/></svg>';

const clock = (seconds) => {
  const whole = Math.max(Math.floor(seconds), 0);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
};

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

/* Writes only on change: most frames leave most styles untouched. */
function style(node, property, value) {
  const text = String(value);
  const known = node.$style ?? (node.$style = {});
  if (known[property] !== text) {
    known[property] = text;
    node.style[property] = value;
  }
}

/* `sourceNow` is the clock that dates the player's position: the source's, not this device's. */
function createNowPlaying(page, { coverNode, player: read, now: sourceNow = Date.now }) {
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const sheet = page.querySelector('.np-sheet');
  const lyrics = page.querySelector('.np-lyrics');
  const follow = page.querySelector('.np-follow');
  const art = page.querySelector('.np-art');
  const title = page.querySelector('.np-title');
  const artist = page.querySelector('.np-artist');
  const fill = page.querySelector('.np-fill');
  const elapsed = page.querySelector('.np-elapsed');
  const total = page.querySelector('.np-total');
  const panel = page.querySelector('.np-panel');
  const backdrop = page.querySelector('.np-ambient');
  const loading = page.querySelector('.np-loading');

  const state = {
    position: 0,
    pinned: true,
    active: undefined,
    breaking: null,
    departing: null,
    arrivedAt: -1,
    departedAt: -1,
    now: 0,
    verse: 27,
    lineHeight: 36.25,
    soft: 32.4,
    pin: 0,
    pace: Infinity,
    follow: { position: 0, velocity: 0 },
    seen: 0,
    target: 0,
    plainShift: 0,
    plainGliding: false,
    plainMoved: false,
    viewHeight: 0,
    maxScroll: 0,
    drifting: false,
    flying: false,
    flew: true,
    lastFrame: 0,
    idle: 0,
  };
  let song = { timed: false, lines: [], breaks: [], end: 0 };
  let plainEl = null;
  let trackKey = '';
  let lyricsSeen;
  let artKey = '';

  // ---------- the sheet ----------

  const verseRow = (line) => {
    const row = el('div', 'np-row np-verse');
    row.dataset.line = line.index;
    const content = el('div', 'np-content');
    const primary = el('div', 'np-primary');
    const base = el('span', 'np-base');
    const sung = el('span', 'np-sung');
    sung.setAttribute('aria-hidden', 'true');
    if (!line.words.length) {
      base.dir = 'auto';
      base.textContent = line.text;
    }
    primary.append(base, sung);

    line.words.forEach((word, index) => {
      const plain = el('span', 'np-word');
      plain.textContent = word.text;
      plain.dataset.word = index;
      base.append(plain);
    });

    content.append(primary);

    if (line.lanes.length) {
      const group = el('div', 'np-lanes');
      const inner = el('div', 'np-lanes-inner');
      line.lanes.forEach((lane) => {
        const node = el('div', 'np-lane');
        node.dir = 'auto';
        node.textContent = lane.text;
        inner.append(node);
        lane.el = node;
      });
      group.append(inner);
      content.append(group);
      line.lanesEl = group;
      line.lanesInner = inner;
    }

    row.append(content);
    Object.assign(line, { row, content, primary, base, sung, rows: [], shown: false });
    return row;
  };

  /* A long instrumental stretch between two verses, drawn as three notes
     that fill one after another as the break is played. The notes are the row
     itself, on one layer like a verse, so the lag moves them and nothing else. */
  const breakRow = (brk) => {
    const row = el('div', 'np-row np-break');
    row.innerHTML = MUSIC_NOTE + MUSIC_NOTE + MUSIC_NOTE;
    brk.row = row;
    brk.icons = [...row.querySelectorAll('svg')];
    return row;
  };

  const buildSheet = () => {
    const fragment = document.createDocumentFragment();
    const plain = !song.timed && song.lines.length > 0;
    sheet.classList.toggle('np-plain-sheet', plain);
    plainEl = null;
    if (plain) {
      const body = el('div', 'np-plain');
      song.lines.forEach((line) => {
        if (line.text === '') {
          const gap = el('div', 'np-plain-gap');
          gap.setAttribute('aria-hidden', 'true');
          body.append(gap);
        } else {
          const verse = el('div', 'np-plain-line', line.text);
          verse.dir = 'auto';
          body.append(verse);
        }
      });
      plainEl = body;
      fragment.append(body);
    } else {
      song.lines.forEach((line) => {
        const brk = song.breaks.find((item) => item.before === line.index);
        if (brk) fragment.append(breakRow(brk));
        fragment.append(verseRow(line));
      });
    }
    lyrics.replaceChildren(fragment);
    Object.assign(state, {
      active: undefined,
      breaking: null,
      departing: null,
      arrivedAt: -1,
      departedAt: -1,
      follow: { position: 0, velocity: 0 },
      seen: 0,
      target: 0,
      plainShift: 0,
      plainGliding: false,
      plainMoved: false,
      drifting: false,
      pinned: true,
    });
    follow.classList.remove('np-shown');
    sheet.scrollTop = 0;
  };

  // ---------- sizes ----------

  /* One verse with the gap after it, at the design size. */
  const VERSE_BASE = Math.round(BASE_TEXT * TITLE) + FULLSCREEN_VERSE_GROWTH;

  const frameScale = (rem) => {
    const row = (VERSE_BASE + ACTIVE_VERSE_GROWTH) * LEADING + VERSE_BASE * VERSE_GAP;
    return clamp(
      Math.min(panel.clientHeight / (LYRICS_ROWS * row), panel.clientWidth / (LYRICS_ACROSS * VERSE_BASE)),
      1,
      (LYRICS_FRAME_MOST * rem) / REM,
    );
  };

  /* The sheet's top and bottom edges fade out through a mask. */
  const maskGradient = (fadeBy) => {
    const steps = 12;
    const smooth = [];
    for (let index = 0; index <= steps; index++) {
      const t = index / steps;
      smooth.push((t * t * (3 - 2 * t)).toFixed(4));
    }
    const stops = smooth.map((value, index) => `rgba(0, 0, 0, ${value}) ${((index / steps) * fadeBy).toFixed(2)}px`);
    const bottom = smooth.slice().reverse().map((value, index) =>
      `rgba(0, 0, 0, ${value}) calc(100% - ${((index / steps) * fadeBy).toFixed(2)}px)`);
    return `linear-gradient(to bottom, ${[...stops, `#000 calc(100% - ${fadeBy.toFixed(2)}px)`, ...bottom].join(', ')})`;
  };

  const layout = () => {
    if (!page.clientWidth || !page.clientHeight) return;
    const root = page.style;
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || REM;

    /* The cover column. The prototype kept room for transport controls; the dashboard cannot
       steer the player, so the cover takes the column's whole height instead, and the lyrics
       take the width that is left. */
    const cover = Math.max(
      Math.min(
        (page.clientHeight - (COLUMN_BELOW + 2 * COVER_MARGIN) * rem) / (1 + COLUMN_BESIDE_COVER / COVER_BASE),
        page.clientWidth * (song.lines.length ? COVER_SHARE : 0.8),
        COVER_MOST * rem,
      ),
      96,
    );
    root.setProperty('--cover', `${cover}px`);
    root.setProperty('--unit', `${cover / COVER_BASE}px`);

    const frame = frameScale(rem);
    const verse = VERSE_BASE * frame;
    const fadeBy = verse * VERSE_FADE;

    state.verse = verse;
    state.lineHeight = (verse + ACTIVE_VERSE_GROWTH) * LEADING;
    state.soft = verse * REVEAL;
    state.pin = Math.max(sheet.clientHeight * PIN, 72);

    const lane = Math.round(BASE_TEXT * BODY) * frame;
    root.setProperty('--verse', `${verse}px`);
    root.setProperty('--lane', `${lane}px`);
    root.setProperty('--plain', `${Math.round(lane * PLAIN_LYRICS_GROWTH)}px`);
    root.setProperty('--rest', `${PLAIN_REST_PAD}px`);
    root.setProperty('--line', `${state.lineHeight}px`);
    root.setProperty('--gap', `${verse * VERSE_GAP}px`);
    root.setProperty('--side', `${verse * VERSE_SIDE_PADDING}px`);
    root.setProperty('--vpad', `${verse * VERSE_PADDING}px`);
    root.setProperty('--fade', `${fadeBy}px`);
    root.setProperty('--soft', `${state.soft}px`);
    root.setProperty('--pin', `${state.pin}px`);

    const mask = maskGradient(fadeBy);
    sheet.style.maskImage = mask;
    sheet.style.webkitMaskImage = mask;

    /* The copies lie on the words, so a new size means placing them again. */
    buildSung();
    makeRoom();
    markVisible();
    pinNow();
  };

  const makeRoom = () => {
    if (!song.timed) {
      sheet.style.paddingBottom = `${PLAIN_REST_PAD}px`;
    } else {
      const rows = lyrics.children;
      const last = rows[rows.length - 1];
      const tail = last ? last.getBoundingClientRect().height : 0;
      sheet.style.paddingBottom = `${Math.max(sheet.clientHeight * (1 - PIN) - tail, 72)}px`;
    }
    state.viewHeight = sheet.clientHeight;
    state.maxScroll = Math.max(sheet.scrollHeight - state.viewHeight, 0);
    if (song.timed) {
      song.lines.forEach((line) => { line.top = line.row.offsetTop; });
      song.breaks.forEach((brk) => { brk.top = brk.row.offsetTop; });
    }
  };

  // ---------- the sung copy ----------

  /* Each visual line of a verse carries a copy of its words, in the text's own
     font so that it lies exactly over them, shown from the left as the song
     reaches it. A copy is one element per line, so every verse has its own from
     the start and nothing is prepared while the song runs. */
  const buildSung = () => {
    if (!song.timed) return;
    song.lines.forEach((line) => {
      const words = [...line.base.children];
      line.sung.replaceChildren();
      line.rows = [];
      if (!line.windows) return;
      const byTop = new Map();
      words.forEach((word, fragment) => {
        const top = Math.round(word.offsetTop);
        if (!byTop.has(top)) byTop.set(top, []);
        byTop.get(top).push(fragment);
      });
      [...byTop.keys()].sort((a, b) => a - b).forEach((top) => {
        const clip = el('span', 'np-lit');
        clip.style.top = `${top}px`;
        const row = { clip, words: byTop.get(top), boxes: [], keys: [], end: 0, reach: -1 };
        row.words.forEach((fragment) => {
          const word = words[fragment];
          clip.append(el('span', 'np-word', line.words[fragment].text));
          row.boxes.push([word.offsetLeft, word.offsetLeft + word.offsetWidth]);
        });
        const key = (at, reach) => {
          const last = row.keys[row.keys.length - 1];
          if (last && at <= last[0]) last[1] = Math.max(last[1], reach);
          else row.keys.push([at, Math.max(reach, last ? last[1] : 0)]);
        };
        row.words.forEach((fragment, index) => {
          const window = line.windows[fragment];
          if (!window) return;
          key(window[0], row.boxes[index][0]);
          key(window[0] + Math.max(window[1] - window[0], 0), row.boxes[index][1]);
        });
        row.end = row.keys.length ? row.keys[row.keys.length - 1][1] : 0;
        line.sung.append(clip);
        line.rows.push(row);
      });
    });
  };

  // ---------- karaoke maths ----------

  const karaokeWindow = (lineStart, words, index) => {
    const word = words[index];
    const start = index === 0 ? Math.min(lineStart, word.start) : word.start;
    const sung = Math.max(word.end, start);
    const next = words[index + 1];
    const end = next
      ? sung > start
        ? Math.min(Math.max(next.start, start), sung)
        : Math.max(next.start, start)
      : sung;
    return [start, end];
  };

  const lettersIn = (word) => weightedLength(word.text);

  const pacedWindows = (windows, words, pace) => {
    if (!Number.isFinite(pace)) return windows;
    let free = 0;
    return windows.map(([start, end], index) => {
      const begin = Math.min(Math.max(start, free), start + PACE_LAG);
      const least = lettersIn(words[index]) / pace;
      const finish = Math.max(Math.min(begin + least, end + PACE_LAG), end, begin);
      free = finish;
      return [begin, finish];
    });
  };

  const progressBetween = (start, end, at) => {
    if (at < start) return 0;
    if (at >= end) return 1;
    return clamp((at - start) / Math.max(end - start, 1e-6), 0, 1);
  };

  /* A monotone curve through every key, with slopes that ease to zero at the
     turning points, the way the app's `revealed` follows the words. */
  const monotone = (keys, at) => {
    if (!keys.length) return 0;
    const first = keys[0][0];
    const last = keys[keys.length - 1];
    if (at <= first) return 0;
    if (at >= last[0]) return last[1];
    let segment = 0;
    for (let index = 0; index < keys.length - 1; index++) {
      if (at < keys[index + 1][0]) {
        segment = index;
        break;
      }
    }
    const slope = (index) =>
      (keys[index + 1][1] - keys[index][1]) / Math.max(keys[index + 1][0] - keys[index][0], Number.EPSILON);
    const span = (index) => keys[index + 1][0] - keys[index][0];
    const tangent = (index) => {
      if (index === 0 || index + 1 >= keys.length) return 0;
      const before = slope(index - 1);
      const after = slope(index);
      if (before <= 0 || after <= 0) return 0;
      const left = span(index - 1);
      const right = span(index);
      const w1 = 2 * right + left;
      const w2 = right + 2 * left;
      return (w1 + w2) / (w1 / before + w2 / after);
    };
    const [t0, x0] = keys[segment];
    const x1 = keys[segment + 1][1];
    const h = Math.max(span(segment), Number.EPSILON);
    const s = clamp((at - t0) / h, 0, 1);
    const s2 = s * s;
    const s3 = s2 * s;
    return (
      (2 * s3 - 3 * s2 + 1) * x0 +
      (s3 - 2 * s2 + s) * h * tangent(segment) +
      (-2 * s3 + 3 * s2) * x1 +
      (s3 - s2) * h * tangent(segment + 1)
    );
  };

  /* How far the fill has reached across one visual line at `position`. The front
     leads the word it has reached by its soft edge, which leaves each letter
     whole by the time the voice is on it. */
  const revealed = (row, position) =>
    (row.end > 0 ? monotone(row.keys, position) * ((row.end + state.soft) / row.end) : 0);

  /* The verse being sung keeps its copy; the one it just left fades out with it. */
  const updateSung = () => {
    song.lines.forEach((line) => {
      const active = state.active === line.index;
      const departing = state.departing === line.index;
      if (line.shown !== (active || departing)) {
        line.shown = active || departing;
        line.sung.style.display = line.shown ? '' : 'none';
      }
      if (!line.shown) return;
      /* The copy a verse leaves behind fades out over the same 200ms as its growth. */
      style(line.sung, 'opacity', active ? 1 : 1 - ramp(state.departedAt));
      line.rows.forEach((row) => {
        const reach = Math.round(revealed(row, state.position) * 4) / 4;
        if (reach !== row.reach) {
          row.reach = reach;
          row.clip.style.width = `${reach}px`;
        }
      });
    });
  };

  // ---------- pacing ----------

  /* No word is sung faster than twice the song's median pace, nor slower than
     the floor that keeps a held word readable. */
  const paceLimit = () => {
    const paces = [];
    song.lines.forEach((line) => {
      line.words.forEach((word, index) => {
        const [from, to] = karaokeWindow(line.start, line.words, index);
        paces.push(lettersIn(word) / Math.max(to - from, 0.01));
      });
    });
    if (!paces.length) return Infinity;
    paces.sort((a, b) => a - b);
    return Math.max(paces[Math.floor(paces.length / 2)] * PACE_HEADROOM, PACE_LEAST);
  };

  const buildKaraoke = () => {
    if (!song.timed) return;
    state.pace = paceLimit();
    song.lines.forEach((line) => {
      const windows = line.words.map((_, index) => karaokeWindow(line.start, line.words, index));
      line.windows = pacedWindows(windows, line.words, state.pace);
    });
  };

  // ---------- the active row ----------

  const activeLineAt = (position) => {
    let found = null;
    song.lines.forEach((line) => {
      if (line.start <= position) found = line.index;
    });
    return found;
  };

  const activeBreakAt = (position) =>
    song.breaks.find((brk) => position >= brk.start && position < brk.end) || null;

  const focusElement = () => {
    if (state.breaking) return state.breaking.row;
    if (state.active !== null && state.active !== undefined) return song.lines[state.active].row;
    return null;
  };

  const lineDone = (line) => state.position >= line.end;

  const shade = (line, singing) => {
    const ended = (state.active !== null && state.active !== undefined && line.index < state.active) || lineDone(line);
    if (singing && line.words.length > 0) return [250, 250, 250, QUIET];
    if (singing) return [250, 250, 250, 1];
    if (ended) return [250, 250, 250, QUIET * PAST];
    return [250, 250, 250, QUIET * AHEAD];
  };

  const ramp = (at) => (at < 0 ? 1 : easeOutExpo(clamp((state.now - at) / BASE, 0, 1)));

  const updateVerses = () => {
    const growth = ACTIVE_VERSE_GROWTH / state.verse;
    song.lines.forEach((line) => {
      const active = state.active === line.index;
      const departing = state.departing === line.index && state.now - state.departedAt < BASE;
      let grow = 0;
      let colour = shade(line, false);
      if (active) {
        grow = ramp(state.arrivedAt);
        colour = mix(shade(line, false), shade(line, true), grow);
      } else if (departing) {
        grow = 1 - ramp(state.departedAt);
        colour = mix(shade(line, true), shade(line, false), 1 - grow);
      }
      // The verse grows by a transform, so nothing in it is placed again.
      // Rows at rest are not written to: a long song has many of them.
      line.grow = 1 + growth * grow;
      style(line.row, 'color', css(colour));
      if (!state.flying && !state.drifting) place(line);
    });
    if (state.departing !== null && state.now - state.departedAt >= BASE) state.departing = null;
  };

  // The backing lanes: they unfold under the sung line and fold away as it
  // leaves, over the app's 200ms ease.
  const updateLanes = () => {
    song.lines.forEach((line) => {
      if (!line.lanesEl) return;
      const active = state.active === line.index;
      const departing = state.departing === line.index;
      const shown = active
        ? easeInOut(clamp((state.now - state.arrivedAt) / BASE, 0, 1))
        : departing
          ? 1 - easeInOut(clamp((state.now - state.departedAt) / BASE, 0, 1))
          : 0;
      // Measuring the lane costs a layout, so it happens only while it unfolds.
      if (line.laneShown !== shown) {
        line.laneShown = shown;
        line.lanesEl.style.maxHeight = `${line.lanesInner.scrollHeight * shown}px`;
        line.lanesEl.style.opacity = String(shown);
      }
      line.lanes.forEach((lane) => {
        const lit = active && state.position >= lane.start && state.position < lane.end;
        lane.el.classList.toggle('np-active', lit);
      });
    });
  };

  // ---------- the instrumental rows ----------

  const updateBreaks = () => {
    if (!song.breaks.length) return;
    const quiet = [250, 250, 250, QUIET * AHEAD];
    const lit = [250, 250, 250, 1];
    const past = css([250, 250, 250, QUIET * PAST]);
    song.breaks.forEach((brk) => {
      const progress = progressBetween(brk.start, brk.end, state.position);
      brk.icons.forEach((icon, index) => {
        style(
          icon,
          'color',
          state.position >= brk.end
            ? past
            : css(mix(quiet, lit, clamp(progress * 3 - index, 0, 1))),
        );
      });
    });
  };

  // Only visible verses need spring motion as the sheet scrolls.
  const markVisible = () => {
    if (!song.timed) return;
    const top = sheet.scrollTop;
    const mark = item => {
      const offset = item.top - top;
      item.row.near = offset >= -state.lineHeight * 3 && offset < state.viewHeight;
    };
    song.lines.forEach(mark);
    song.breaks.forEach(mark);
  };

  // ---------- following ----------

  const maxScroll = () => state.maxScroll;

  const plainDue = (player) => {
    const reach = state.maxScroll;
    const total = player?.duration || song.end;
    if (reach <= 0 || !total) return 0;
    const span = Math.max(total - PLAIN_TAIL, 0);
    const along = span <= 0 ? 1 : clamp(state.position / span, 0, 1);
    return reach * along;
  };

  /* Whole pixels go to sheet.scrollTop so native scrolling stays in sync;
     the sub-pixel remainder rides on the GPU transform so slow motion stays
     fluid at 90 Hz without integer-pixel stepping. */
  const setPlainScroll = (position) => {
    const clamped = clamp(position, 0, state.maxScroll);
    const whole = Math.floor(clamped);
    const frac = clamped - whole;
    if (whole !== state.seen) {
      sheet.scrollTop = whole;
      state.seen = sheet.scrollTop;
    }
    if (plainEl) {
      style(plainEl, 'transform', frac >= 0.001 ? `translate3d(0, ${(-frac).toFixed(3)}px, 0)` : '');
    }
  };

  const pinNow = () => {
    if (!song.timed) {
      if (!song.lines.length) return;
      const target = clamp(plainDue(read()) + (state.pinned ? 0 : state.plainShift), 0, state.maxScroll);
      setPlainScroll(target);
      state.follow = { position: target, velocity: 0 };
      state.plainGliding = false;
      return;
    }
    const focus = focusElement();
    if (!focus) return;
    sheet.scrollTop = clamp(focus.offsetTop - state.pin, 0, state.maxScroll);
    state.follow = { position: sheet.scrollTop, velocity: 0 };
    state.seen = sheet.scrollTop;
    state.target = sheet.scrollTop;
  };

  const repin = () => {
    clearTimeout(state.idle);
    state.pinned = true;
    state.plainShift = 0;
    state.plainMoved = false;
    state.follow = { position: sheet.scrollTop, velocity: 0 };
    state.seen = sheet.scrollTop;
    state.target = sheet.scrollTop;
    if (!song.timed) state.plainGliding = !reducedMotion.matches;
    follow.classList.remove('np-shown');
  };

  /* Scrolling the sheet by hand lets it go. Synced lyrics follow again after a
     while without a touch; plain lyrics carry on at the same pace from where
     the reader left them until the follow button brings them back. */
  const unpin = () => {
    clearTimeout(state.idle);
    if (!song.timed) {
      if (!song.lines.length) return;
      if (state.pinned) {
        state.pinned = false;
        follow.classList.add('np-shown');
      }
      state.plainGliding = false;
      state.plainMoved = true;
      if (plainEl) style(plainEl, 'transform', '');
      return;
    }
    if (state.pinned) {
      state.pinned = false;
      follow.classList.add('np-shown');
    }
    state.idle = setTimeout(repin, SETTLE * 1000);
  };

  /* Scrolls a plain sheet along with the song so its end comes into view PLAIN_TAIL
     before the song ends. Manual scrolling shifts the track offset and keeps moving
     at the same pace until repin() resets the shift. */
  const scrollPlain = (dt, player) => {
    const reach = state.maxScroll;
    const total = player?.duration || song.end;
    if (reach <= 0 || !total) {
      state.seen = sheet.scrollTop;
      return;
    }
    const due = plainDue(player);
    const at = sheet.scrollTop;
    const userMoved = state.plainMoved || Math.abs(at - state.seen) > 1;
    state.plainMoved = false;
    if (userMoved) {
      if (state.pinned) {
        state.pinned = false;
        follow.classList.add('np-shown');
      }
      state.plainShift = at - due;
      state.plainGliding = false;
      state.follow = { position: at, velocity: 0 };
      state.seen = at;
      if (plainEl) style(plainEl, 'transform', '');
      return;
    }
    const goal = clamp(due + state.plainShift, 0, reach);
    const gap = Math.abs(goal - state.follow.position);
    if (state.pinned && gap > PLAIN_STEP && gap < state.viewHeight && !reducedMotion.matches) {
      state.plainGliding = true;
    }
    if (state.plainGliding) {
      state.follow = LYRICS_SCROLL.step(state.follow, goal, dt);
      setPlainScroll(state.follow.position);
      if (LYRICS_SCROLL.settled(state.follow, goal, 0.25)) {
        setPlainScroll(goal);
        state.follow = { position: goal, velocity: 0 };
        state.plainGliding = false;
      }
      return;
    }
    setPlainScroll(goal);
    state.follow = { position: goal, velocity: 0 };
  };

  const followStep = (dt, player) => {
    if (!song.timed) {
      if (song.lines.length) scrollPlain(dt, player);
      return;
    }
    const focus = focusElement();
    let step = 0;
    if (!focus || !state.pinned) {
      state.seen = sheet.scrollTop;
      state.target = sheet.scrollTop;
      state.flying = false;
      state.follow = { position: sheet.scrollTop, velocity: 0 };
    } else {
      const focusTop = state.breaking ? state.breaking.top : song.lines[state.active]?.top;
      const target = clamp((focusTop ?? focus.offsetTop) - state.pin, 0, maxScroll());
      /* The sheet keeps one direction from the moment it is aimed until it is aimed
         again: a spring that overshoots its mark is still on its way down. */
      if (target !== state.target) {
        state.flew = target >= state.follow.position;
        state.target = target;
      }
      const before = state.seen;
      state.follow = LYRICS_SCROLL.step(state.follow, target, dt);
      const next = Math.round(state.follow.position);
      if (next !== state.seen) {
        sheet.scrollTop = state.follow.position;
        state.seen = sheet.scrollTop;
        markVisible();
      }
      step = state.seen - before;
      state.flying = !LYRICS_SCROLL.settled(state.follow, target, 0.001);
    }
    lagRows(step, dt);
  };

  /* Each row in sight lags behind the moving sheet on a spring of its own,
     staggered down the viewport, which is the settle the app draws. A row out
     of sight drops its lag at once: it cannot be seen. */
  const lagRows = (step, dt) => {
    if (!state.flying && !state.drifting) return;
    const view = state.viewHeight || sheet.clientHeight;
    const beat = Math.min(dt, LAG_STALL);
    const moving = state.flying ? step : 0;
    let any = false;
    song.lines.forEach((line) => {
      lagging(line, moving, beat, view);
      if (line.drift) any = true;
      place(line);
    });
    song.breaks.forEach((brk) => {
      lagging(brk, moving, beat, view);
      if (brk.drift) any = true;
      place(brk);
    });
    state.drifting = any;
  };

  const lagging = (row, step, beat, view) => {
    if (!row.row.near) {
      row.drift = null;
      return row;
    }
    if (step === 0 && !row.drift) return row;
    /* How far down the sheet's window the row rests, which sets both how far it lags
       and how slowly it settles, so the verses come to rest in turn down the window. */
    const along = clamp(((row.top ?? row.row.offsetTop) - state.seen) / Math.max(view, 1), 0, 1);
    const lean = state.flew ? along : 1 - along;
    const most = Math.min(state.verse * LAG, view * LAG_SHARE);
    const held = row.drift || { position: 0, velocity: 0 };
    const spring = lagSpring(lean);
    /* The sheet has just slid `step` under the row. A row with weight stays behind by a
       share of that step, toward where the sheet came from, and springs back to its place. */
    row.drift = spring.step(
      { position: clamp(held.position + step * LAG_TRAIL * lean, -most, most), velocity: held.velocity },
      0,
      beat,
    );
    if (spring.settled(row.drift, 0, LAG_LEAST)) row.drift = null;
    return row;
  };

  /* A row's transform is written only while it lags or grows. The verse grows
     on its own layer, so nothing is painted again for it. */
  const place = (row) => {
    const shift = row.drift ? row.drift.position : 0;
    const grow = row.grow ?? 1;
    style(row.row, 'transform', shift || grow !== 1 ? `translateY(${shift}px) scale(${grow})` : '');
  };

  // ---------- the track ----------

  const setText = (node, value) => {
    if (node.$text !== value) {
      node.$text = value;
      node.textContent = value;
    }
  };

  const setMeta = (player) => {
    setText(title, player?.title ?? '');
    setText(artist, player?.artist ?? '');
  };

  const setArt = (player) => {
    const url = player?.artUrl;
    const key = url || trackKey;
    if (key === artKey) return;
    artKey = key;
    art.replaceChildren();
    backdrop.replaceChildren();
    if (!player) return;
    const cover = () => coverNode(url, player.art, player.title ?? '');
    art.append(cover());
    backdrop.append(cover());
  };

  const setLyrics = (lyrics, duration) => {
    const signature = JSON.stringify([duration, lyrics]);
    if (signature === lyricsSeen) return;
    lyricsSeen = signature;
    song = songOf(lyrics, duration);
    page.classList.toggle('np-solo', !song.lines.length);
    setLoading(false);
    buildSheet();
    buildKaraoke();
    layout();
    panel.classList.remove('np-in');
    void panel.offsetWidth;
    panel.classList.add('np-in');
  };

  // ---------- the frame ----------

  const updateClock = () => {
    const player = read();
    const duration = player?.duration ?? song.end;
    const at = Math.min(state.position, duration || state.position);
    setText(elapsed, clock(at));
    setText(total, clock(duration));
    const ratio = duration ? clamp(at / duration, 0, 1) : 0;
    style(fill, 'transform', `scaleX(${ratio.toFixed(4)})`);
  };

  const update = () => {
    if (song.timed) {
      const brk = activeBreakAt(state.position);
      const active = brk ? null : activeLineAt(state.position);
      if (active !== state.active) {
        if (state.active !== null && state.active !== undefined) {
          state.departing = state.active;
          state.departedAt = state.now;
        }
        if (active !== null) state.arrivedAt = state.now;
        state.active = active;
      }
      if (brk !== state.breaking) state.breaking = brk;
      updateVerses();
      updateLanes();
      updateSung();
      updateBreaks();
    }
    updateClock();
  };

  const frame = (milliseconds) => {
    const now = milliseconds / 1000;
    const dt = Math.min(now - state.lastFrame, 0.1);
    state.lastFrame = now;
    state.now = now;
    const player = read();
    if (player) {
      // The source dates the position it reports, so the position advances on the source's clock.
      const advance = player.playing ? (sourceNow() - player.at) / 1000 : 0;
      state.position = clamp((player.position ?? 0) + advance, 0, song.end || player.duration || Infinity);
    }
    update();
    followStep(Math.min(dt, 0.064), player);
    raf = requestAnimationFrame(frame);
  };

  // ---------- outside ----------

  /* The lyrics are asked for apart from the player update, so the page says so under the
     cover until they arrive or the song turns out to have none. */
  const setLoading = (on) => {
    if (loading) loading.hidden = !on || song.lines.length > 0;
  };

  /* Called for every player update. Lyrics can arrive after the song has started. */
  const setPlayer = (player) => {
    if (!player) {
      if (!trackKey) return;
      trackKey = '';
      lyricsSeen = undefined;
      setMeta(null);
      setArt(null);
      setLyrics(null, 0);
      setLoading(false);
      return;
    }
    const key = [player.source, player.id, player.title, player.artist, player.album].join('\u0000');
    if (key !== trackKey) {
      trackKey = key;
      lyricsSeen = undefined;
      setMeta(player);
    }
    setArt(player);
    // Live updates deserialize the same lyrics again. Keep the current scroll position.
    setLyrics(player.lyrics, player.duration);
    setLoading(player.lyricsLoading === true);
  };

  let laidOut = false;
  let active = false;
  let raf = null;

  /* The page animates only while it is shown: one frame per refresh of the panel. */
  const setActive = (on) => {
    if (on === active) return;
    active = on;
    if (!on) {
      if (raf !== null) cancelAnimationFrame(raf);
      raf = null;
      return;
    }
    if (!laidOut) {
      layout();
      laidOut = true;
    }
    state.lastFrame = performance.now() / 1000;
    raf = requestAnimationFrame(frame);
  };

  const relayout = () => {
    if (laidOut) layout();
  };
  window.addEventListener('resize', relayout);
  /* The sung copies lie on the words, so they are placed again once the
     font is in. */
  document.fonts?.ready.then(relayout);
  document.fonts?.addEventListener('loadingdone', relayout);

  follow.addEventListener('click', repin);
  sheet.addEventListener('wheel', unpin, { passive: true });
  sheet.addEventListener('touchmove', unpin, { passive: true });
  sheet.addEventListener('scroll', markVisible, { passive: true });

  return { setPlayer, setActive };
}

export { createNowPlaying, songOf };
