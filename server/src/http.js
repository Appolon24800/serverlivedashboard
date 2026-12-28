import { createServer } from 'node:http';
import { gunzipSync } from 'node:zlib';
import { handleNowPlaying } from './companion.js';
import { serveStatic } from './static.js';

const ART_ID = /^[a-f0-9]{16}$/;

export function createApp({ config, state, hub, art, shapes = null, player, wake = null, log = console }) {
  function corsHeaders(req) {
    const origin = req.headers.origin;
    if (!origin || !config.allowedOrigins.has(origin)) return {};
    return {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    };
  }

  function sendJson(res, status, obj, extra = {}) {
    const body = JSON.stringify(obj);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      ...extra,
    });
    res.end(body);
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;
    const cors = corsHeaders(req);

    if (req.method === 'OPTIONS') {
      res.writeHead(204, { Allow: 'GET, POST, OPTIONS', ...cors });
      res.end();
      return;
    }
    if (req.method === 'GET' && pathname === '/healthz') {
      sendJson(res, 200, { ok: true }, cors);
      return;
    }
    if (req.method === 'GET' && pathname === '/api/snapshot') {
      sendJson(res, 200, state.getSnapshot(), cors);
      return;
    }
    if (req.method === 'GET' && pathname === '/api/events') {
      if (!hub.add(res)) {
        sendJson(res, 503, { error: 'too many clients' }, cors);
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        ...cors,
      });
      res.write(': connected\n\n');
      return;
    }
    if (wake?.enabled && pathname === '/api/wake/wait' && req.method === 'GET') {
      const seen = /^[a-f0-9]{16}$/.test(url.searchParams.get('seen') ?? '') ? url.searchParams.get('seen') : '';
      const value = await wake.wait(seen, (cancel) => res.once('close', cancel));
      if (!res.destroyed) sendJson(res, 200, value, { 'Cache-Control': 'no-store' });
      return;
    }
    if (wake?.enabled && req.method === 'POST' && (pathname === '/api/wake' || pathname === '/api/wake/stop')) {
      if (!wake.authorized(req.headers.authorization)) {
        sendJson(res, 401, { error: 'unauthorized' }, cors);
        return;
      }
      sendJson(res, 200, pathname === '/api/wake' ? wake.trigger() : wake.stop(), cors);
      return;
    }
    if (req.method === 'POST' && pathname === '/api/companion/now-playing') {
      await handleNowPlaying(req, res, { config, art, player });
      return;
    }
    if (req.method === 'GET' && pathname.startsWith('/api/art/')) {
      const id = pathname.slice('/api/art/'.length);
      const entry = ART_ID.test(id) ? art.get(id) : null;
      if (!entry) {
        sendJson(res, 404, { error: 'not found' }, cors);
        return;
      }
      res.writeHead(200, {
        'Content-Type': entry.type,
        'Content-Length': entry.buffer.length,
        'Cache-Control': 'public, max-age=31536000, immutable',
        ...cors,
      });
      res.end(entry.buffer);
      return;
    }
    if (req.method === 'GET' && pathname.startsWith('/api/printer/shape/')) {
      const gzipped = shapes?.get(pathname.slice('/api/printer/shape/'.length));
      if (!gzipped) {
        sendJson(res, 404, { error: 'not found' }, cors);
        return;
      }
      const packed = /\bgzip\b/.test(req.headers['accept-encoding'] ?? '');
      const body = packed ? gzipped : gunzipSync(gzipped);
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': body.length,
        ...(packed ? { 'Content-Encoding': 'gzip' } : {}),
        'Cache-Control': 'public, max-age=31536000, immutable',
        ...cors,
        Vary: cors.Vary ? `${cors.Vary}, Accept-Encoding` : 'Accept-Encoding',
      });
      res.end(body);
      return;
    }
    if (config.staticDir) {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendJson(res, 405, { error: 'method not allowed' }, cors);
        return;
      }
      await serveStatic(res, config.staticDir, pathname, cors);
      return;
    }
    sendJson(res, 404, { error: 'not found' }, cors);
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((err) => {
      log.error('request failed:', err instanceof Error ? err.message : err);
      if (!res.headersSent) sendJson(res, 500, { error: 'internal error' });
      else res.destroy();
    });
  });

  return { server };
}
