/* Last public CS2 build. SteamDB blocks automated reads, so this asks Steam's app info mirror. */
const URL_INFO = 'https://api.steamcmd.net/v1/info/730';
const POLL_MS = 5 * 60_000;
const TIMEOUT_MS = 10_000;

export function parseCs2(body) {
  const branch = body?.data?.['730']?.depots?.branches?.public;
  const seconds = Number(branch?.timeupdated);
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('no public build');
  return { updatedAt: seconds * 1000, buildId: branch.buildid ?? null };
}

export function create(ctx) {
  const httpFetch = ctx.fetch || globalThis.fetch;
  const pollMs = ctx.intervals?.cs2 ?? POLL_MS;
  let timer = null;
  let stopped = false;
  let lastBuild = null;

  async function poll() {
    const response = await httpFetch(URL_INFO, {
      headers: { 'user-agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const value = parseCs2(await response.json());
    const signature = `${value.buildId}:${value.updatedAt}`;
    if (signature !== lastBuild) {
      lastBuild = signature;
      ctx.publish('cs2', value);
    }
  }

  function schedule(delay) {
    if (stopped) return;
    timer = setTimeout(async () => {
      try {
        await poll();
        ctx.report(true);
      } catch (error) {
        ctx.report(false, `cs2: ${error.message}`);
      }
      schedule(pollMs);
    }, delay);
  }

  return {
    name: 'cs2',
    configured: true,
    start() { schedule(0); },
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
