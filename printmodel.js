/* The running print in 3D, drawn from the lines the nozzle lays down: solid up to the current
   layer, faint above it. The format is described in server/src/toolpath.js. */

const MAGIC = 0x31504c53;
const HEADER_BYTES = 36;
const LINE_BYTES = 12;
const TURN_MS = 48_000;
const TILT = .56;
const START_ANGLE = -.6;
/* Sparse infill is open, so the inner lines of a few layers show through it. */
const INNER_LAYERS = 8;
/* Drawing at most this often leaves a 90 Hz tablet every second refresh, evenly. */
const FRAME_MS = 15;
/* A tablet cannot turn more lines than this smoothly, so a denser print stands still. */
const MAX_TURNING = 40_000;

/* How much larger the near side is drawn. */
const DEPTH = .16;

const VERTEX = `#version 300 es
precision highp float;
#define DEPTH ${DEPTH}
layout(location = 0) in vec3 corner;
layout(location = 1) in vec3 facing;
layout(location = 2) in vec4 line;
layout(location = 3) in float top;
layout(location = 4) in vec2 size;
uniform vec3 center;
uniform vec2 turn;
uniform vec2 tilt;
uniform vec2 scale;
uniform float reach;
uniform float lift;
uniform float currentTop;
out vec3 normal;
out float rise;
out float fresh;
void main() {
  vec2 from = line.xy * .01;
  vec2 to = line.zw * .01;
  vec2 along = to - from;
  float span = length(along);
  along = span > 0. ? along / span : vec2(1., 0.);
  vec2 across = vec2(-along.y, along.x);
  /* The viewer is on the side of negative y, once the part is turned. */
  mat2 turned = mat2(turn.x, turn.y, -turn.y, turn.x);
  float side = facing.y > .5 && (turned * across).y > 0. ? -1. : 1.;
  float tail = facing.x > .5 && (turned * along).y > 0. ? 0. : corner.x;
  /* The ends run on a little, so that lines close at corners. */
  vec2 flat2 = mix(from, to, tail) + along * (tail * 2. - 1.) * size.x * .0035 + across * corner.y * side * size.x * .005;
  vec3 point = vec3(flat2, (top - size.y * (1. - corner.z)) * .01) - center;
  vec3 out3 = vec3(along * facing.x * (tail * 2. - 1.) + across * facing.y * side, facing.z);
  point.xy = turned * point.xy;
  out3.xy = turned * out3.xy;
  float up = point.z * tilt.x + point.y * tilt.y;
  float away = point.y * tilt.x - point.z * tilt.y;
  float depth = 1. + away / reach * DEPTH;
  gl_Position = vec4(point.x * scale.x, up * scale.y + lift * depth, away / reach * .5, depth);
  normal = out3;
  rise = corner.z;
  fresh = step(currentTop - .5, top);
}`;

const FRAGMENT = `#version 300 es
precision mediump float;
in vec3 normal;
in float rise;
in float fresh;
uniform vec3 color;
uniform vec3 freshColor;
uniform float alpha;
out vec4 result;
void main() {
  vec3 facing = normalize(normal);
  float light = facing.z > .5 ? 1. : .5 + .3 * max(0., dot(facing, vec3(-.55, -.83, 0.)));
  /* Layer lines, faded out where a layer is thinner than a pixel. */
  float fine = clamp(1.5 - fwidth(rise) * 5., 0., 1.);
  if (facing.z < .5) light *= 1. - fine * .3 * (1. - smoothstep(0., .35, rise));
  vec3 lit = mix(color, freshColor, fresh * alpha) * light;
  result = vec4(lit * alpha, alpha);
}`;

/* The top of a box, one long side and one end, as corner and facing. The shader turns the side
   and the end to the viewer, since the other two and the bottom are never seen. */
function boxVertices() {
  const faces = [
    [[0, -1, 1], [1, -1, 1], [1, 1, 1], [0, 1, 1], [0, 0, 1]],
    [[0, 1, 0], [1, 1, 0], [1, 1, 1], [0, 1, 1], [0, 1, 0]],
    [[1, -1, 0], [1, 1, 0], [1, 1, 1], [1, -1, 1], [1, 0, 0]],
  ];
  return new Float32Array(faces.flatMap((face) => [0, 1, 2, 0, 2, 3].flatMap((index) => [...face[index], ...face[4]])));
}
const BOX_VERTICES = 18;

