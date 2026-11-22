import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseQuote } from '../src/adapters/markets.js';
import { parseWeather, create as createWeather } from '../src/adapters/weather.js';
import { parseCs2 } from '../src/adapters/cs2.js';
import { parseCommits, create as createPerseus } from '../src/adapters/perseus.js';
import {
  connectPacket, publishPacket, publishPayload, readPackets, toPrinter, create as createBambu,
} from '../src/adapters/bambu.js';
import { createWake } from '../src/wake.js';

test('quotes report the change, session state and clean sparkline', () => {
  const quote = parseQuote({ id: 'NVDA', name: 'Nvidia', kind: 'stock' }, {
    chart: { result: [{
      meta: { regularMarketPrice: 110, chartPreviousClose: 100, currency: 'USD', currentTradingPeriod: { regular: { start: 10, end: 20 } } },
      indicators: { quote: [{ close: [100, null, 105, 110] }] },
    }] },
  }, 15_000);
  assert.equal(quote.change, 10);
  assert.equal(quote.open, true);
  assert.deepEqual(quote.points, [100, 105, 110]);
});

test('weather is shaped and defaults to the home location', () => {
  const weather = parseWeather({
    current: { temperature_2m: 14, apparent_temperature: 12, relative_humidity_2m: 60, weather_code: 3, wind_speed_10m: 20, is_day: 1 },
    daily: { time: ['2026-11-21'], weather_code: [3], temperature_2m_max: [16], temperature_2m_min: [9], precipitation_probability_max: [10], sunrise: ['s'], sunset: ['e'] },
  }, 'Town');
  assert.equal(weather.label, 'Town');
  assert.equal(weather.days[0].max, 16);
  assert.equal(createWeather({ env: {}, publish() {}, report() {} }).configured, true);
  assert.equal(createWeather({ env: { WEATHER_LAT: 'not-a-number' }, publish() {}, report() {} }).configured, false);
});

test('CS2 reads the public branch time', () => {
  assert.deepEqual(parseCs2({ data: { 730: { depots: { branches: { public: { timeupdated: '100', buildid: '7' } } } } } }), { updatedAt: 100000, buildId: '7' });
  assert.throws(() => parseCs2({ data: {} }));
});

test('perseus commits map to the dashboard shape and proxy avatars', async () => {
  const body = [
    {
      sha: 'a59c40ea99667c0044292280f59871bfdf3e145a',
      author: { login: 'appolon', avatar_url: 'https://avatars.example/u/1.jpg' },
      commit: { message: 'First line\n\nbody', author: { name: 'Appolon', date: '2026-11-21T12:00:00Z' } },
    },
    { sha: 'b59c40ea99667c0044292280f59871bfdf3e145a', author: null, commit: { message: 'No github account', author: { name: 'Vikou', date: '2026-11-20T12:00:00Z' } } },
  ];
  const commits = parseCommits(body);
  assert.equal(commits[0].sha, 'a59c40e');
  assert.equal(commits[0].message, 'First line');
  assert.equal(commits[0].author, 'appolon');
  assert.equal(commits[0].at, Date.parse('2026-11-21T12:00:00Z'));
  assert.equal(commits[1].author, 'Vikou');
  assert.equal(commits[1].avatarUrl, null);

  const published = [];
  const ctx = {
    env: { PERSEUS_TOKEN: 't' },
    publish(topic, value) { published.push({ topic, value }); },
    report() {},
    art: { async fetch(url) { assert.match(url, /^https:\/\/avatars\.example\//); return '/api/art/av1'; } },
    fetch: async (url, options) => {
      assert.match(url, /repos\/ripbozodesbgs\/perseus\/commits\?sha=main&per_page=12$/);
      assert.equal(options.headers.authorization, 'Bearer t');
      return { ok: true, status: 200, json: async () => body };
    },
  };
  const adapter = createPerseus(ctx);
  assert.equal(adapter.configured, true);
  adapter.start();
  await new Promise((resolve) => setTimeout(resolve, 50));
  adapter.stop();
  assert.equal(published.length, 1);
  assert.equal(published[0].topic, 'commits');
  assert.equal(published[0].value.commits[0].avatar, '/api/art/av1');
  assert.equal(published[0].value.commits[1].avatar, null);
});

test('MQTT packets survive being split across reads', () => {
  const wire = Buffer.concat([publishPacket('device/x/report', '{"print":{"layer_num":4}}'), connectPacket('c', 'u', 'p')]);
  const first = readPackets(wire.subarray(0, 9));
  assert.equal(first.packets.length, 0);
  const all = readPackets(Buffer.concat([first.rest, wire.subarray(9)]));
  assert.equal(all.packets.length, 2);
  assert.equal(JSON.parse(publishPayload(all.packets[0])).print.layer_num, 4);
  assert.equal(all.rest.length, 0);
});

test('printer status gives model, layers left, speed and ETA, and hides when idle', () => {
  const printer = toPrinter({
    gcode_state: 'RUNNING', subtask_name: 'plates/Benchy.gcode.3mf', mc_percent: 40, layer_num: 80,
    total_layer_num: 200, mc_remaining_time: 90, spd_lvl: 3, spd_mag: 124,
  }, 1000);
  assert.equal(printer.model, 'Benchy');
  assert.equal(printer.layersLeft, 120);
  assert.equal(printer.speed, 'Sport');
  assert.equal(printer.speedPercent, 124);
  assert.equal(printer.etaAt, 1000 + 90 * 60000);
  assert.equal(toPrinter({ gcode_state: 'IDLE' }), null);
  assert.equal(createBambu({ env: { BAMBU_HOST: 'h' }, publish() {}, report() {} }).configured, false);
});

test('wake needs the token and reaches a waiting tablet once', async () => {
  const wake = createWake({ token: 'right', waitMs: 1000 });
  assert.equal(wake.authorized('Bearer wrong'), false);
  assert.equal(wake.authorized(undefined), false);
  assert.equal(wake.authorized('Bearer right'), true);
  const waiting = wake.wait('');
  const { id, listeners } = wake.trigger();
  assert.equal(listeners, 1);
  assert.deepEqual(await waiting, { id });
  assert.equal(wake.trigger().id, id);
  const quiet = createWake({ token: 'right', waitMs: 5 });
  assert.deepEqual(await quiet.wait(''), {});
});

test('a handled or old wake never rings again, and stop reaches the tablet', async () => {
  let clock = 0;
  const wake = createWake({ token: 't', now: () => clock, waitMs: 5 });
  const { id } = wake.trigger();
  assert.deepEqual(await wake.wait(id), {});
  clock = 61_000;
  assert.deepEqual(await wake.wait(''), {});
  const second = wake.trigger();
  wake.stop();
  assert.deepEqual(await wake.wait(second.id), { stop: true });
});
