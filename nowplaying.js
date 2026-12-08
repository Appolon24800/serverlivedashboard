/* Now playing: the page that holds the dashboard while music plays.

   Layout numbers, motion and the lyrics' karaoke maths follow the Sonora app as
   its web prototype carries them: springs stepped with gpui's analytic
   propagator, spans from `ui::Motion`, and the karaoke maths of
   `crates/views/src/chrome/aside.rs`. The ambient field is ported from the
   app's `waves.wgsl`, with its colours taken from the cover.

   Two things differ from the prototype, so that a whole song stays light on the
   tablet: the active verse grows by a transform, so its letters are measured
   once and never again, and the karaoke copies are only built for the verses
   around the one being sung. app.js switches to this page when playback starts. */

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
const VERSE_GAP = 0.6;
const VERSE_PADDING = 0.15;
const VERSE_SIDE_PADDING = 0.45;
const VERSE_FADE = 1.25;
const PAST = 0.4;
const AHEAD = 0.6;
const QUIET = 0.56;
const BLUR = 0.13;
const HAZE = 0.45;
const VEIL = 0.3;
const HAZE_STEP = 0.25;
const HAZE_LEAST = 0.3;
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
const LETTER_RISE = 0.07;
const RISE_LEAST = 1.1;
const RISE_STEP = 0.125;
const GLOW_SHORT = 0.6;
const GLOW_LONG = 1.2;
const GLOW = 0.25;
const GLOW_BLUR = 0.14;
const GLOW_BLUR_LEAST = 4;
const GLOW_LONGEST = 2.2;
const GLOW_MOST = 0.35;
const GLOW_SEE = 0.12;
const GLOW_FADE = 0.4;
const SWELL_SHORT = 1.5;
const SWELL_LONG = 2.5;
const SWELL = 0.1;
const SWELL_ROOM = 0.1;
const BASELINE = 0.35;
const SWELL_SETTLE = 0.7;
const SWELL_GROW = 0.5;
const SWELL_SPREAD = 0.35;
const SWELL_WAVE = 0.15;
const SLICE_BLEED = 0.5;
const SIZE_STEP = 0.125;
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

// Karaoke copies are kept for this many verses around the one being sung. They
// are prepared a few letters per calm frame, so no verse change pays for its own.
const WINDOW_BEHIND = 3;
const WINDOW_AHEAD = 4;
const LETTERS_PER_FRAME = 8;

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

// ---------- the ambient field, from the app's waves.wgsl ----------

// The hues a cover hands the field when it has none of its own: a warm amber
// and, as runner-up, a rose red.
const FALLBACK_TINT = { h: 0.075, s: 0.6 };
const FALLBACK_SECOND = { h: 0.97, s: 0.55 };
// Theme::dark()'s page colour, which the stage is cut from.
const PAGE = [11 / 255, 11 / 255, 11 / 255];
// How much of itself the field keeps under the dark overlay that holds
// lyrics readable over it.
const SHADE = 0.55;

const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;

uniform vec2 uSize;
uniform float uTime;
uniform vec3 uColors[5];
uniform vec3 uStage;

out vec4 fragColor;

const float PEAK = 0.72;
const float DENSITY = 3.0;
const float SOFTNESS = 2.2;
const float VIGNETTE = 0.6;
const float CEILING = 0.18;

float cellHash(vec2 cell) {
  vec2 p = fract(cell * vec2(0.1618034, 0.2718282));
  p += dot(p, p.yx + vec2(41.31, 17.47));
  return fract(p.x * p.y * 95.4307);
}

vec2 quintic(vec2 t) {
  return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
}

float gradient(vec2 cell, vec2 offset) {
  uint h = uint(cellHash(cell) * 16.0);
  float x = ((h & 1u) != 0u) ? 1.0 : -1.0;
  float y = ((h & 2u) != 0u) ? 1.0 : -1.0;
  vec2 axis = ((h & 8u) != 0u) ? vec2(0.0, y) : vec2(x, 0.0);
  vec2 g = ((h & 4u) != 0u) ? vec2(x, y) * 0.70710678 : axis;
  return dot(g, offset);
}

float gradientNoise(vec2 p) {
  vec2 cell = floor(p);
  vec2 local = fract(p);
  vec2 f = quintic(local);
  float a = gradient(cell, local);
  float b = gradient(cell + vec2(1.0, 0.0), local - vec2(1.0, 0.0));
  float c = gradient(cell + vec2(0.0, 1.0), local - vec2(0.0, 1.0));
  float d = gradient(cell + vec2(1.0, 1.0), local - vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y) * 1.4142;
}

vec2 rotate(vec2 v, float angle) {
  float c = cos(angle);
  float s = sin(angle);
  return vec2(c * v.x + s * v.y, c * v.y - s * v.x);
}

float pool(vec2 q, float scale, vec2 seed, vec2 drift, float soft) {
  float reach = 0.4 * soft;
  return smoothstep(0.2 - reach, 0.2 + reach, gradientNoise(q * scale + seed + drift));
}

float interleavedNoise(vec2 fragCoord) {
  return fract(52.9829189 * fract(dot(floor(fragCoord), vec2(0.06711056, 0.00583715))));
}

vec3 dither(vec3 rgb, vec2 fragCoord) {
  float a = interleavedNoise(fragCoord);
  float b = interleavedNoise(fragCoord + vec2(113.0, 71.0));
  return rgb + vec3((a + b - 1.0) / 255.0);
}