export function parseShape(buffer) {
  const head = new DataView(buffer);
  if (buffer.byteLength < HEADER_BYTES || head.getUint32(0, true) !== MAGIC) throw new Error('unknown print shape');
  const [layers, shell, inner] = [4, 8, 12].map((at) => head.getUint32(at, true));
  const [minX, minY, maxX, maxY, maxZ] = [16, 20, 24, 28, 32].map((at) => head.getFloat32(at, true));
  const start = HEADER_BYTES + layers * 8;
  if (buffer.byteLength !== start + (shell + inner) * LINE_BYTES) throw new Error('incomplete print shape');
  const words = new Int16Array(buffer, start);
  let radius = 1;
  for (let at = 0; at < shell * LINE_BYTES / 2; at += LINE_BYTES / 2) {
    for (const end of [0, 2]) {
      radius = Math.max(radius, Math.hypot(words[at + end] / 100 - (minX + maxX) / 2, words[at + end + 1] / 100 - (minY + maxY) / 2));
    }
  }
  return {
    radius,
    layers,
    shell,
    inner,
    box: { minX, minY, maxX, maxY, maxZ },
    shellEnds: new Uint32Array(buffer, HEADER_BYTES, layers),
    innerEnds: new Uint32Array(buffer, HEADER_BYTES + layers * 4, layers),
    lines: new Uint8Array(buffer, start),
  };
}

