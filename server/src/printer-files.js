import { connect as tlsConnect } from 'node:tls';

/* Reads one file from the printer's storage over its implicit FTPS server. Nothing is ever written. */
const PORT = 990;
const IDLE_MS = 20_000;

const fingerprintOf = (socket) => socket.getPeerCertificate()?.fingerprint256?.replace(/:/g, '').toLowerCase();

function secure(options, pin) {
  return new Promise((resolve, reject) => {
    const socket = tlsConnect({ ...options, rejectUnauthorized: false });
    /* The listener stays, because an unhandled socket error would end the whole server. */
    socket.on('error', reject);
    socket.on('timeout', () => socket.destroy(new Error('file server timed out')));
    socket.setTimeout(IDLE_MS);
    socket.once('secureConnect', () => {
      /* A resumed session carries no certificate. It can only come from the pinned connection. */
      if (!socket.isSessionReused() && fingerprintOf(socket) !== pin) {
        socket.destroy();
        reject(new Error('certificate changed'));
      } else resolve(socket);
    });
  });
}

/* A reply ends with a line whose code is not followed by a hyphen. The printer may send the code alone. */
function replies(socket) {
  let text = '';
  let failure = null;
  const ready = [];
  const waiting = [];
  const fail = (error) => {
    failure = error;
    waiting.splice(0).forEach(({ reject }) => reject(error));
  };
  socket.on('data', (chunk) => {
    text += chunk.toString('utf8');
    for (let end = text.indexOf('\n'); end >= 0; end = text.indexOf('\n')) {
      const line = text.slice(0, end).trim();
      text = text.slice(end + 1);
      if (!/^\d{3}( |$)/.test(line)) continue;
      const reply = { code: Number(line.slice(0, 3)), line };
      if (waiting.length) waiting.shift().resolve(reply);
      else ready.push(reply);
    }
  });
  socket.on('error', fail);
  socket.on('close', () => fail(failure ?? new Error('file server closed')));
  return () => new Promise((resolve, reject) => {
    if (ready.length) resolve(ready.shift());
    else if (failure) reject(failure);
    else waiting.push({ resolve, reject });
  });
}

/* Resolves to the first of the paths that exists, or to null when none does. */
export async function fetchPrinterFile({ host, code, pin, port = PORT }, paths, maxBytes) {
  const control = await secure({ host, port }, pin);
  let session = control.getSession();
  control.on('session', (next) => { session = next; });
  const read = replies(control);
  const send = async (command, ...accepted) => {
    control.write(`${command}\r\n`);
    const reply = await read();
    if (!accepted.includes(reply.code)) throw new Error(`file server answered ${reply.code}`);
    return reply;
  };
  try {
    await read();
    if ((await send('USER bblp', 230, 331)).code === 331) await send(`PASS ${code}`, 230);
    await send('PBSZ 0', 200);
    await send('PROT P', 200);
    await send('TYPE I', 200);
    for (const path of paths) {
      const found = await send(`SIZE ${path}`, 213, 550);
      if (found.code === 550) continue;
      const size = Number(found.line.slice(4));
      if (!(size > 0 && size <= maxBytes)) throw new Error('print file too large');
      const address = (await send('PASV', 227)).line.match(/(\d+),(\d+)\)?\D*$/);
      if (!address) throw new Error('file server gave no data port');
      const opening = secure({ host, port: Number(address[1]) * 256 + Number(address[2]), session }, pin);
      opening.catch(() => {});
      await send(`RETR ${path}`, 125, 150);
      const data = await opening;
      /* The printer can leave the connection open after the last byte, so the size marks the end. */
      const chunks = [];
      let received = 0;
      for await (const chunk of data) {
        chunks.push(chunk);
        received += chunk.length;
        control.setTimeout(IDLE_MS);
        if (received >= size) break;
      }
      if (received !== size) throw new Error('print file is incomplete');
      return { path, buffer: Buffer.concat(chunks) };
    }
    return null;
  } finally {
    control.destroy();
  }
}
