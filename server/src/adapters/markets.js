/* Crypto and stock quotes with an intraday sparkline, from Yahoo's public chart endpoint. */
const BASE = 'https://query1.finance.yahoo.com/v8/finance/chart';
const POLL_MS = 60_000;
const TIMEOUT_MS = 10_000;
const SPARK_POINTS = 48;

export const INSTRUMENTS = [
  { id: 'BTC', name: 'Bitcoin', symbol: 'BTC-USD', kind: 'crypto' },
  { id: 'LTC', name: 'Litecoin', symbol: 'LTC-USD', kind: 'crypto' },
  { id: 'POL', name: 'Polygon', symbol: 'POL28321-USD', kind: 'crypto' },
  { id: 'GOOGL', name: 'Google', symbol: 'GOOGL', kind: 'stock' },
  { id: 'MSFT', name: 'Microsoft', symbol: 'MSFT', kind: 'stock' },
  { id: 'TSM', name: 'TSMC', symbol: 'TSM', kind: 'stock' },
  { id: 'NVDA', name: 'Nvidia', symbol: 'NVDA', kind: 'stock' },
  { id: 'ANT', name: 'Anthropic', symbol: 'ANT', kind: 'stock' },
  { id: 'META', name: 'Meta', symbol: 'META', kind: 'stock' },
];

function downsample(values, size) {
  if (values.length <= size) return values;
  const out = [];
  for (let i = 0; i < size; i += 1) out.push(values[Math.round((i * (values.length - 1)) / (size - 1))]);
  return out;
}

export function parseQuote(instrument, body, nowMs = Date.now()) {
  const result = body?.chart?.result?.[0];
  const meta = result?.meta;
  const price = Number(meta?.regularMarketPrice);
  if (!Number.isFinite(price)) throw new Error(`no price for ${instrument.id}`);
  const previous = Number(meta.chartPreviousClose ?? meta.previousClose);
  const closes = (result.indicators?.quote?.[0]?.close ?? []).filter((value) => Number.isFinite(value));
  const session = meta.currentTradingPeriod?.regular;
  const nowSeconds = nowMs / 1000;
  const open = instrument.kind === 'crypto'
    || Boolean(session && nowSeconds >= session.start && nowSeconds < session.end);
  return {
    id: instrument.id,
    name: instrument.name,
    kind: instrument.kind,
    price,
    currency: meta.currency || 'USD',
    previous: Number.isFinite(previous) ? previous : null,
    change: Number.isFinite(previous) && previous > 0 ? ((price - previous) / previous) * 100 : null,
    open,
    points: downsample(closes, SPARK_POINTS),
  };
}

export function create(ctx) {
  const httpFetch = ctx.fetch || globalThis.fetch;
  const pollMs = ctx.intervals?.markets ?? POLL_MS;
  const quotes = new Map();
  let timer = null;
  let stopped = false;

  async function readOne(instrument) {
    const url = `${BASE}/${encodeURIComponent(instrument.symbol)}?range=1d&interval=5m`;
    const response = await httpFetch(url, {
      headers: { 'user-agent': 'Mozilla/5.0', accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return parseQuote(instrument, await response.json());
  }

  async function poll() {
    const results = await Promise.allSettled(INSTRUMENTS.map(readOne));
    let failed = 0;
    results.forEach((result) => {
      if (result.status === 'fulfilled') quotes.set(result.value.id, result.value);
      else failed += 1;
    });
    if (quotes.size) ctx.publish('markets', INSTRUMENTS.filter((item) => quotes.has(item.id)).map((item) => quotes.get(item.id)));
    if (failed === INSTRUMENTS.length) ctx.report(false, 'markets: no quotes');
    else ctx.report(true);
  }

  function schedule(delay) {
    if (stopped) return;
    timer = setTimeout(async () => {
      try {
        await poll();
      } catch (error) {
        ctx.report(false, `markets: ${error.message}`);
      }
      schedule(pollMs);
    }, delay);
  }

  return {
    name: 'markets',
    configured: true,
    start() { schedule(0); },
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
