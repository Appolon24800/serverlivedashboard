/* Recent commits of the Perseus repository, with author avatars served from the art cache. */
const API = 'https://api.github.com/repos';
const POLL_MS = 5 * 60_000;
const TIMEOUT_MS = 10_000;
const PER_PAGE = 12;

export function parseCommits(body) {
  if (!Array.isArray(body)) throw new Error('unexpected response');
  return body.map((commit) => ({
    id: commit.sha,
    sha: String(commit.sha).slice(0, 7),
    message: String(commit.commit?.message || '').split('\n')[0].trim(),
    author: commit.author?.login || commit.commit?.author?.name || 'unknown',
    avatarUrl: commit.author?.avatar_url || null,
    at: Date.parse(commit.commit?.author?.date) || null,
  })).filter((item) => item.message);
}

export function create(ctx) {
  const env = ctx.env || {};
  const repo = env.PERSEUS_REPO || 'ripbozodesbgs/perseus';
  const branch = env.PERSEUS_BRANCH || 'main';
  const token = env.PERSEUS_TOKEN || env.GITHUB_TOKEN || null;
  const httpFetch = ctx.fetch || globalThis.fetch;
  const pollMs = ctx.intervals?.perseus ?? POLL_MS;

  /* Avatars are fetched once per URL and retried slowly when they fail. */
  const avatarCache = new Map();
  async function avatarFor(url, now = Date.now()) {
    if (!url || !ctx.art) return null;
    const entry = avatarCache.get(url);
    if (entry && (entry.path || now < entry.retryAt)) return entry.path;
    let path = null;
    try {
      path = await ctx.art.fetch(url);
    } catch {
      path = null;
    }
    avatarCache.set(url, { path, retryAt: now + 3_600_000 });
    return path;
  }

  let timer = null;
  let stopped = false;

  async function poll() {
    const headers = { accept: 'application/vnd.github+json' };
    if (token) headers.authorization = `Bearer ${token}`;
    const response = await httpFetch(`${API}/${repo}/commits?sha=${encodeURIComponent(branch)}&per_page=${PER_PAGE}`, {
      headers,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 401 || response.status === 403 || response.status === 404) {
      throw new Error(`HTTP ${response.status} for ${repo}`);
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const list = parseCommits(await response.json());
    const commits = await Promise.all(list.map(async (item) => ({
      ...item,
      avatar: await avatarFor(item.avatarUrl),
    })));
    ctx.publish('commits', { repo, branch, commits });
  }

  function schedule(delay) {
    if (stopped) return;
    timer = setTimeout(async () => {
      let next = pollMs;
      try {
        await poll();
        ctx.report(true);
      } catch (error) {
        ctx.report(false, `perseus: ${error.message}`);
        next = Math.min(pollMs, 60_000);
      }
      schedule(next);
    }, delay);
  }

  return {
    name: 'perseus',
    configured: true,
    start() { schedule(0); },
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