void main() {
  vec2 frag = gl_FragCoord.xy;
  vec2 position = vec2(frag.x, uSize.y - frag.y);
  vec2 uv = position / uSize;
  float t = uTime;

  vec2 p = (position - uSize * 0.5) / max(sqrt(uSize.x * uSize.y), 1.0) * DENSITY;

  vec2 pivot = vec2(0.23 + 0.3 * sin(t * 0.031), -0.17 + 0.25 * cos(t * 0.023));
  float turn = 1.2 * gradientNoise(p * 0.55 + vec2(t * 0.045, 3.1));
  vec2 q = rotate(p - pivot, turn) + pivot;
  q += 0.26 * vec2(
    gradientNoise(q * 1.05 + vec2(0.0, t * 0.06)),
    gradientNoise(q * 1.05 + vec2(5.2, -t * 0.05))
  );
  q.x += 0.07 * sin(q.y * 2.2 + t * 0.21);
  q.y += 0.06 * sin(q.x * 2.9 - t * 0.17);

  vec3 color = uStage;
  color = mix(color, uColors[0], PEAK * pool(q, 1.1, vec2(1.3, 0.0), vec2(t * 0.05, 0.0), SOFTNESS));
  color = mix(color, uColors[1], PEAK * pool(q, 1.3, vec2(-4.7, 2.2), vec2(0.0, -t * 0.055), SOFTNESS));
  color = mix(color, uColors[2], PEAK * pool(q, 1.0, vec2(7.1, -3.4), vec2(-t * 0.045, 0.0), SOFTNESS));
  color = mix(color, uColors[3], PEAK * pool(q, 1.2, vec2(-2.6, -6.3), vec2(0.0, t * 0.04), SOFTNESS));
  color = mix(color, uColors[4], PEAK * pool(q, 1.15, vec2(9.4, 5.8), vec2(t * 0.035, -t * 0.03), SOFTNESS));

  float edge = length((uv - vec2(0.5)) * 2.0) * 0.7071;
  color *= 1.0 - VIGNETTE * smoothstep(0.15, 1.0, edge);

  float level = dot(color, vec3(0.2126, 0.7152, 0.0722));
  if (level > CEILING) {
    color *= (CEILING + (level - CEILING) * 0.35) / level;
  }

  fragColor = vec4(dither(color, frag), 1.0);
}`;

// Hsla to sRGB channels, as gpui reads a colour.
const hsl = (h, s, l) => {
  const k = (n) => (n + h * 12) % 12;
  const a = s * Math.min(l, 1 - l);
  const channel = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [channel(0), channel(8), channel(4)];
};

/* Ambient::colors, cut by the dark overlay the way `shaded` does it. The field
   lays them down as base, highlight, shadow, deep and runner-up. */
function fieldColors(tint, second) {
  const accent = { h: tint.h, s: clamp(tint.s, 0.6, 0.85), l: 0.44 };
  const base = {
    h: accent.h,
    s: clamp(accent.s * 0.9 + 0.04, 0.45, 0.75),
    l: clamp(0.4 + (accent.l - 0.45) * 0.5, 0.28, 0.52),
  };
  const other = {
    h: second.h,
    s: clamp(second.s * 0.9, 0.4, 0.72),
    l: clamp(0.38 + (0.45 - 0.45) * 0.5, 0.28, 0.5),
  };
  const colors = [
    base,
    { h: base.h, s: clamp(base.s - 0.08, 0.4, 0.75), l: clamp(base.l + 0.14, 0.3, 0.62) },
    other,
    { h: base.h, s: clamp(base.s + 0.04, 0.45, 0.8), l: clamp(base.l - 0.13, 0.18, 0.45) },
    { h: (base.h + 0.97) % 1, s: clamp(base.s - 0.02, 0.4, 0.78), l: clamp(base.l - 0.16, 0.16, 0.4) },
  ];
  const kept = 1 - SHADE;
  return [colors[0], colors[1], colors[3], colors[4], colors[2]]
    .map((color) => hsl((color.h + 1) % 1, color.s, color.l).map((value) => value * kept))
    .flat();
}

/* The cover's palette: its most saturated hue, and as runner-up the best hue at
   least a sixth of the wheel away. A grey cover gives nothing. */
function paletteOf(image) {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 32;
    canvas.height = 32;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(image, 0, 0, 32, 32);
    const data = context.getImageData(0, 0, 32, 32).data;
    const bins = 36;
    const weight = new Float64Array(bins);
    const strong = new Float64Array(bins);
    for (let index = 0; index < data.length; index += 4) {
      const r = data[index] / 255;
      const g = data[index + 1] / 255;
      const b = data[index + 2] / 255;
      const most = Math.max(r, g, b);
      const least = Math.min(r, g, b);
      const chroma = most - least;
      const lightness = (most + least) / 2;
      if (lightness < 0.08 || lightness > 0.92 || chroma < 0.04) continue;
      const saturation = chroma / (1 - Math.abs(2 * lightness - 1));
      let hue;
      if (most === r) hue = (g - b) / chroma + (g < b ? 6 : 0);
      else if (most === g) hue = (b - r) / chroma + 2;
      else hue = (r - g) / chroma + 4;
      const bin = Math.min(bins - 1, Math.floor((hue / 6) * bins));
      weight[bin] += saturation * saturation;
      strong[bin] += saturation ** 3;
    }
    const rank = [...weight.keys()].sort((a, b) => weight[b] - weight[a]);
    const first = rank[0];
    if (weight[first] < 4) return null;
    const away = (bin) => {
      const distance = Math.abs(bin - first);
      return Math.min(distance, bins - distance) >= bins / 6;
    };
    const next = rank.find((bin) => away(bin) && weight[bin] >= weight[first] * 0.2);
    const mean = (bin) => strong[bin] / weight[bin];
    return {
      tint: { h: (first + 0.5) / bins, s: mean(first) },
      second: next === undefined
        ? { h: (((first + 0.5) / bins - 0.1) + 1) % 1, s: mean(first) * 0.9 }
        : { h: (next + 0.5) / bins, s: mean(next) },
    };
  } catch {
    return null;
  }
}

/* Five soft pools of colour drift over a stage, shaded down so lyrics stay readable
   on top. The field is drawn at a quarter of the page's pixels and stretched back
   over it, as the app does: nothing in it is sharper than a blur. */
function createAmbient(canvas) {
  const fallback = () => {
    canvas.style.background = 'radial-gradient(120% 90% at 30% 20%, #2a1c10 0%, #140d08 45%, #0b0b0b 100%)';
    return null;
  };
  const gl = canvas.getContext('webgl2', {
    antialias: false,
    alpha: false,
    depth: false,
    stencil: false,
    powerPreference: 'low-power',
  });
  if (!gl) return fallback();

  let program;
  try {
    const compile = (type, source) => {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        throw new Error(gl.getShaderInfoLog(shader) || 'shader failed');
      }
      return shader;
    };
    program = gl.createProgram();
    gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(program) || 'program failed');
    }
  } catch (error) {
    console.warn('ambient:', error);
    return fallback();
  }
  gl.useProgram(program);
  gl.bindVertexArray(gl.createVertexArray());

  const uSize = gl.getUniformLocation(program, 'uSize');
  const uTime = gl.getUniformLocation(program, 'uTime');
  const uColors = gl.getUniformLocation(program, 'uColors');
  gl.uniform3fv(gl.getUniformLocation(program, 'uStage'), PAGE.map((channel) => channel * (1 - SHADE)));
  gl.uniform3fv(uColors, fieldColors(FALLBACK_TINT, FALLBACK_SECOND));

  /* The shader takes its size and position in the same pixels, so the pattern is
     the same at any resolution. A frame is drawn only when the field changed. */
  let drawn = -1;
  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(1, Math.ceil((canvas.clientWidth * dpr) / 4));
    const height = Math.max(1, Math.ceil((canvas.clientHeight * dpr) / 4));
    if (canvas.width === width && canvas.height === height) return;
    canvas.width = width;
    canvas.height = height;
    gl.viewport(0, 0, width, height);
    gl.uniform2f(uSize, width, height);
    drawn = -1;
  };
  new ResizeObserver(resize).observe(canvas);
  resize();

  return {
    setTint(tint, second) {
      gl.uniform3fv(uColors, fieldColors(tint ?? FALLBACK_TINT, second ?? FALLBACK_SECOND));
      drawn = -1;
    },
    draw(time) {
      if (time === drawn) return;
      drawn = time;
      gl.uniform1f(uTime, time);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
  };
}

// ---------- from structured lyrics to the sheet ----------

const bare = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
const backstage = (text) => /^[([].*[)\]]$/.test(text);
const seconds = (ms) => (typeof ms === 'number' && Number.isFinite(ms) ? ms / 1000 : null);

/* A line that says the track has no words. A lyrics provider answers an instrumental
   track with a sheet of nothing else, as the Navidrome lyrics plugin does. */
const wordless = (text) => {
  const words = bare(text).toLowerCase();
  return words === '' || words.includes('instrumental');
};

/* Without word timings, each word takes a share of the line from its length
   and its vowels, and the last word of a song holds its note. */
function wordsOf(text, start, end, hold) {
  const parts = text.match(/\S+\s*/g) || [];
  const weights = parts.map((part) => {
    const vowels = (part.match(/[aeiouy]+/gi) || []).length;
    return Math.max(part.trim().length, 1) + vowels * 0.5;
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
    const words = parts.map((part, index) => ({
      text: part.value,
      start: part.start / 1000,
      end: index + 1 < parts.length ? parts[index + 1].start / 1000 : line.end,
    }));
    /* Word timings only help when they spell the line, spaces included. */
    if (bare(words.map((word) => word.text).join('')) === line.text) return words;
  }
  return wordsOf(line.text, line.start, line.end, hold);
}

/* Builds what the sheet sings from Navidrome's structured lyrics: the verses with
   their word timings, the breaks between them, and where the song ends. Lyrics
   without times become a plain list. */
function songOf(lyrics, duration) {
  const raw = (lyrics?.lines ?? []).map((line) => ({
    text: bare(line.value),
    start: seconds(line.start),
    parts: Array.isArray(line.part) && line.part.length ? line.part : null,
  }));
  if (!raw.length) return { timed: false, lines: [], breaks: [], end: duration || 0 };
  /* A sheet of nothing but such lines is the song's whole answer. */
  if (raw.every((line) => wordless(line.text))) {
    return { timed: false, lines: [], breaks: [], end: duration || 0, wordless: true };
  }
  const timed = lyrics.synced === true && raw.every((line) => line.start !== null);
  if (!timed) {
    return {
      timed: false,
      end: 0,
      breaks: [],
      lines: raw.filter((line) => line.text)
        .map((line, index) => ({ index, text: line.text, words: [{ text: line.text, start: 0, end: 0 }], lanes: [] })),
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
    const sung = Math.min(room, SING_LEAD + line.text.length * SING_CHAR + room * SING_SHARE);
    lines.push({ ...line, index: lines.length, end: line.start + sung, words: [], lanes: [] });
  });
  const breaks = [];
  lines.forEach((line, index) => {
    line.words = wordsFor(line, index === lines.length - 1);
    line.plan = {
      fragments: line.words.map((word) => word.text),
      spoken: line.words.map((_, at) => at),
      widths: [],
      rows: [],
      cells: [],
      letters: [],
    };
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
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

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
function createNowPlaying(page, { player: read, now: sourceNow = Date.now }) {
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
  const vacancy = page.querySelector('.np-vacancy');
  const ambient = createAmbient(page.querySelector('.np-ambient'));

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
    letterSize: 27,
    lineHeight: 36.25,
    soft: 32.4,
    pin: 0,
    pace: Infinity,
    follow: { position: 0, velocity: 0 },
    seen: 0,
    flying: false,
    flew: true,
    lastFrame: 0,
    rise: 0,
    drift: 0,
    lastHaze: -1,
    idle: 0,
  };
  let song = { timed: false, lines: [], breaks: [], end: 0 };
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
    line.row = row;
    line.content = content;
    line.primary = primary;
    line.base = base;
    line.sung = sung;
    line.sungRows = [];
    line.built = false;
    line.building = null;
    line.primed = false;
    return row;
  };

  /* A long instrumental stretch between two verses, drawn as three notes
     that fill one after another as the break is played. */
  const breakRow = (brk) => {
    const row = el('div', 'np-row');
    const body = el('div', 'np-break');
    body.innerHTML = MUSIC_NOTE + MUSIC_NOTE + MUSIC_NOTE;
    row.append(body);
    brk.row = row;
    brk.el = body;
    brk.icons = [...body.querySelectorAll('svg')];
    return row;
  };

  /* Who the lyrics come from, at the foot of the sheet. */
  const creditRow = () => el('div', 'np-row np-credit', 'Lyrics from Navidrome');

  const buildSheet = () => {
    const fragment = document.createDocumentFragment();
    song.lines.forEach((line) => {
      const brk = song.breaks.find((item) => item.before === line.index);
      if (brk) fragment.append(breakRow(brk));
      fragment.append(verseRow(line));
    });
    if (song.lines.length) fragment.append(creditRow());
    lyrics.replaceChildren(fragment);
    Object.assign(state, {
      active: undefined,
      breaking: null,
      departing: null,
      arrivedAt: -1,
      departedAt: -1,
      lastHaze: -1,
      follow: { position: 0, velocity: 0 },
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
        page.clientWidth * COVER_SHARE,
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
    state.letterSize = verse;
    state.lineHeight = (verse + ACTIVE_VERSE_GROWTH) * LEADING;
    state.soft = verse * REVEAL;
    state.pin = Math.max(sheet.clientHeight * PIN, 72);

    root.setProperty('--verse', `${verse}px`);
    root.setProperty('--lane', `${Math.round(BASE_TEXT * BODY) * frame}px`);
    root.setProperty('--line', `${state.lineHeight}px`);
    root.setProperty('--gap', `${verse * VERSE_GAP}px`);
    root.setProperty('--side', `${verse * VERSE_SIDE_PADDING}px`);
    root.setProperty('--vpad', `${verse * VERSE_PADDING}px`);
    root.setProperty('--fade', `${fadeBy}px`);
    root.setProperty('--soft', `${state.soft}px`);
    root.setProperty('--glow', `${Math.max(verse * GLOW_BLUR, GLOW_BLUR_LEAST)}px`);
    root.setProperty('--pin', `${state.pin}px`);

    const mask = maskGradient(fadeBy);
    sheet.style.maskImage = mask;
    sheet.style.webkitMaskImage = mask;

    /* Letters are placed in pixels, so a new size means measuring again. */
    song.lines.forEach(dropLine);
    makeRoom();
    updateHaze(true);
    pinNow();
  };

  const makeRoom = () => {
    const rows = lyrics.children;
    const last = rows[rows.length - 1];
    const tail = last ? last.getBoundingClientRect().height : 0;
    sheet.style.paddingBottom = `${Math.max(sheet.clientHeight * (1 - PIN) - tail, 72)}px`;
  };

  // ---------- measuring the sheet ----------

  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

  const letterRects = (word) => {
    const node = word.firstChild;
    if (!node || node.nodeType !== Node.TEXT_NODE) return [];
    const value = node.textContent;
    const range = document.createRange();
    const out = [];
    for (const part of segmenter.segment(value)) {
      range.setStart(node, part.index);
      range.setEnd(node, part.index + part.segment.length);
      const rect = range.getBoundingClientRect();
      out.push({ text: part.segment, left: rect.left, width: rect.width });
    }
    return out;
  };

  /* One container per visual row of the verse, with every letter's place. */
  const measureLine = (line) => {
    /* A verse that lags or grows is transformed; its letters are placed untransformed. */
    style(line.row, 'transform', 'none');
    const origin = line.primary.getBoundingClientRect();
    const plan = line.plan;
    const byTop = new Map();
    [...line.base.children].forEach((wordEl, fragment) => {
      const rect = wordEl.getBoundingClientRect();
      const top = Math.round(wordEl.offsetTop);
      if (!byTop.has(top)) byTop.set(top, { fragments: [], cells: [], letters: [], width: 0 });
      const row = byTop.get(top);
      row.fragments.push(fragment);
      plan.widths.push(rect.width);
      for (const letter of letterRects(wordEl)) {
        row.cells.push({ x: letter.left - origin.left, f: fragment });
        row.letters.push(letter.text);
        row.width = Math.max(row.width, letter.left - origin.left + letter.width);
      }
    });
    const tops = [...byTop.keys()].sort((a, b) => a - b);
    plan.rows = tops.map((top) => byTop.get(top).fragments);
    plan.cells = tops.map((top) => byTop.get(top).cells);
    plan.letters = tops.map((top) => byTop.get(top).letters);
    plan.tops = tops;
    plan.widthsByRow = tops.map((top) => byTop.get(top).width);
    // The row's transform is placed again on the next frame.
    line.row.$style.transform = null;
    // The letter boxes are added a few per frame from here.
    line.sung.replaceChildren();
    line.sungRows = plan.tops.map((top) => {
      const container = el('div', 'np-sung-row');
      container.style.top = `${top}px`;
      line.sung.append(container);
      return { container, letters: [] };
    });
    line.building = { row: 0, cell: 0 };
  };

  /* One letter's box, built the way the app's `risen_row` builds one: a halo,
     the letter itself, the fully lit copy and the swept copy clipped at the
     fill's front. */
  const letterBox = (glyph, bleed, container) => {
    const holder = el('span', 'np-letter');
    holder.style.top = `${-bleed}px`;
    holder.style.bottom = `${-bleed}px`;
    const copy = (className) => {
      const span = el('span', `np-glyph ${className}`.trim());
      span.textContent = glyph;
      span.style.top = `${bleed}px`;
      holder.append(span);
      return span;
    };
    const halo = copy('np-halo');
    const plain = copy('');
    const full = copy('np-full');
    const sweep = el('span', 'np-sweep');
    const swept = copy('');
    sweep.append(swept);
    holder.append(sweep);
    container.append(holder);
    return { holder, halo, plain, full, sweep, swept, mask: '' };
  };

  /* Adds up to `count` letter boxes of a verse being built. Returns true once
     the verse is complete. */
  const growLine = (line, count) => {
    const bleed = state.verse * SLICE_BLEED;
    while (count > 0 && line.building) {
      const { row, cell } = line.building;
      const glyphs = line.plan.letters[row];
      if (cell >= glyphs.length) {
        line.building = row + 1 < line.plan.rows.length ? { row: row + 1, cell: 0 } : null;
        continue;
      }
      line.sungRows[row].letters.push(letterBox(glyphs[cell], bleed, line.sungRows[row].container));
      line.building.cell += 1;
      count -= 1;
    }
    if (line.building) return false;
    line.built = true;
    return true;
  };

  /* A verse far from the one being sung shows its plain text only, so a long
     song keeps a small number of letter boxes in the page. */
  const dropLine = (line) => {
    if (!line.built && !line.building) return;
    line.sung.replaceChildren();
    line.sungRows = [];
    line.building = null;
    line.built = false;
    line.primed = false;
    Object.assign(line.plan, { widths: [], rows: [], cells: [], letters: [], tops: [], widthsByRow: [] });
    line.base.style.color = '';
    line.sung.style.display = '';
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

  const lettersIn = (word) => Math.max([...word.text.trim()].length, 1);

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

  const rising = (start, end, at) => {
    const held = end - start;
    const span = Math.max(held, RISE_LEAST);
    const progress = progressBetween(start, start + span, at);
    return 1 - (1 - progress) * (1 - progress);
  };

  const glowing = (start, end, held, at) => {
    const weight = clamp((held - GLOW_SHORT) / (GLOW_LONG - GLOW_SHORT), 0, 1);
    if (weight <= 0 || at < start) return 0;
    const sung = end - start;
    const fadeBy = Math.min(sung / 3, GLOW_FADE);
    const gone = easeInOut(progressBetween(end, end + fadeBy, at));
    const longer = easeInOut(clamp((held - GLOW_LONG) / (GLOW_LONGEST - GLOW_LONG), 0, 1));
    const swell = easeInOut(progressBetween(start, start + sung / 2, at));
    return (GLOW * weight + (GLOW_MOST - GLOW) * longer * swell) * (1 - gone);
  };

  const swelling = (start, end, held, at, letter, letters) => {
    const weight = easeInOut(clamp((held - SWELL_SHORT) / (SWELL_LONG - SWELL_SHORT), 0, 1));
    if (weight <= 0) return 0;
    const sung = end - start;
    const along = letter / Math.max(letters, 1);
    const from = start + sung * (SWELL_SPREAD * along);
    const grow = easeInOut(progressBetween(from, from + sung * SWELL_GROW, at));
    const settleFrom = end + SWELL_WAVE * along;
    const settle = easeInOut(progressBetween(settleFrom, settleFrom + SWELL_SETTLE, at));
    return SWELL * weight * grow * (1 - settle);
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

  /* How far the fill has reached across one row at `position`. */
  const revealed = (line, index, position, fadeBy) => {
    const widths = line.plan.widths;
    const keys = [];
    const key = (at, reach) => {
      const last = keys[keys.length - 1];
      if (last && at <= last[0]) last[1] = Math.max(last[1], reach);
      else keys.push([at, Math.max(reach, last ? last[1] : 0)]);
    };
    let offset = 0;
    for (const word of line.plan.rows[index]) {
      const from = offset;
      offset += widths[word] || 0;
      const window = line.windows[word];
      if (!window) continue;
      const [begin, end] = window;
      const span = Math.max(end - Math.min(begin, end), 0);
      key(begin, from);
      key(begin + span, offset);
    }
    const front = monotone(keys, position);
    const reach = offset > 0 ? front * ((offset + fadeBy) / offset) : 0;
    return { shown: reach > 0, width: reach, share: 1, soft: fadeBy, timed: front, rowWidth: offset };
  };

  const updateSung = () => {
    const position = state.position;
    paintSung(song.lines.map((line) => [line, primaryKaraokeVisible(line, position)]), position);
  };

  /* Paints the karaoke of the given verses, each with whether it shows. */
  const paintSung = (verses, position) => {
    state.rise = letterRise();
    const bleed = state.verse * SLICE_BLEED;
    const size = state.letterSize;
    verses.forEach(([line, visible]) => {
      if (!line.built) return;
      // The letters stand in for the base text while they are drawn, the way
      // `risen_row` keeps an invisible copy only for the row's layout.
      line.base.style.color = visible ? 'transparent' : '';
      line.sung.style.display = visible ? '' : 'none';
      if (!visible) return;
      // The lit copies fade out once the line is left behind; the letters
      // themselves stay in the line's own shade.
      const fadeOut = 1 - primaryKaraokeFade(line, position);
      line.plan.rows.forEach((_, index) => {
        const row = line.sungRows[index];
        const reveal = revealed(line, index, position, state.soft);
        const marks = marksOf(line, index, reveal);
        row.letters.forEach((letter, cell) => {
          const mark = marks[cell];
          if (!mark) return;
          // A swollen letter is drawn at the size it has grown to rather than
          // scaled, and its box is the letter's own box at that size.
          const drawn = mark.grown > 0
            ? (Math.round((size * (1 + mark.grown)) / SIZE_STEP) * SIZE_STEP) / size
            : 1;
          const width = mark.end - mark.start;
          const reached = reveal.width - mark.start;
          const glow = reveal.shown && width > 0
            ? mark.glow * easeInOut(clamp((reveal.timed - mark.start) / width, 0, 1))
            : 0;
          const lit = [250, 250, 250, fadeOut * (1 - GLOW_SEE * Math.min(glow / GLOW_MOST, 1))];
          const near = mark.anchor + (mark.start - mark.anchor) * (1 + mark.grown);
          const lift = state.rise * mark.share + size * BASELINE * (drawn - 1);
          const inner = bleed * drawn;
          const full = reveal.shown && reached - reveal.soft >= width + bleed;
          const partly = reveal.shown && !full && reached > -bleed;

          style(letter.holder, 'left', `${near}px`);
          style(letter.holder, 'width', `${(width + bleed * 2) * drawn}px`);
          style(letter.holder, 'transform', lift > 0 ? `translateY(${-lift}px)` : '');
          for (const glyph of [letter.halo, letter.plain, letter.full, letter.swept]) {
            style(glyph, 'left', `${inner}px`);
            style(glyph, 'fontSize', `${size * drawn}px`);
          }
          style(letter.halo, 'display', glow > 0 ? '' : 'none');
          if (glow > 0) {
            const blur = Math.max(state.verse * GLOW_BLUR, GLOW_BLUR_LEAST) * drawn;
            letter.halo.style.textShadow = `0 0 ${blur}px rgba(250, 250, 250, ${glow * fadeOut})`;
          }
          style(letter.full, 'display', full ? '' : 'none');
          if (full) letter.full.style.color = css(lit);
          style(letter.sweep, 'display', partly ? '' : 'none');
          if (partly) {
            style(letter.sweep, 'width', `${(reached + bleed) * drawn}px`);
            const mask = `linear-gradient(to right, #000 calc(100% - ${reveal.soft * drawn}px), transparent 100%)`;
            if (letter.mask !== mask) {
              letter.mask = mask;
              letter.sweep.style.maskImage = mask;
              letter.sweep.style.webkitMaskImage = mask;
            }
            letter.swept.style.color = css(lit);
          }
        });
      });
    });
  };

  const letterRise = () =>
    Math.max(Math.round(state.verse * LETTER_RISE * (window.devicePixelRatio || 1)), 1) / (window.devicePixelRatio || 1);

  // risen_row's marks: every letter's place and how it moves at `position`.
  // Each word is one span of the line, so each word is one syllable.
  const marksOf = (line, index, reveal) => {
    const cells = line.plan.cells[index];
    const moments = line.moments;
    const spanOf = (word) => {
      const start = moments[word]?.[0];
      const end = moments[word]?.[1];
      return start === undefined || end === undefined ? null : [start, end, end - start];
    };
    const riseOf = (word) => {
      const span = spanOf(word);
      return span ? rising(span[0], span[1], state.position) : 0;
    };
    const glowOf = (word) => {
      const span = spanOf(word);
      return span ? glowing(span[0], span[1], span[2], state.position) : 0;
    };
    const swells = (word) => {
      const span = spanOf(word);
      return span ? span[2] > SWELL_SHORT : false;
    };
    const swellOf = (word, letter, letters) => {
      const span = spanOf(word);
      return span ? swelling(span[0], span[1], span[2], state.position, letter, letters) : 0;
    };

    const marks = [];
    let at = 0;
    while (at < cells.length) {
      const word = cells[at].f;
      let count = 1;
      while (at + count < cells.length && cells[at + count].f === word) count++;
      const end = at + count;
      const from = cells[at].x;
      const reach = cells[end] ? cells[end].x : reveal.rowWidth;
      const anchor = end >= cells.length ? from : (from + reach) / 2;
      const share = moving() ? Math.round(riseOf(word) * riseSteps()) / riseSteps() : 0;
      const big = swells(word);
      const glow = glowOf(word);
      const room = end >= cells.length
        ? 1
        : Math.min((SWELL_ROOM * 2 * state.letterSize) / Math.max(reach - from, 1) / SWELL, 1);
      for (let cell = at; cell < end; cell++) {
        marks.push({
          start: cells[cell].x,
          end: cells[cell + 1] ? cells[cell + 1].x : reveal.rowWidth,
          anchor,
          share,
          glow,
          grown: big ? room * swellOf(word, cell - at, count) : 0,
        });
      }
      at = end;
    }
    return marks;
  };

  const moving = () => state.rise > 0;
  const riseSteps = () =>
    Math.max(Math.ceil((state.rise * (window.devicePixelRatio || 1)) / RISE_STEP), 1);

  const primaryKaraokeVisible = (line, position) => {
    if (state.active === line.index) return true;
    return position >= line.start && position < line.end + karaokeTail();
  };

  /* How long a sung line keeps its lit copy after it ends. */
  const karaokeTail = () => Math.max(PACE_LAG + SWELL_SETTLE + SWELL_WAVE, CONTROL);

  const primaryKaraokeFade = (line, position) => {
    if (state.active === line.index) return 0;
    return progressBetween(line.end, line.end + CONTROL, position);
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
    state.pace = paceLimit();
    song.lines.forEach((line) => {
      const windows = line.words.map((_, index) => karaokeWindow(line.start, line.words, index));
      line.windows = pacedWindows(windows, line.words, state.pace);
      line.moments = line.windows;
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
      // The verse grows by a transform, so its letters are never placed again.
      // Rows at rest are not written to: a long song has many of them.
      line.grow = 1 + growth * grow;
      style(line.row, 'color', css(colour));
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
        lane.el.classList.toggle('np-lit', lit);
      });
    });
  };

  // ---------- the instrumental rows ----------

  const updateBreaks = () => {
    const quiet = [250, 250, 250, QUIET * AHEAD];
    const lit = [250, 250, 250, 1];
    const past = css([250, 250, 250, QUIET * PAST]);
    song.breaks.forEach((brk) => {
      const progress = progressBetween(brk.start, brk.end, state.position);
      brk.icons.forEach((icon, index) => {
        icon.style.color = state.position >= brk.end
          ? past
          : css(mix(quiet, lit, clamp(progress * 3 - index, 0, 1)));
      });
    });
  };

  // ---------- haze ----------

  const updateHaze = (force) => {
    const top = sheet.scrollTop;
    if (!force && top === state.lastHaze) return;
    state.lastHaze = top;
    const view = sheet.clientHeight;
    /* Lyrics without times are a plain list: nothing in them is out of reach. */
    const clear = !song.timed;
    song.lines.forEach((line) => haze(line.row, top, view, clear || state.active === line.index, line.row));
    song.breaks.forEach((brk) => haze(brk.el, top, view, state.breaking === brk, brk.row));
  };

  /* Verses away from the pin soften and dim. Rows out of sight carry no filter
     and are marked so, which also keeps them from lagging behind the sheet:
     the compositor then has only the visible verses to blur and to move. */
  const haze = (element, scrollTop, view, active, moved) => {
    const top = element.offsetTop - scrollTop;
    moved.near = top >= -state.lineHeight * 3 && top < view;
    if (!moved.near) {
      style(element, 'filter', '');
      style(element, 'opacity', '');
      return;
    }
    let softness = 0;
    if (!active) {
      const travel = top - view * PIN;
      const reach = travel >= 0 ? view * (1 - PIN) : view * PIN;
      const along = clamp(travel / Math.max(reach, 1), -1, 1);
      softness = Math.abs(along) ** HAZE;
    }
    const blur = state.verse * BLUR * softness;
    const stepped = HAZE_STEP * Math.round(blur / HAZE_STEP);
    style(element, 'filter', stepped > HAZE_LEAST ? `blur(${stepped}px)` : '');
    // Opacity moves in steps of a hundredth, so a row scrolling past is not
    // rewritten on every frame for a change no one can see.
    style(element, 'opacity', Math.round((1 - VEIL * softness) * 100) / 100);
  };

  // ---------- following ----------

  const maxScroll = () => Math.max(sheet.scrollHeight - sheet.clientHeight, 0);

  const pinNow = () => {
    const focus = focusElement();
    if (!focus) return;
    sheet.scrollTop = clamp(focus.offsetTop - state.pin, 0, maxScroll());
    state.follow = { position: sheet.scrollTop, velocity: 0 };
    state.seen = sheet.scrollTop;
  };

  const repin = () => {
    clearTimeout(state.idle);
    state.pinned = true;
    state.follow = { position: sheet.scrollTop, velocity: 0 };
    state.seen = sheet.scrollTop;
    follow.classList.remove('np-shown');
  };

  /* Scrolling the sheet by hand lets it go; the song is followed again after a
     while without a touch, or at once from the follow button. */
  const unpin = () => {
    clearTimeout(state.idle);
    if (state.pinned) {
      state.pinned = false;
      follow.classList.add('np-shown');
    }
    state.idle = setTimeout(repin, SETTLE * 1000);
  };

  const followStep = (dt) => {
    const focus = song.timed ? focusElement() : null;
    let step = 0;
    if (!focus || !state.pinned) {
      state.seen = sheet.scrollTop;
      state.flying = false;
      state.follow = { position: sheet.scrollTop, velocity: 0 };
    } else {
      const target = clamp(focus.offsetTop - state.pin, 0, maxScroll());
      const before = sheet.scrollTop;
      state.follow = LYRICS_SCROLL.step(state.follow, target, dt);
      sheet.scrollTop = state.follow.position;
      const after = sheet.scrollTop;
      step = after - state.seen;
      state.seen = after;
      state.flying = !LYRICS_SCROLL.settled(state.follow, target, 0.001);
      state.flew = target >= before;
    }
    lagRows(step, dt);
  };

  /* Each row in sight lags behind the moving sheet on a spring of its own,
     staggered down the viewport, which is the settle the app draws. A row out
     of sight drops its lag at once: it cannot be seen. */
  const lagRows = (step, dt) => {
    const view = sheet.clientHeight;
    const beat = Math.min(dt, LAG_STALL);
    const moving = state.flying ? step : 0;
    song.lines.forEach((line) => place(lagging(line, moving, beat, view)));
    song.breaks.forEach((brk) => place(lagging(brk, moving, beat, view)));
  };

  const lagging = (row, step, beat, view) => {
    if (!row.row.near) {
      row.drift = null;
      return row;
    }
    if (step === 0 && !row.drift) return row;
    const lean = state.flew ? clamp(row.row.offsetTop / view, 0, 1) : 1 - clamp(row.row.offsetTop / view, 0, 1);
    const most = Math.min(state.verse * LAG, view * LAG_SHARE);
    const held = row.drift || { position: 0, velocity: 0 };
    const spring = lagSpring(lean);
    row.drift = spring.step(
      { position: clamp(held.position - step * LAG_TRAIL * lean, -most, most), velocity: held.velocity },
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

  // ---------- the window of built verses ----------

  const inWindow = (index) => {
    const at = state.active ?? -1;
    return index < at ? at - index <= WINDOW_BEHIND : index - at <= WINDOW_AHEAD;
  };

  /* Keeps the verses around the one being sung ready. The verse being sung is
     always completed at once. The others are prepared one small step per calm
     frame, so no frame carries a whole verse: first a verse already being
     built, then the nearest one still missing, then the letters of a finished
     one, which are placed before their verse ever shows them. */
  const pump = () => {
    if (!song.timed) return;
    const at = state.active ?? -1;
    const current = song.lines[at];
    if (current && !current.built) {
      if (!current.building) measureLine(current);
      growLine(current, Infinity);
      primeLine(current);
    } else if (calm()) {
      const pending = song.lines.findIndex((line, index) => line.building && inWindow(index));
      if (pending !== -1) {
        growLine(song.lines[pending], LETTERS_PER_FRAME);
      } else {
        const next = nearestMissing(at);
        if (next) {
          measureLine(next);
          growLine(next, LETTERS_PER_FRAME);
        } else {
          const fresh = song.lines.find((line, index) => line.built && !line.primed && inWindow(index));
          if (fresh) primeLine(fresh);
        }
      }
    }
    song.lines.forEach((line, index) => {
      if (!inWindow(index)) dropLine(line);
    });
  };

  /* The sheet has settled and no verse is growing into the lead. */
  const calm = () =>
    !state.flying && !(state.active !== null && state.active !== undefined && state.now - state.arrivedAt < BASE);

  /* The verse in the window, closest to the one being sung, that has not been started. */
  const nearestMissing = (at) => {
    for (let distance = 1; distance <= Math.max(WINDOW_AHEAD, WINDOW_BEHIND); distance++) {
      for (const [index, reach] of [[at + distance, WINDOW_AHEAD], [at - distance, WINDOW_BEHIND]]) {
        const line = song.lines[index];
        if (index >= 0 && distance <= reach && line && !line.built && !line.building) return line;
      }
    }
    return null;
  };

  /* Places a finished verse's letters once, as if its first moment had come, so
     the frame where it starts to sing has nothing left to place. */
  const primeLine = (line) => {
    paintSung([[line, true]], line.start);
    line.base.style.color = '';
    line.sung.style.display = 'none';
    line.primed = true;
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

  /* The cover gives the ambient field its hues. A cover that fails, or none at
     all, leaves the fallback colours. */
  const setArt = (url) => {
    if (url === artKey) return;
    artKey = url;
    art.replaceChildren();
    if (!url) {
      ambient?.setTint(null, null);
      return;
    }
    const image = new Image();
    image.alt = '';
    image.decoding = 'async';
    image.className = 'np-cover';
    image.addEventListener('load', () => {
      image.classList.add('np-on');
      const palette = paletteOf(image);
      ambient?.setTint(palette?.tint, palette?.second);
    }, { once: true });
    image.addEventListener('error', () => image.remove(), { once: true });
    image.src = url;
    art.append(image);
  };

  const setLyrics = (lyrics, duration) => {
    lyricsSeen = lyrics;
    song = lyrics ? songOf(lyrics, duration) : { timed: false, lines: [], breaks: [], end: duration || 0 };
    vacancy.hidden = !song.wordless;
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
    style(fill, 'width', duration ? `${(clamp(at / duration, 0, 1) * 100).toFixed(2)}%` : '');
  };

  const update = () => {
    if (song.timed) {
      const brk = activeBreakAt(state.position);
      const active = brk ? null : activeLineAt(state.position);
      const changed = active !== state.active || brk !== state.breaking;
      if (active !== state.active) {
        if (state.active !== null && state.active !== undefined) {
          state.departing = state.active;
          state.departedAt = state.now;
        }
        if (active !== null) state.arrivedAt = state.now;
        state.active = active;
      }
      if (brk !== state.breaking) state.breaking = brk;
      // The verse that just started singing sheds its blur at once, whether or
      // not the sheet is scrolling.
      if (changed) updateHaze(true);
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
      if (player.playing && !reducedMotion.matches) {
        state.drift += dt;
        ambient?.draw(state.drift);
      }
    }
    update();
    followStep(Math.min(dt, 0.064));
    pump();
    raf = requestAnimationFrame(frame);
  };

  // ---------- outside ----------

  /* Called for every player update. Lyrics can arrive after the song has started. */
  const setPlayer = (player) => {
    if (!player) {
      if (!trackKey) return;
      trackKey = '';
      lyricsSeen = undefined;
      setMeta(null);
      setArt(null);
      setLyrics(null, 0);
      return;
    }
    const key = [player.source, player.id, player.title, player.artist, player.album].join('\u0000');
    if (key !== trackKey) {
      trackKey = key;
      lyricsSeen = undefined;
      setMeta(player);
      setArt(player.artUrl ?? null);
    }
    if (player.lyrics !== lyricsSeen) setLyrics(player.lyrics, player.duration);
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
    ambient?.draw(state.drift);
    raf = requestAnimationFrame(frame);
  };

  const relayout = () => {
    if (laidOut) layout();
  };
  window.addEventListener('resize', relayout);
  /* Letters are placed from the text metrics, so they are placed again once
     the font is in. */
  document.fonts?.ready.then(relayout);

  follow.addEventListener('click', repin);
  sheet.addEventListener('wheel', unpin, { passive: true });
  sheet.addEventListener('touchmove', unpin, { passive: true });
  sheet.addEventListener('scroll', () => updateHaze(false));

  return { setPlayer, setActive };
}

export { createNowPlaying };
