'use strict';
import http from 'node:http';
import crypto from 'node:crypto';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

class WsConn {
  constructor(socket) {
    this.socket = socket;
    this.buf = Buffer.alloc(0);
    this.handlers = {};
    socket.on('data', (d) => this._onData(d));
    socket.on('close', () => this._emit('close'));
    socket.on('error', () => {});
  }
  on(ev, fn) { (this.handlers[ev] = this.handlers[ev] || []).push(fn); return this; }
  _emit(ev, arg) { for (const f of this.handlers[ev] || []) f(arg); }
  _onData(d) {
    this.buf = Buffer.concat([this.buf, d]);
    for (;;) {
      const f = this._parse();
      if (!f) break;
      if (f.opcode === 0x8) { this.socket.end(this._frame(0x8, f.payload)); this._emit('close'); }
      else if (f.opcode === 0x9) this.socket.write(this._frame(0xA, f.payload));
      else if (f.opcode === 0x1) this._emit('message', f.payload.toString());
    }
  }
  _parse() {
    const b = this.buf;
    if (b.length < 2) return null;
    const opcode = b[0] & 0x0f;
    const masked = (b[1] & 0x80) !== 0;
    let len = b[1] & 0x7f; let off = 2;
    if (len === 126) { if (b.length < 4) return null; len = b.readUInt16BE(2); off = 4; }
    else if (len === 127) { if (b.length < 10) return null; len = Number(b.readBigUInt64BE(2)); off = 10; }
    let mask = null;
    if (masked) { if (b.length < off + 4) return null; mask = b.subarray(off, off + 4); off += 4; }
    if (b.length < off + len) return null;
    const payload = Buffer.from(b.subarray(off, off + len));
    if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
    this.buf = b.subarray(off + len);
    return { opcode, payload };
  }
  _frame(opcode, payload) {
    const len = payload.length;
    let head;
    if (len < 126) head = Buffer.from([0x80 | opcode, len]);
    else if (len < 65536) { head = Buffer.alloc(4); head[0] = 0x80 | opcode; head[1] = 126; head.writeUInt16BE(len, 2); }
    else { head = Buffer.alloc(10); head[0] = 0x80 | opcode; head[1] = 127; head.writeBigUInt64BE(BigInt(len), 2); }
    return Buffer.concat([head, payload]);
  }
  send(str) { this.socket.write(this._frame(0x1, Buffer.from(str))); }
  sendClose(code) {
    const p = Buffer.alloc(2); p.writeUInt16BE(code, 0);
    this.socket.end(this._frame(0x8, p));
  }
  close() { this.socket.destroy(); }
}

function createWsServer(onConn) {
  const server = http.createServer((req, res) => res.writeHead(404).end());
  const conns = [];
  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
    const conn = new WsConn(socket);
    conns.push(conn);
    onConn(conn, req);
  });
  return { server, conns };
}

function jsonServer(routes) {
  const bodies = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const url = new URL(req.url, 'http://x');
    const h = routes[url.pathname];
    if (!h) { res.writeHead(404).end(); return; }
    try {
      const out = await h(req, res, url, body, bodies);
      if (out !== undefined && !res.writableEnded) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(out));
      }
    } catch {
      if (!res.writableEnded) res.writeHead(500).end('err');
    }
  });
  server.bodies = bodies;
  return server;
}

function makeCtx(env, opts = {}) {
  const published = [];
  const reports = [];
  const artCalls = [];
  const playerCalls = [];
  const artIds = new Map();
  let seq = 0;
  const ctx = {
    env,
    publish(topic, value) { published.push({ topic, value }); },
    report(ok, msg) { reports.push({ ok, msg }); },
    art: {
      async fetch(url, headers) {
        artCalls.push({ url, headers });
        if (opts.artFail) throw new Error('art failed');
        if (!artIds.has(url)) artIds.set(url, 'a' + ++seq);
        return '/api/art/' + artIds.get(url);
      },
    },
    player: { setNavidrome(v) { playerCalls.push(v); } },
    intervals: opts.intervals,
  };
  ctx.published = published;
  ctx.reports = reports;
  ctx.artCalls = artCalls;
  ctx.playerCalls = playerCalls;
  return ctx;
}

function lastPub(ctx, topic) {
  const xs = ctx.published.filter((p) => p.topic === topic);
  return xs.length ? xs[xs.length - 1].value : undefined;
}

function pubCount(ctx, topic) {
  return ctx.published.filter((p) => p.topic === topic).length;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, ms = 2000, step = 20) {
  const end = Date.now() + ms;
  for (;;) {
    try { if (fn()) return true; } catch {}
    if (Date.now() > end) return false;
    await sleep(step);
  }
}

export { createWsServer, jsonServer, makeCtx, lastPub, pubCount, sleep, waitFor };
