const PROFILE_URL = 'https://www.duolingo.com/2017-06-30/users';
const POLL_MS = 60_000;
const TIMEOUT_MS = 10_000;
const AVATAR_REFRESH_MS = 10 * 60_000;
const STREAK_FIELDS = 'streak,streakData{currentStreak}';

export function parseDuolingo(body, today) {
  const profile = body?.users?.[0];
  if (!profile) throw new Error('profile unavailable');

  const { streak } = profile;
  const currentStreak = profile.streakData?.currentStreak;
  if (!Number.isInteger(streak) || streak < 0) throw new Error('invalid streak');
  if (streak === 0 && currentStreak === null) return { streak, doneToday: false };

  const endDate = currentStreak?.endDate;
  if (typeof endDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(endDate) || endDate > today) {
    return { streak, doneToday: null };
  }
  return { streak, doneToday: endDate === today };
}

function profileUrl(username, fields) {
  const url = new URL(PROFILE_URL);
  url.searchParams.set('username', username);
  url.searchParams.set('fields', `users{${fields}}`);
  return url;
}

function avatarUrl(picture) {
  if (typeof picture !== 'string') return null;
  const url = URL.parse(picture, 'https://www.duolingo.com');
  if (url?.protocol !== 'https:' || url.username || url.password || url.port) return null;
  const allowed = (url.hostname === 'simg-ssl.duolingo.com' && url.pathname.startsWith('/avatar/'))
    || (url.hostname === 'd3gq3s1iyyx31w.cloudfront.net' && url.pathname.startsWith('/static/render/'))
    || (url.hostname === 's3.amazonaws.com' && url.pathname.startsWith('/duolingo-images/avatar/'));
  if (!allowed) return null;
  url.pathname = `${url.pathname.replace(/\/(?:small|medium|large)?$/, '')}/large`;
  return url.href;
}

export function create(ctx) {
  const env = ctx.env ?? process.env;
  const username = env.DUOLINGO_USERNAME?.trim();
  const timeZone = env.DUOLINGO_TIMEZONE?.trim() || 'Europe/Paris';
  const httpFetch = ctx.fetch || globalThis.fetch;
  const pollMs = ctx.intervals?.duolingo ?? POLL_MS;
  const friends = new Map();
  for (const value of (env.DUOLINGO_FRIENDS ?? '').split(',')) {
    const name = value.trim();
    const key = name.toLowerCase();
    if (key && key !== username?.toLowerCase() && !friends.has(key)) friends.set(key, name);
  }
  const friendProfiles = [...friends.values()].map((name) => ({ name, url: profileUrl(name, `name,username,picture,${STREAK_FIELDS}`) }));
  const friendStreaks = new Map();
  const avatars = new Map();
  let timer;
  let stopped = false;
  let lastValue;
  let lastSignature;

  const url = profileUrl(username ?? '', STREAK_FIELDS);

  async function fetchProfile(requestUrl) {
    const response = await httpFetch(requestUrl, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }

  async function fetchAvatar(picture) {
    const source = avatarUrl(picture);
    if (!source || !ctx.art) return null;
    const cached = avatars.get(source);
    if (cached?.refreshAt > Date.now()) return cached.path;
    const path = await ctx.art.fetch(source).catch(() => null) ?? cached?.path ?? null;
    avatars.set(source, { path, refreshAt: Date.now() + AVATAR_REFRESH_MS });
    return path;
  }

  async function fetchFriend({ url: requestUrl, name }, date) {
    try {
      const body = await fetchProfile(requestUrl);
      const streak = parseDuolingo(body, date.format(new Date()));
      const profile = body.users[0];
      const username = profile.username?.trim() || name;
      const friend = {
        name: profile.name?.trim() || username,
        username,
        ...streak,
        avatar: await fetchAvatar(profile.picture),
      };
      friendStreaks.set(name, friend);
      return friend;
    } catch {
      const previous = friendStreaks.get(name) ?? { name, username: name, streak: null, avatar: null };
      return { ...previous, doneToday: null };
    }
  }

  function publish(value) {
    const signature = JSON.stringify(value);
    if (signature === lastSignature) return;
    lastSignature = signature;
    lastValue = value;
    ctx.publish('duolingo', value);
  }

  async function refresh() {
    let entries = lastValue?.friends ?? [];
    try {
      const date = new Intl.DateTimeFormat('sv-SE', { timeZone, dateStyle: 'short' });
      const [profile, friendResults] = await Promise.allSettled([
        fetchProfile(url),
        Promise.all(friendProfiles.map((friend) => fetchFriend(friend, date))),
      ]);
      if (stopped) return;
      entries = friendResults.value ?? entries;
      if (profile.status === 'rejected') throw profile.reason;
      const value = parseDuolingo(profile.value, date.format(new Date()));
      publish({ ...value, friends: entries });
      ctx.report(true);
    } catch (error) {
      publish({ streak: lastValue?.streak ?? null, doneToday: null, friends: entries });
      ctx.report(false, `duolingo: ${error.message}`);
    }
    if (!stopped) timer = setTimeout(refresh, pollMs);
  }

  return {
    name: 'duolingo',
    configured: Boolean(username),
    start() { if (username) timer = setTimeout(refresh, 0); },
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
