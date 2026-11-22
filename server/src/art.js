import { createHash } from 'node:crypto';

const DEFAULT_MAX_ITEMS = 64;
const DEFAULT_MAX_BYTES = 32 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 5000;
const FETCH_MAX_BYTES = 5 * 1024 * 1024;

function isImageType(contentType) {
  return typeof contentType === 'string' && /^image\/[\w.+-]+$/i.test(contentType.trim());
}

export function createArt({ maxItems = DEFAULT_MAX_ITEMS, maxBytes = DEFAULT_MAX_BYTES } = {}) {
  const cache = new Map();
  let totalBytes = 0;

  function evict() {
    while (cache.size > 0 && (cache.size > maxItems || totalBytes > maxBytes)) {
      const [id, entry] = cache.entries().next().value;
      cache.delete(id);
      totalBytes -= entry.buffer.length;
    }
  }

  function put(buffer, contentType) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0 || !isImageType(contentType)) return null;
    const type = contentType.trim().toLowerCase();
    const id = createHash('sha256').update(buffer).digest('hex').slice(0, 16);
    const existing = cache.get(id);
    if (existing) {
      cache.delete(id);
      cache.set(id, existing);
      existing.type = type;
      return `/api/art/${id}`;
    }
    cache.set(id, { buffer, type });
    totalBytes += buffer.length;
    evict();
    return `/api/art/${id}`;
  }

  function get(id) {
    const entry = cache.get(id);
    if (!entry) return null;
    cache.delete(id);
    cache.set(id, entry);
    return entry;
  }

  async function fetchArt(url, headers) {
    try {
      const res = await fetch(url, {
        headers,
        redirect: 'follow',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!res.ok) return null;
      const type = (res.headers.get('content-type') || '').split(';')[0].trim();
      if (!isImageType(type)) return null;
      const len = Number(res.headers.get('content-length') || 0);
      if (len > FETCH_MAX_BYTES) return null;
      const buffer = Buffer.from(await res.arrayBuffer());
      if (buffer.length === 0 || buffer.length > FETCH_MAX_BYTES) return null;
      return put(buffer, type);
    } catch {
      return null;
    }
  }

  return {
    put,
    get,
    fetch: fetchArt,
    get size() {
      return cache.size;
    },
    get bytes() {
      return totalBytes;
    },
  };
}