export function createPrintModel(canvas, { onReady = () => {}, still = () => false } = {}) {
  let gl = null;
  let uniforms = null;
  let vertices = null;
  let lineBuffer = null;
  let shape = null;
  let url = null;
  let layer = 0;
  let active = false;
  let frame = 0;
  let angle = START_ANGLE;
  let lastAt = 0;
  let retry = null;
  let colors = null;
  let unsupported = false;
  let drawn = 0;

  function compile(type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(shader));
    return shader;
  }

  function setUp() {
    gl ??= canvas.getContext('webgl2', { alpha: true, antialias: true, powerPreference: 'low-power' });
    if (!gl) throw new Error('WebGL 2 is not available');
    const program = gl.createProgram();
    gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    uniforms = Object.fromEntries(['center', 'turn', 'tilt', 'scale', 'reach', 'lift', 'currentTop', 'color', 'freshColor', 'alpha']
      .map((name) => [name, gl.getUniformLocation(program, name)]));
    vertices = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
    gl.bufferData(gl.ARRAY_BUFFER, boxVertices(), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
    [2, 3, 4].forEach((slot) => {
      gl.enableVertexAttribArray(slot);
      gl.vertexAttribDivisor(slot, 1);
    });
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    const style = getComputedStyle(document.documentElement);
    const rgb = (name) => {
      const value = parseInt(style.getPropertyValue(name).trim().slice(1), 16);
      return [value >> 16, value >> 8 & 255, value & 255].map((part) => part / 255);
    };
    colors = { done: rgb('--md-primary'), fresh: rgb('--md-on-primary-container') };
  }

  function upload() {
    if (lineBuffer) gl.deleteBuffer(lineBuffer);
    lineBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, lineBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, shape.lines, gl.STATIC_DRAW);
  }

  function drawLines(first, end) {
    if (end <= first) return;
    drawn += end - first;
    const at = first * LINE_BYTES;
    gl.vertexAttribPointer(2, 4, gl.SHORT, false, LINE_BYTES, at);
    gl.vertexAttribPointer(3, 1, gl.UNSIGNED_SHORT, false, LINE_BYTES, at + 8);
    gl.vertexAttribPointer(4, 2, gl.UNSIGNED_BYTE, false, LINE_BYTES, at + 10);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, BOX_VERTICES, end - first);
  }

  /* The top of a layer in 0.01 mm, read from its last line. */
  function topOf(index) {
    const end = shape.shellEnds[index];
    if (!end) return 0;
    const at = (end - 1) * LINE_BYTES + 8;
    return shape.lines[at] | shape.lines[at + 1] << 8;
  }

  function draw() {
    const width = Math.round(canvas.clientWidth * devicePixelRatio);
    const height = Math.round(canvas.clientHeight * devicePixelRatio);
    if (!width || !height) return;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const { minX, minY, maxX, maxY, maxZ } = shape.box;
    const { radius } = shape;
    const reach = Math.hypot(radius, maxZ / 2);
    /* The part turns inside a cylinder. The fit takes the highest and lowest its rims reach on screen. */
    const rims = [-1, 1].flatMap((near) => [-1, 1].map((high) => {
      const y = near * radius;
      const z = high * maxZ / 2;
      return (z * Math.cos(TILT) + y * Math.sin(TILT)) / (1 + (y * Math.cos(TILT) - z * Math.sin(TILT)) / reach * DEPTH);
    }));
    const highest = Math.max(...rims);
    const lowest = Math.min(...rims);
    const zoom = Math.min(width / 2 / radius * (1 - DEPTH), height / (highest - lowest)) * .98;
    const current = Math.min(layer, shape.layers) - 1;

    drawn = 0;
    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.uniform3f(uniforms.center, (minX + maxX) / 2, (minY + maxY) / 2, maxZ / 2);
    gl.uniform2f(uniforms.turn, Math.cos(angle), Math.sin(angle));
    gl.uniform2f(uniforms.tilt, Math.cos(TILT), Math.sin(TILT));
    gl.uniform2f(uniforms.scale, zoom / (width / 2), zoom / (height / 2));
    gl.uniform1f(uniforms.reach, reach);
    gl.uniform1f(uniforms.lift, -(highest + lowest) / 2 * zoom / (height / 2));
    gl.uniform3fv(uniforms.color, colors.done);
    gl.uniform3fv(uniforms.freshColor, colors.fresh);

    const done = current < 0 ? 0 : shape.shellEnds[current];
    gl.disable(gl.BLEND);
    gl.uniform1f(uniforms.alpha, 1);
    gl.uniform1f(uniforms.currentTop, current < 0 ? 1e9 : topOf(current));
    drawLines(0, done);
    if (current >= 0) {
      const from = current - INNER_LAYERS < 0 ? 0 : shape.innerEnds[current - INNER_LAYERS];
      drawLines(shape.shell + from, shape.shell + shape.innerEnds[current]);
    }
    /* The rest goes to the depth buffer first, so that it is one even veil. */
    gl.uniform1f(uniforms.currentTop, 1e9);
    gl.uniform1f(uniforms.alpha, .17);
    gl.enable(gl.BLEND);
    gl.colorMask(false, false, false, false);
    drawLines(done, shape.shell);
    gl.colorMask(true, true, true, true);
    drawLines(done, shape.shell);
  }

  function tick(now) {
    frame = 0;
    if (!active || !shape || gl.isContextLost()) return;
    if (!lastAt || now - lastAt >= FRAME_MS) {
      angle += Math.min(100, lastAt ? now - lastAt : 0) / TURN_MS * 2 * Math.PI;
      lastAt = now;
      draw();
    }
    if (!still() && drawn <= MAX_TURNING) frame = requestAnimationFrame(tick);
  }

  function wake() {
    if (frame || !active || !shape) return;
    lastAt = 0;
    frame = requestAnimationFrame(tick);
  }

  async function load(wanted) {
    try {
      const response = await fetch(wanted, { signal: AbortSignal.timeout(30_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const next = parseShape(await response.arrayBuffer());
      if (wanted !== url) return;
      if (!uniforms) {
        unsupported = true;
        setUp();
        unsupported = false;
      }
      shape = next;
      upload();
      angle = START_ANGLE;
      onReady(true);
      wake();
    } catch (error) {
      console.warn(`Print shape unavailable: ${error.message}`);
      if (wanted === url && !unsupported) retry = setTimeout(() => load(wanted), 30_000);
    }
  }

  canvas.addEventListener('webglcontextlost', (event) => event.preventDefault());
  canvas.addEventListener('webglcontextrestored', () => {
    if (!shape) return;
    lineBuffer = null;
    setUp();
    upload();
    wake();
  });
  new ResizeObserver(wake).observe(canvas);

  return {
    set(nextUrl, nextLayer) {
      layer = nextLayer;
      if (nextUrl !== url) {
        url = nextUrl;
        clearTimeout(retry);
        shape = null;
        onReady(false);
        if (url && !unsupported) load(url);
      }
      wake();
    },
    setActive(on) {
      active = on;
      if (on) wake();
      else {
        cancelAnimationFrame(frame);
        frame = 0;
      }
    },
  };
}
