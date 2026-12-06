const HISTORY_MAX = 180;

export function createState() {
  const ring = new Array(HISTORY_MAX);
  let head = 0;
  let count = 0;

  const snapshot = {
    history: [],
    system: null,
    pools: [],
    apps: [],
    t3code: null,
    player: null,
    streams: [],
    recent: [],
    freebox: null,
    usage: [],
    hub: { subscriptions: [] },
    hubHistory: null,
    markets: [],
    weather: null,
    duolingo: null,
    cs2: null,
    printer: null,
    pronote: null,
    commits: null,
    git: { prs: [], days: [] },
    sources: {},
  };
  const subscribers = new Set();

  function historySnapshot() {
    const out = new Array(count);
    const oldest = (head - count + HISTORY_MAX) % HISTORY_MAX;
    for (let i = 0; i < count; i += 1) out[i] = ring[(oldest + i) % HISTORY_MAX];
    return out;
  }

  return {
    getSnapshot() {
      return { ...snapshot, history: historySnapshot() };
    },
    publish(topic, value) {
      if (topic === 'history') {
        ring[head] = value;
        head = (head + 1) % HISTORY_MAX;
        if (count < HISTORY_MAX) count += 1;
        return;
      }
      snapshot[topic] = value;
      for (const fn of subscribers) {
        try {
          fn(topic, value);
        } catch {
          /* a broken subscriber must not break publishing */
        }
      }
    },
    subscribe(fn) {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },
  };
}
