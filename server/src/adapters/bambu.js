import { connect as tlsConnect } from 'node:tls';

/* Read-only print status over the printer's LAN MQTT broker. The only message sent is "report everything". */
const PORT = 8883;
const KEEPALIVE_S = 30;
const RETRY_MS = 30_000;
const SILENCE_MS = 90_000;
const ACTIVE = new Set(['PREPARE', 'RUNNING', 'PAUSE', 'FAILED']);
const SPEEDS = { 1: 'Silent', 2: 'Standard', 3: 'Sport', 4: 'Ludicrous' };

function encodeLength(length) {
  const bytes = [];
  let rest = length;
  do {
    let byte = rest % 128;
    rest = Math.floor(rest / 128);
    if (rest > 0) byte |= 128;
    bytes.push(byte);
  } while (rest > 0);
  return Buffer.from(bytes);
}

const mqttString = (text) => {
  const body = Buffer.from(text, 'utf8');
  const size = Buffer.alloc(2);
  size.writeUInt16BE(body.length);
  return Buffer.concat([size, body]);
};
const packet = (type, body) => Buffer.concat([Buffer.from([type]), encodeLength(body.length), body]);

export function connectPacket(clientId, username, password) {
  const header = Buffer.concat([mqttString('MQTT'), Buffer.from([4, 0xc2, 0, KEEPALIVE_S])]);
  return packet(0x10, Buffer.concat([header, mqttString(clientId), mqttString(username), mqttString(password)]));
}

export function subscribePacket(topic) {
  return packet(0x82, Buffer.concat([Buffer.from([0, 1]), mqttString(topic), Buffer.from([0])]));
}

export function publishPacket(topic, payload) {
  return packet(0x30, Buffer.concat([mqttString(topic), Buffer.from(payload, 'utf8')]));
}

/* Splits a byte stream into complete MQTT packets and returns the unread remainder. */
export function readPackets(buffer) {
  const packets = [];
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    let length = 0;
    let multiplier = 1;
    let cursor = offset + 1;
    let complete = false;
    while (cursor < buffer.length && cursor < offset + 5) {
      const byte = buffer[cursor];
      cursor += 1;
      length += (byte & 127) * multiplier;
      multiplier *= 128;
      if (!(byte & 128)) {
        complete = true;
        break;
      }
    }
    if (!complete || cursor + length > buffer.length) break;
    packets.push({ type: buffer[offset] >> 4, flags: buffer[offset] & 15, body: buffer.subarray(cursor, cursor + length) });
    offset = cursor + length;
  }
  return { packets, rest: buffer.subarray(offset) };
}

export function publishPayload({ flags, body }) {
  const topicLength = body.readUInt16BE(0);
  const qos = (flags >> 1) & 3;
  return body.subarray(2 + topicLength + (qos ? 2 : 0)).toString('utf8');
}

const cleanModel = (name) => String(name || '')
  .split('/').pop()
  .replace(/\.gcode(\.3mf)?$|\.3mf$/i, '')
  .trim();

/* Reports are partial, so they are merged before being shaped for the dashboard. */
export function toPrinter(print, nowMs = Date.now()) {
  const state = print.gcode_state;
  if (!ACTIVE.has(state)) return null;
  const layer = Number(print.layer_num) || 0;
  const totalLayers = Number(print.total_layer_num) || 0;
  const minutes = Number(print.mc_remaining_time);
  const speedLevel = Number(print.spd_lvl);
  return {
    state,
    model: cleanModel(print.subtask_name || print.gcode_file) || 'Print',
    percent: Number(print.mc_percent) || 0,
    layer,
    totalLayers,
    layersLeft: Math.max(0, totalLayers - layer),
    speed: SPEEDS[speedLevel] ?? null,
    speedPercent: Number.isFinite(Number(print.spd_mag)) ? Number(print.spd_mag) : null,
    etaAt: Number.isFinite(minutes) && minutes >= 0 ? nowMs + minutes * 60_000 : null,
  };
}

export function create(ctx) {
  const env = ctx.env || {};
  const host = env.BAMBU_HOST;
  const serial = env.BAMBU_SERIAL;
  const code = env.BAMBU_ACCESS_CODE;
  const pin = env.BAMBU_TLS_SHA256 ? env.BAMBU_TLS_SHA256.replace(/:/g, '').toLowerCase() : null;
  const configured = Boolean(host && serial && code && pin);
  const connectTls = ctx.tlsConnect || tlsConnect;

  let socket = null;
  let retry = null;
  let ping = null;
  let stopped = false;
  let buffered = Buffer.alloc(0);
  let lastData = 0;
  let merged = {};
  let lastSig = null;

  function publish() {
    const value = toPrinter(merged);
    const { etaAt, ...stable } = value ?? {};
    const sig = JSON.stringify({ stable, eta: etaAt ? Math.round(etaAt / 60_000) : null });
    if (sig !== lastSig) {
      lastSig = sig;
      ctx.publish('printer', value);
    }
  }

  function drop(message) {
    clearInterval(ping);
    ping = null;
    if (socket) {
      const closing = socket;
      socket = null;
      closing.destroy();
    }
    buffered = Buffer.alloc(0);
    merged = {};
    if (lastSig !== null) {
      lastSig = null;
      ctx.publish('printer', null);
    }
    if (stopped) return;
    if (message) ctx.report(false, `printer: ${message}`);
    clearTimeout(retry);
    retry = setTimeout(open, RETRY_MS);
  }

  function handle(item) {
    if (item.type === 2) {
      if (item.body[1] !== 0) {
        drop('login refused');
        return;
      }
      socket.write(subscribePacket(`device/${serial}/report`));
    } else if (item.type === 9) {
      socket.write(publishPacket(`device/${serial}/request`, JSON.stringify({
        pushing: { sequence_id: '1', command: 'pushall', version: 1, push_target: 1 },
      })));
      ctx.report(true);
    } else if (item.type === 3) {
      let message;
      try {
        message = JSON.parse(publishPayload(item));
      } catch {
        return;
      }
      if (message.print) {
        merged = { ...merged, ...message.print };
        publish();
      }
    }
  }

  function open() {
    if (stopped || socket) return;
    const client = connectTls({ host, port: PORT, rejectUnauthorized: false, timeout: 15_000 });
    socket = client;
    client.once('secureConnect', () => {
      const fingerprint = client.getPeerCertificate()?.fingerprint256?.replace(/:/g, '').toLowerCase();
      if (fingerprint !== pin) {
        drop('certificate changed');
        return;
      }
      lastData = Date.now();
      client.setTimeout(0);
      client.write(connectPacket(`server-live-${process.pid}`, 'bblp', code));
      ping = setInterval(() => {
        if (Date.now() - lastData > SILENCE_MS) drop('no data');
        else client.write(Buffer.from([0xc0, 0]));
      }, KEEPALIVE_S * 1000);
    });
    client.on('data', (chunk) => {
      lastData = Date.now();
      const { packets, rest } = readPackets(Buffer.concat([buffered, chunk]));
      buffered = Buffer.from(rest);
      for (const item of packets) {
        if (socket !== client) break;
        handle(item);
      }
    });
    client.on('timeout', () => { if (socket === client) drop('unreachable'); });
    client.on('error', (error) => { if (socket === client) drop(error.code || 'connection failed'); });
    client.on('close', () => { if (socket === client) drop('disconnected'); });
  }

  return {
    name: 'bambu',
    configured,
    start() { if (configured) open(); },
    stop() {
      stopped = true;
      clearTimeout(retry);
      drop();
    },
  };
}
