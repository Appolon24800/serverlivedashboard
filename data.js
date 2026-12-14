/*
 * Synthetic data source, used when no backend is configured.
 *
 * It follows the same topics as the Docker backend in server/:
 *   snapshot()     -> { history, system, pools, apps, t3code, player, streams, recent, freebox, usage,
 *                       hub, hubHistory, markets, weather, duolingo, pronote, cs2, printer, commits, git }
 *   subscribe(fn)  -> unsubscribe; fn(topic, data) runs on every update
 *   start() / stop()
 *
 * Preview any state from the URL:
 *   ?streams=0|1|2|3|6   ?recent=0..8   ?freebox=off   ?player=off|desktop|paused   ?track=0..3   ?printer=off|pronote=off
 */

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
const pick = (list) => list[Math.floor(Math.random() * list.length)];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function seededRandom(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

function walker({ value, mean, pull = 0.1, noise, min, max }) {
  const walk = {
    value,
    mean,
    next() {
      walk.value = clamp(walk.value + (walk.mean - walk.value) * pull + (Math.random() - 0.5) * noise, min, max);
      return walk.value;
    },
  };
  return walk;
}

/* Demo lyrics in the shape the backend sends: start in milliseconds, with a whole
   line in brackets as a backing vocal. The second track has no times, the third none. */
const SUNG = [
  [0, 'The street is quiet now'], [6400, 'and every window holds a light'], [12600, 'I follow paper lanterns down the road'],
  [20800, 'past the houses where we used to live'], [23200, '(where we used to live)'], [33000, 'Somewhere a kettle sings'],
  [38200, 'and someone laughs behind a door'], [51400, 'I keep your voice in every room'], [58800, 'a little louder than the rain'],
  [65200, 'The road goes on without an end'], [72800, 'and still the lanterns find their way'], [80400, 'back to you'],
  [92000, 'The morning finds the shutters wide'], [98000, 'and coffee cooling on the sill'], [104000, 'I trace the roads we used to walk'],
  [112000, '(the roads we used to walk)'], [120000, 'and count the windows burning still'], [132000, 'Somewhere a curtain moves'],
  [138000, 'and someone hums a tune I know'], [150000, 'I keep your name on every wall'],
  [158000, 'a little brighter than the glow'], [166000, 'The evening folds the town in gold'],
  [174000, 'and every window holds a light'], [182000, 'I follow paper lanterns down the road'],
  [190000, 'back to you'], [200000, '(back to you)'], [212000, 'The street is quiet now'],
  [220000, 'and every window holds a light'], [230000, 'I follow paper lanterns home'],
];

const TRACKS = [
  { id: 'demo-1', title: 'Low Tide Protocol', artist: 'Marina Vale', album: 'Salt Circuit', duration: 252, art: { style: 'sun', colors: ['#3a0a12', '#b3202b', '#ffb27a'] }, lyrics: { synced: true, lang: 'en', lines: SUNG.map(([start, value]) => ({ start, value })) } },
  { id: 'demo-2', title: 'Glass Meridian', artist: 'Ostra', album: 'Northbound', duration: 318, art: { style: 'rings', colors: ['#2a0d14', '#8f2436', '#ffc6b8'] }, lyrics: { synced: false, lang: 'en', lines: [{ value: 'Northbound on a line of glass' }, { value: 'where the meridian runs cold' }, { value: 'every signal fades at last' }, { value: 'and the story stays untold' }] } },
  { id: 'demo-3', title: 'Paper Satellites', artist: 'Hollow Fields', album: 'Quiet Orbit', duration: 227, art: { style: 'waves', colors: ['#1f0a18', '#a62c4a', '#ffb4ac'] } },
  /* Answered as the lyrics plugin answers a song without words. */
  { id: 'demo-4', title: 'Meridian Drift', artist: 'Ostra', album: 'Northbound', duration: 196, art: { style: 'rings', colors: ['#2a0d14', '#8f2436', '#ffc6b8'] }, lyrics: { synced: false, lang: 'en', lines: [{ value: 'Instrumental' }] } },
];

const APP_NAMES = [
  'jellyfin', 'navidrome', 'nginx-proxy', 'pocket-id', 'perseus-api', 'perseus-db', 'immich', 'immich-ml',
  'vaultwarden', 'adguard', 'grafana', 'prometheus', 'gitea', 'gitea-runner', 'syncthing', 'qbittorrent',
  'radarr', 'sonarr', 'prowlarr', 'bazarr', 'lidarr', 'paperless', 'homepage', 'uptime-kuma', 'watchtower',
  'crafty', 'mc-router', 'cloudflared', 'crowdsec', 'stalwart', 'lldap', 'code-server', 'cli-proxy',
  'cleanuparr', 'seerr', 'audiobookshelf', 'kavita', 'mealie', 'memos', 'n8n', 'ntfy', 'redis',
  'postgres', 'minio', 'tautulli', 'wireguard', 'dashdot',
];

const VIEWERS = [
  { id: 'a', title: 'The Long Meridian', detail: 'S2 E5', user: 'alex', mode: 'Direct', duration: 3120, position: 1344, paused: false },
  { id: 'b', title: 'Harbor Lights', detail: 'Film', user: 'sam', mode: 'Transcode', duration: 6480, position: 4212, paused: false },
  { id: 'c', title: 'Northern Static', detail: 'S1 E2', user: 'noor', mode: 'Direct', duration: 2640, position: 410, paused: true },
  { id: 'd', title: 'Paper Kingdoms', detail: 'Film', user: 'remy', mode: 'Direct', duration: 7020, position: 2980, paused: false },
  { id: 'e', title: 'Cold Harbour', detail: 'S3 E1', user: 'jules', mode: 'Transcode', duration: 3360, position: 2200, paused: false },
  { id: 'f', title: 'Velvet Orbit', detail: 'Film', user: 'mika', mode: 'Direct', duration: 5940, position: 900, paused: false },
];

const RECENT = [
  { id: 'r1', source: 'sonarr', kind: 'episode', title: 'The Long Meridian', subtitle: 'S02E06 · Dead Reckoning', ageMs: 38 * MINUTE },
  { id: 'r2', source: 'radarr', kind: 'movie', title: 'Harbor Lights', subtitle: '2025', ageMs: 3 * HOUR },
  { id: 'r3', source: 'lidarr', kind: 'album', title: 'Salt Circuit', subtitle: 'Marina Vale · 2026', ageMs: 5 * HOUR },
  { id: 'r4', source: 'sonarr', kind: 'season', title: 'Northern Static', subtitle: 'Season 1 · 8 episodes', ageMs: 9 * HOUR },
  { id: 'r5', source: 'radarr', kind: 'movie', title: 'Paper Kingdoms', subtitle: '2024', ageMs: 22 * HOUR },
  { id: 'r6', source: 'lidarr', kind: 'artist', title: 'Hollow Fields', subtitle: '4 albums', ageMs: 30 * HOUR },
  { id: 'r7', source: 'sonarr', kind: 'episode', title: 'Cold Harbour', subtitle: 'S03E01 · Landfall', ageMs: 2 * DAY },
  { id: 'r8', source: 'lidarr', kind: 'album', title: 'Northbound', subtitle: 'Ostra · 2025', ageMs: 3 * DAY },
];

const PR_TITLES = [
  'Tune tablet wake schedule', 'Cache release manifests', 'Fix reconnect backoff', 'Add pool health endpoint',
  'Bump media service images', 'Stream metrics over SSE', 'Harden publish workflow', 'Trim launcher bundle size',
];

function buildCalendar(now) {
  const random = seededRandom(20261121);
  const today = new Date(now);
  today.setHours(12, 0, 0, 0);
  const mondayOffset = (today.getDay() + 6) % 7;
  const start = new Date(today);
  start.setDate(today.getDate() - mondayOffset - 52 * 7);

  const days = [];
  let momentum = 0.5;
  for (const day = new Date(start); day <= today; day.setDate(day.getDate() + 1)) {
    momentum = clamp(momentum + (random() - 0.5) * 0.34, 0.05, 1);
    const weekend = day.getDay() === 0 || day.getDay() === 6;
    const chance = momentum * (weekend ? 0.62 : 1);
    const count = random() < chance ? Math.ceil(random() * random() * 16 * (0.45 + momentum)) : 0;
    days.push({ date: new Date(day).toISOString().slice(0, 10), count });
  }
  days[days.length - 1].count = Math.max(days[days.length - 1].count, 3);
  return days;
}

export function createSyntheticSource() {
  const params = new URLSearchParams(globalThis.location?.search ?? '');
  const countParam = (name, fallback) => {
    const value = Number.parseInt(params.get(name) ?? '', 10);
    return Number.isNaN(value) ? fallback : Math.max(0, value);
  };

  const listeners = new Set();
  const timers = [];
  const emit = (topic, data) => listeners.forEach((listener) => listener(topic, data));
  const boot = Date.now();
  const THREADS = 12;
  const MEM_TOTAL = 64;

  const cpu = walker({ value: 24, mean: 24, pull: 0.14, noise: 9, min: 3, max: 97 });
  const mem = walker({ value: 41.4, mean: 41.6, pull: 0.04, noise: 0.16, min: 30, max: 60 });
  const down = walker({ value: 310, mean: 340, pull: 0.1, noise: 120, min: 8, max: 940 });
  const up = walker({ value: 72, mean: 85, pull: 0.12, noise: 46, min: 2, max: 420 });
  const temp = walker({ value: 47, mean: 47, pull: 0.06, noise: 0.8, min: 36, max: 78 });
  const coreBias = Array.from({ length: THREADS }, () => 0.45 + Math.random() * 1.1);
  const cores = coreBias.map((bias) => clamp(24 * bias, 1, 100));
  let load = 2.1;

  function sample(t) {
    if (Math.random() < 0.025) {
      cpu.mean = pick([14, 22, 28, 38, 62]);
      down.mean = pick([120, 340, 520, 760]);
      up.mean = pick([40, 85, 160, 260]);
    }
    const cpuValue = cpu.next();
    temp.mean = 40 + cpuValue * 0.26;
    load += (cpuValue / 100 * THREADS * 0.6 - load) * 0.04;
    cores.forEach((core, index) => {
      const target = clamp(cpuValue * coreBias[index] + (Math.random() - 0.5) * 18, 1, 100);
      cores[index] = core + (target - core) * 0.45;
    });
    const memUsed = mem.next();
    const arc = 6.4;
    return {
      t,
      cpu: cpuValue,
      cores: cores.slice(),
      load,
      threads: THREADS,
      memUsed,
      memTotal: MEM_TOTAL,
      memParts: { apps: memUsed * 0.3, vms: memUsed * 0.58, arc, system: memUsed * 0.12, free: MEM_TOTAL - memUsed - arc },
      down: down.next(),
      up: up.next(),
      temp: temp.next(),
      uptime: 18 * 86400 + 7 * 3600 + (t - boot) / 1000,
    };
  }

  const history = [];
  for (let offset = 180; offset > 0; offset -= 1) history.push(sample(boot - offset * 1000));
  let system = history[history.length - 1];

  const pools = [
    { name: 'volume1', used: 18.6, total: 24.1, health: 'ONLINE' },
    { name: 'fast', used: 0.14, total: 0.23, health: 'ONLINE' },
    { name: 'VM', used: 0.04, total: 0.46, health: 'ONLINE' },
    { name: 'boot-pool', used: 0.03, total: 0.22, health: 'ONLINE' },
  ];
  /* A few apps do most of the work, like on the real server. */
  const BUSY_APPS = { qbittorrent: [1.2, 490e6, 4e6], jellyfin: [0.8, 1.1e9, 1.5e6], immich: [0.4, 1.25e9, 3e4], 'perseus-api': [0.3, 210e6, 9e4], vaultwarden: [0.2, 60e6, 2e3] };
  const apps = APP_NAMES.map((name, index) => {
    const [cpu, memory, rate] = BUSY_APPS[name] ?? [0.02 + (index % 5) * 0.015, 40e6 + (index % 7) * 35e6, 200 + (index % 4) * 400];
    return { name, state: 'running', icon: null, update: name === 'immich' || name === 'gitea', cpu, memory, rx: rate * 0.3, tx: rate * 0.7 };
  });
  const appBase = apps.map((app) => ({ cpu: app.cpu, rx: app.rx, tx: app.tx }));
  const t3code = { name: 'UbuntuVM', vmState: 'running', online: true, latencyMs: 4, checkedAt: boot };

  const playerMode = params.get('player');
  const lyricsMode = params.get('lyrics');
  let trackIndex = countParam('track', 0) % TRACKS.length;
  let player = playerMode === 'off' ? null : {
    ...TRACKS[trackIndex],
    source: playerMode === 'desktop' ? 'desktop' : 'navidrome',
    position: 96,
    at: boot,
    playing: playerMode !== 'paused',
    artUrl: null,
    ...(lyricsMode === 'loading' ? { lyrics: null, lyricsLoading: true } : { lyricsLoading: false }),
  };

  const streams = VIEWERS.slice(0, countParam('streams', 2)).map((viewer) => ({ ...viewer, at: boot, artUrl: null }));

  const recent = RECENT.slice(0, countParam('recent', RECENT.length)).map(({ ageMs, ...item }) => ({
    ...item,
    addedAt: boot - ageMs,
    artUrl: null,
  }));

  const fbDown = walker({ value: 180, mean: 220, pull: 0.08, noise: 150, min: 2, max: 7600 });
  const fbUp = walker({ value: 64, mean: 70, pull: 0.1, noise: 50, min: 1, max: 7600 });
  const freebox = params.get('freebox') === 'off' ? null : {
    online: true,
    state: 'up',
    media: 'ftth',
    uptime: 23 * 86400 + 5 * 3600,
    down: fbDown.value,
    up: fbUp.value,
    maxDown: 8000,
    maxUp: 8000,
    totalDown: 8.42e12,
    totalUp: 2.17e12,
    at: boot,
  };

  /* The hub shows the providers T3 Code knows, and Home's AI usage cards share their windows. */
  const hub = {
    history: 'ok',
    names: { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode', pi: 'Pi' },
    subscriptions: [
      {
        id: 'claude', provider: 'Anthropic', name: 'Claude', plan: 'Claude Pro Subscription',
        windows: [
          { id: 'five_hour', label: 'Session', used: 64, resetsAt: boot + 2 * HOUR + 14 * MINUTE, period: 5 * HOUR },
          { id: 'seven_day', label: 'Weekly', used: 38, resetsAt: boot + 3 * DAY + 6 * HOUR, period: 7 * DAY },
        ],
      },
      {
        id: 'codex', provider: 'OpenAI', name: 'Codex', plan: 'ChatGPT Plus',
        windows: [
          { id: 'primary', label: '5 hours', used: 31, resetsAt: boot + 3 * HOUR + 41 * MINUTE, period: 5 * HOUR },
          { id: 'secondary', label: 'Weekly', used: 52, resetsAt: boot + 4 * DAY, period: 7 * DAY },
        ],
      },
      { id: 'opencode', provider: null, name: 'OpenCode', plan: null, windows: [] },
    ],
  };
  const usage = hub.subscriptions.filter((subscription) => subscription.windows.length).map(({ id, name, windows }) => ({ id, name, windows }));

  /* Rows are [day, provider, model, input, cached, cache writes, output, price, requests without a price].
     Pi is used too rarely for a card, so the chart groups it with whatever else has none. */
  const hubDays = Array.from({ length: 90 }, (_, index) => new Date(boot - (89 - index) * DAY).toISOString().slice(0, 10));
  const demoUsage = [['claude', 'claude-sonnet-5-5', 46e6, 0.46], ['codex', 'gpt-6.2-sol', 31e6, 0.26], ['opencode', 'zai-org/GLM-5.3', 58e6, 0.33]];
  const hubHistory = {
    days: hubDays,
    rows: hubDays.flatMap((_, day) => demoUsage.map(([id, model, total, pricePerMillion], series) => {
      const wave = 1 + Math.sin(day / (3 + series) + series * 2) * 0.6;
      const tokens = Math.round(wave * total);
      const output = Math.round(tokens * 0.02);
      const input = Math.round(tokens * 0.06);
      const write = id === 'claude' ? Math.round(tokens * 0.04) : 0;
      const unpriced = id === 'opencode' && day % 5 === 0 ? 3 : 0;
      return [day, id, model, input, tokens - input - write - output, write, output, Math.round((tokens / 1e6) * pricePerMillion * 100) / 100, unpriced];
    }).concat(day % 9 === 0 ? [[day, 'pi', 'zai/glm-5.3', 1200, 20000, 0, 600, 0.01, 0]] : [])),
  };

  const sparkRandom = seededRandom(730);
  const quote = (id, name, kind, price, change, open) => {
    const previous = price / (1 + change / 100);
    const points = Array.from({ length: 48 }, (_, index) => {
      const progress = index / 47;
      return previous + (price - previous) * progress + (sparkRandom() - 0.5) * price * 0.008 * Math.sin(progress * Math.PI);
    });
    return { id, name, kind, price, currency: 'USD', previous, change, open, points };
  };
  const markets = [
    quote('BTC', 'Bitcoin', 'crypto', 60298.6, 2.54, true),
    quote('LTC', 'Litecoin', 'crypto', 39.9, -1.62, true),
    quote('POL', 'Polygon', 'crypto', 0.0758, -0.25, true),
    quote('GOOGL', 'Google', 'stock', 265.29, -2.7, false),
    quote('MSFT', 'Microsoft', 'stock', 484.52, -2.77, false),
    quote('TSM', 'TSMC', 'stock', 318.71, -9.48, false),
    quote('NVDA', 'Nvidia', 'stock', 125.53, -14.01, false),
    quote('ANT', 'Anthropic', 'stock', 88.91, -8.5, false),
    quote('META', 'Meta', 'stock', 560.84, -5.93, false),
  ];
  const dayKey = (offset) => new Date(boot + offset * DAY).toISOString().slice(0, 10);
  const weather = {
    label: 'Demo city',
    temp: 14,
    feels: 12,
    humidity: 62,
    wind: 18,
    code: 2,
    isDay: true,
    sunrise: `${dayKey(0)}T07:42`,
    sunset: `${dayKey(0)}T17:08`,
    days: [[2, 16, 9, 10], [3, 15, 8, 20], [61, 13, 8, 70], [80, 12, 7, 60], [0, 15, 6, 0]]
      .map(([code, max, min, rain], index) => ({ date: dayKey(index), code, max, min, rain })),
  };
  const cs2 = { updatedAt: boot - 46 * HOUR, buildId: '20000000' };
  const duolingo = { streak: 24, doneToday: false, friends: [
    { name: 'Camille', username: 'camille_fr', streak: 156, doneToday: true },
    { name: 'Alex', username: 'alexl', streak: 41, doneToday: false },
  ] };
  const commits = {
    repo: 'ripbozodesbgs/perseus',
    branch: 'main',
    commits: [
      { id: 'c1', sha: 'a59c40e', message: 'Synchronize deployment manifest after release', author: 'appolon', avatar: null, at: boot - 3 * HOUR },
      { id: 'c2', sha: 'f548351', message: 'Replace administrator accounts', author: 'appolon', avatar: null, at: boot - 7 * HOUR },
      { id: 'c3', sha: 'bcd0698', message: 'Import item catalog on deploy', author: 'vikou', avatar: null, at: boot - 26 * HOUR },
      { id: 'c4', sha: '4195196', message: 'Publish launcher builds for Windows', author: 'appolon', avatar: null, at: boot - 2 * DAY },
      { id: 'c5', sha: '85ac441', message: 'Document mail delivery policy', author: 'appolon', avatar: null, at: boot - 3 * DAY },
    ],
  };
  const lesson = (start, end, subject, room, teacher) => ({ subject, start, end, room, teacher, group: '', canceled: false, exempted: false, status: '' });
  const grades = [
    ['ALLEMAND LV2', '12', '20', 14.29, -3], ['NUMERIQUE SC.INFORM.', '29,75', '30', 23.86, -3],
    ['ANGLAIS LV1', '20', '20', 13.72, -7], ['HISTOIRE-GEOGRAPHIE', '8', '20', 12.1, -13],
    ['MATHEMATIQUES', '11,5', '20', 13.82, -18], ['ENSEIGN.SCIENTIFIQUE', '10', '10', 7.85, -19],
    ['FRANCAIS', '9,5', '20', 11.4, -26], ['LLC ANGL.MOND.CONT.', '16', '20', 16.18, -34],
  ].map(([subject, grade, outOf, average, offset]) => ({ subject, grade, outOf, value: Number(grade.replace(',', '.')), max: Number(outOf), average, coefficient: 1, comment: '', date: dayKey(offset) }));
  const tasks = [
    ['NUMERIQUE SC.INFORM.', 'Devoir surveillé : algèbre de Boole et circuits combinatoires.', 1, 0],
    ['ANGLAIS LV1', 'Evaluation - Entraînement Devoir Commun : CE + EE. Revoir Chapitre Ellis Island + Koreatown.', 1, 0],
    ['FRANCAIS', "1. Apporter la pièce de théâtre de Musset, On ne badine pas avec l'amour. 2. L'explication linéaire du texte n°3 est en ligne.", 1, 0],
    ['HISTOIRE-GEOGRAPHIE', "Révision du chapitre 3 du Consulat à l'Empire : contrôle.", 2, 0],
    ['ALLEMAND LV2', 'Lire le texte de Bastian Sick et essayer de le comprendre.', 2, 1],
    ['MATHEMATIQUES', "Exercice 5 de la feuille d'exercices sur le sens de variation + 70 p 37.", 3, 0],
    ['ANGLAIS LV1', 'Workbook page 42, exercises 1 to 4.', 5, 0],
    ['HISTOIRE-GEOGRAPHIE', "Faire la carte de l'Europe en 1812.", 6, 0],
  ].map(([subject, description, offset, attachments]) => ({ subject, description, dueDate: dayKey(offset), attachments }));
  const pronote = params.get('pronote') === 'empty' ? { period: 'Semestre 1', overallAverage: null, classAverage: null, grades: [], homework: [], day: null, ages: {} } : { period: 'Semestre 1', overallAverage: 16, classAverage: 15, grades, homework: tasks, day: { date: dayKey(1), lessons: [
    lesson('08:00', '10:00', 'FRANCAIS', '7102', 'MELERE J.'), lesson('10:00', '12:00', 'NUMERIQUE SC.INFORM.', '7404', 'MIGNOT Y.'),
    lesson('13:00', '14:00', 'ANGLAIS LV1', '7309', 'TAUZIAC P.'), lesson('14:00', '15:00', 'HISTOIRE-GEOGRAPHIE', '7112', 'COLARUOTOLO C.'),
    lesson('15:00', '16:00', 'MATHEMATIQUES', '7105', 'MARTIN L.'), { ...lesson('16:00', '17:00', 'ALLEMAND LV2', '7311', 'WEBER A.'), canceled: true },
  ] }, ages: { grades: boot, homework: boot, day: boot } };
  const printer = params.get('printer') === 'off' ? null : {
    state: 'RUNNING',
    model: 'Tablet enclosure bracket',
    percent: 42,
    layer: 84,
    totalLayers: 200,
    layersLeft: 116,
    speed: 'Standard',
    speedPercent: 100,
    etaAt: boot + 2 * HOUR + 18 * MINUTE,
  };

  let prNumber = 187;
  const git = {
    prs: [
      { id: 186, repo: 'perseus', number: 186, title: 'Improve release channel checks', state: 'open', at: boot - 12 * MINUTE },
      { id: 185, repo: 'perseus', number: 185, title: 'Sign launcher snapshots', state: 'merged', at: boot - 2 * HOUR },
      { id: 42, repo: 'homelab', number: 42, title: 'Refresh music service image', state: 'draft', at: boot - 26 * HOUR },
      { id: 184, repo: 'perseus', number: 184, title: 'Verify signed client downloads', state: 'merged', at: boot - 2 * DAY },
    ],
    days: buildCalendar(boot),
  };

  const every = (ms, fn) => timers.push(setInterval(fn, ms));
  const clone = (value) => structuredClone(value);

  function tickPlayer() {
    if (!player?.playing) return;
    const now = Date.now();
    if (player.position + (now - player.at) / 1000 >= player.duration) {
      trackIndex = (trackIndex + 1) % TRACKS.length;
      /* Built from the track alone, so a song without lyrics never keeps the last one's. */
      player = { ...TRACKS[trackIndex], source: player.source, position: 0, at: now, playing: true, artUrl: null };
      emit('player', clone(player));
    }
  }

  function tickStreams() {
    const now = Date.now();
    streams.forEach((stream) => {
      if (!stream.paused) stream.position = (stream.position + (now - stream.at) / 1000) % stream.duration;
      stream.at = now;
    });
    emit('streams', clone(streams));
  }

  function tickUsage() {
    const now = Date.now();
    hub.subscriptions.forEach((subscription) => {
      subscription.checkedAt = now;
      subscription.windows.forEach((window) => {
        window.used = clamp(window.used + Math.random() * 0.25, 0, 100);
        if (window.count) window.count = { ...window.count, used: Math.min(window.count.total, Math.round((window.count.total * window.used) / 100)) };
        if (now >= window.resetsAt) {
          window.used = 0;
          window.resetsAt = now + window.period;
        }
      });
    });
    emit('hub', clone(hub));
    emit('usage', clone(usage));
  }

  function tickGit() {
    const now = Date.now();
    const open = git.prs.find((pr) => pr.state === 'open');
    if (open && Math.random() < 0.4) {
      open.state = 'merged';
      git.days[git.days.length - 1].count += 1;
    } else {
      prNumber += 1;
      git.prs.unshift({ id: prNumber, repo: pick(['perseus', 'homelab']), number: prNumber, title: pick(PR_TITLES), state: 'open', at: now });
      git.prs.length = 4;
    }
    emit('git', clone(git));
  }

  let incidentTimer = null;
  function triggerIncident(name = pick(APP_NAMES), ms = 9000) {
    const app = apps.find((item) => item.name === name);
    if (!app || app.state !== 'running') return;
    app.state = 'restarting';
    emit('apps', clone(apps));
    clearTimeout(incidentTimer);
    incidentTimer = setTimeout(() => {
      app.state = 'running';
      emit('apps', clone(apps));
    }, ms);
  }

  function tickAppUsage() {
    apps.forEach((app, index) => {
      const base = appBase[index];
      const swing = () => 0.6 + Math.random() * 0.8;
      app.cpu = +(base.cpu * swing()).toFixed(2);
      app.rx = Math.round(base.rx * swing());
      app.tx = Math.round(base.tx * swing());
    });
    emit('apps', clone(apps));
  }

  function tickServices() {
    pools[0].used = clamp(pools[0].used + Math.random() * 0.002, 0, pools[0].total);
    t3code.latencyMs = clamp(Math.round(t3code.latencyMs + (Math.random() - 0.5) * 3), 2, 12);
    t3code.checkedAt = Date.now();
    emit('pools', clone(pools));
    emit('t3code', clone(t3code));
  }

  return {
    live: false,
    /* The clock its published times are dated with: this device's. */
    now: Date.now,
    snapshot: () => clone({ history, system, pools, apps, t3code, player, streams, recent, freebox, usage, hub, hubHistory, markets, weather, duolingo, pronote, cs2, printer, commits, git }),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start() {
      if (timers.length) return;
      every(1000, () => {
        system = sample(Date.now());
        history.push(system);
        history.shift();
        emit('system', system);
        tickPlayer();
      });
      if (freebox) {
        every(2000, () => {
          freebox.down = fbDown.next();
          freebox.up = fbUp.next();
          freebox.uptime += 2;
          freebox.totalDown += (freebox.down * 1e6 / 8) * 2;
          freebox.totalUp += (freebox.up * 1e6 / 8) * 2;
          freebox.at = Date.now();
          emit('freebox', clone(freebox));
        });
      }
      every(5000, tickStreams);
      every(5000, tickAppUsage);
      every(7000, tickServices);
      every(MINUTE, tickUsage);
      every(75_000, tickGit);
      every(600_000, () => triggerIncident());
    },
    stop() {
      timers.splice(0).forEach(clearInterval);
      clearTimeout(incidentTimer);
    },
    triggerIncident,
  };
}
