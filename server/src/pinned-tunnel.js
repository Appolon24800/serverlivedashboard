import net from 'node:net';
import tls from 'node:tls';

/*
 * TrueNAS revokes API keys used over plain HTTP, and its default certificate is
 * self-signed for "localhost". This loopback tunnel keeps TLS to the NAS and only
 * forwards bytes after the server certificate matches the pinned SHA-256.
 */
export function openPinnedTunnel({ host, port, sha256 }) {
  const pin = String(sha256).replace(/:/g, '').toLowerCase();
  const sockets = new Set();

  const server = net.createServer((client) => {
    client.pause();
    const upstream = tls.connect({ host, port, rejectUnauthorized: false, ALPNProtocols: ['http/1.1'] });
    sockets.add(client);
    sockets.add(upstream);
    const closeBoth = () => {
      client.destroy();
      upstream.destroy();
      sockets.delete(client);
      sockets.delete(upstream);
    };
    client.on('error', closeBoth);
    client.on('close', closeBoth);
    upstream.on('error', closeBoth);
    upstream.on('close', closeBoth);
    upstream.once('secureConnect', () => {
      const actual = String(upstream.getPeerCertificate()?.fingerprint256 || '').replace(/:/g, '').toLowerCase();
      if (actual !== pin) {
        closeBoth();
        return;
      }
      client.pipe(upstream);
      upstream.pipe(client);
      client.resume();
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        close() {
          server.close();
          sockets.forEach((socket) => socket.destroy());
          sockets.clear();
        },
      });
    });
  });
}
