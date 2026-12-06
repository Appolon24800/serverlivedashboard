/* Live data from the Docker backend in server/, with the same interface as data.js. */

const TOPICS = ['system', 'pools', 'apps', 't3code', 'player', 'streams', 'recent', 'freebox', 'usage', 'hub', 'hubHistory', 'markets', 'weather', 'duolingo', 'cs2', 'printer', 'pronote', 'commits', 'git', 'sources'];
const STREAM_CHECK_MS = 3000;
const STREAM_SILENCE_MS = 15_000;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function createLiveSource(base, onWaiting = () => {}) {
  const root = new URL(base.endsWith('/') ? base : `${base}/`, location.href).href.slice(0, -1);
  const absolute = (url) => (typeof url === 'string' && url.startsWith('/') ? root + url : url);

  /* Backend art paths are relative to the API, which may be on another origin. */
  function resolveArt(topic, data) {
    if (topic === 'player' && data) return { ...data, artUrl: absolute(data.artUrl) };
    if (topic === 'streams' || topic === 'recent') {
      return (data ?? []).map((item) => ({ ...item, artUrl: absolute(item.artUrl) }));
    }
    if (topic === 'apps') return (data ?? []).map((item) => ({ ...item, icon: absolute(item.icon) }));
    if (topic === 'commits' && data) {
      return { ...data, commits: (data.commits ?? []).map((item) => ({ ...item, avatar: absolute(item.avatar) })) };
    }
    if (topic === 'duolingo' && data) {
      return { ...data, friends: (data.friends ?? []).map((friend) => ({ ...friend, avatar: absolute(friend.avatar) })) };
    }
    return data;
  }

  async function fetchSnapshot() {
    const response = await fetch(`${root}/api/snapshot`, { cache: 'no-store', signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }

  let snapshot = null;
  for (let delay = 1000; !snapshot; delay = Math.min(delay * 2, 15_000)) {
    try {
      snapshot = await fetchSnapshot();
    } catch (error) {
      console.warn(`Dashboard API unavailable: ${error.name} ${error.message}`);
      onWaiting();
      await wait(delay);
    }
  }
  ['player', 'streams', 'recent', 'apps', 'commits', 'duolingo'].forEach((topic) => {
    if (snapshot[topic] !== undefined) snapshot[topic] = resolveArt(topic, snapshot[topic]);
  });

  const listeners = new Set();
  let events = null;
  let watchdog = null;
  let lastEventAt = 0;
  let hasConnected = false;
  let receivedDuringCatchUp = null;

  function deliver(topic, value) {
    const data = resolveArt(topic, value);
    snapshot[topic] = data;
    listeners.forEach((listener) => listener(topic, data));
  }

  /* Slow topics may have changed while disconnected. System samples arrive every second anyway. */
  async function catchUp(stream) {
    const received = new Set();
    receivedDuringCatchUp = received;
    try {
      const latest = await fetchSnapshot();
      if (stream !== events) return;
      TOPICS
        .filter((topic) => topic !== 'system' && latest[topic] !== undefined && !received.has(topic))
        .forEach((topic) => deliver(topic, latest[topic]));
    } catch (error) {
      console.warn(`Dashboard catch-up failed: ${error.name} ${error.message}`);
    } finally {
      if (receivedDuringCatchUp === received) receivedDuringCatchUp = null;
    }
  }

  function connect() {
    events?.close();
    const stream = new EventSource(`${root}/api/events`);
    events = stream;
    lastEventAt = Date.now();
    stream.onopen = () => {
      if (hasConnected) catchUp(stream);
      hasConnected = true;
    };
    TOPICS.forEach((topic) => stream.addEventListener(topic, (event) => {
      lastEventAt = Date.now();
      receivedDuringCatchUp?.add(topic);
      deliver(topic, JSON.parse(event.data));
    }));
  }

  return {
    live: true,
    snapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start() {
      if (events) return;
      connect();
      /* EventSource never retries after a non-200 response, such as a 502 during a redeploy. */
      watchdog = setInterval(() => {
        if (events.readyState === EventSource.CLOSED || Date.now() - lastEventAt > STREAM_SILENCE_MS) connect();
      }, STREAM_CHECK_MS);
    },
    stop() {
      clearInterval(watchdog);
      watchdog = null;
      events?.close();
      events = null;
    },
  };
}
