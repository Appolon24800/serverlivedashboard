import { createHash, timingSafeEqual } from 'node:crypto';

const BODY_LIMIT = 1024 * 1024;
const ART_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

function tokensMatch(a, b) {
  const ha = createHash('sha256').update(String(a)).digest();
  const hb = createHash('sha256').update(String(b)).digest();
  return timingSafeEqual(ha, hb);
}

function str(v) {
  return typeof v === 'string' ? v : null;
}

function num(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

export function readBody(req, limit = BODY_LIMIT) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        settled = true;
        const err = new Error('payload too large');
        err.statusCode = 413;
        reject(err);
        req.pause();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

export async function handleNowPlaying(req, res, { config, art, player }) {
  const send = (code, obj) => {
    const body = JSON.stringify(obj);
    res.writeHead(code, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
    });
    res.end(body);
  };

  if (!config.companionToken) {
    send(404, { error: 'not found' });
    return;
  }
  const match = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || ''));
  if (!match || !tokensMatch(match[1].trim(), config.companionToken)) {
    send(401, { error: 'unauthorized' });
    return;
  }

  let raw;
  try {
    raw = await readBody(req);
  } catch (err) {
    send(err.statusCode === 413 ? 413 : 400, { error: err.statusCode === 413 ? 'payload too large' : 'bad request' });
    return;
  }
  let body;
  try {
    body = JSON.parse(raw.toString('utf8'));
  } catch {
    send(400, { error: 'invalid json' });
    return;
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    send(400, { error: 'invalid body' });
    return;
  }

  let artUrl = null;
  if (body.artBase64 != null) {
    const type = String(body.artType || '').trim().toLowerCase();
    if (!ART_TYPES.has(type)) {
      send(400, { error: 'unsupported art type' });
      return;
    }
    const buffer = Buffer.from(String(body.artBase64), 'base64');
    if (buffer.length === 0) {
      send(400, { error: 'invalid art' });
      return;
    }
    artUrl = art.put(buffer, type);
  }

  player.setDesktop({
    title: str(body.title),
    artist: str(body.artist),
    album: str(body.album),
    duration: num(body.duration),
    position: num(body.position),
    playing: body.playing === true,
    stopped: body.stopped === true,
    artUrl,
  });
  send(200, { ok: true });
}
