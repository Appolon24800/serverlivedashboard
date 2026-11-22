export function createHub({ maxClients = 16, heartbeatMs = 15000 } = {}) {
  const clients = new Set();
  let timer = null;

  return {
    get size() {
      return clients.size;
    },
    add(res) {
      if (clients.size >= maxClients) return false;
      clients.add(res);
      res.on('close', () => clients.delete(res));
      return true;
    },
    broadcast(topic, value) {
      if (topic === 'history' || clients.size === 0) return;
      const payload = `event: ${topic}\ndata: ${JSON.stringify(value)}\n\n`;
      for (const res of clients) {
        try {
          res.write(payload);
        } catch {
          clients.delete(res);
        }
      }
    },
    start() {
      if (timer) return;
      timer = setInterval(() => {
        for (const res of clients) {
          try {
            res.write(': hb\n\n');
          } catch {
            clients.delete(res);
          }
        }
      }, heartbeatMs);
      if (timer.unref) timer.unref();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
