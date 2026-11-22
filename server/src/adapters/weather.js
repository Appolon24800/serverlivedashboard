/* Current weather and a short forecast from Open-Meteo. Coordinates come from the environment,
   defaulting to the tablet's home at 114 Traverse Le Méée, Marseille 8e. */
const BASE = 'https://api.open-meteo.com/v1/forecast';
const DEFAULT_PLACE = { lat: '43.2442', lon: '5.3942', label: 'Marseille 8e' };
const POLL_MS = 10 * 60_000;
const RETRY_MS = 60_000;
const TIMEOUT_MS = 10_000;

export function parseWeather(body, label) {
  const now = body?.current;
  const daily = body?.daily;
  if (!now || !Array.isArray(daily?.time)) throw new Error('unexpected response');
  return {
    label,
    temp: now.temperature_2m,
    feels: now.apparent_temperature,
    humidity: now.relative_humidity_2m,
    wind: now.wind_speed_10m,
    code: now.weather_code,
    isDay: now.is_day === 1,
    sunrise: daily.sunrise?.[0] ?? null,
    sunset: daily.sunset?.[0] ?? null,
    days: daily.time.map((date, index) => ({
      date,
      code: daily.weather_code[index],
      max: daily.temperature_2m_max[index],
      min: daily.temperature_2m_min[index],
      rain: daily.precipitation_probability_max?.[index] ?? null,
    })),
  };
}

export function create(ctx) {
  const env = ctx.env || {};
  const latitude = Number(env.WEATHER_LAT ?? DEFAULT_PLACE.lat);
  const longitude = Number(env.WEATHER_LON ?? DEFAULT_PLACE.lon);
  const label = env.WEATHER_LABEL || DEFAULT_PLACE.label;
  const configured = Number.isFinite(latitude) && Number.isFinite(longitude);
  const httpFetch = ctx.fetch || globalThis.fetch;
  const pollMs = ctx.intervals?.weather ?? POLL_MS;
  let timer = null;
  let stopped = false;

  async function poll() {
    const query = new URLSearchParams({
      latitude: String(latitude),
      longitude: String(longitude),
      current: 'temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,is_day',
      daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset',
      timezone: env.WEATHER_TIMEZONE || 'Europe/Paris',
      forecast_days: '5',
    });
    const response = await httpFetch(`${BASE}?${query}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    ctx.publish('weather', parseWeather(await response.json(), label));
  }

  function schedule(delay) {
    if (stopped) return;
    timer = setTimeout(async () => {
      let next = pollMs;
      try {
        await poll();
        ctx.report(true);
      } catch (error) {
        next = Math.min(pollMs, RETRY_MS);
        ctx.report(false, `weather: ${error.message}`);
      }
      schedule(next);
    }, delay);
  }

  return {
    name: 'weather',
    configured,
    start() { if (configured) schedule(0); },
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
