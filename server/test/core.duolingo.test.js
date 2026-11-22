import assert from 'node:assert/strict';
import { test } from 'node:test';
import { create, parseDuolingo } from '../src/adapters/duolingo.js';
import { makeCtx, waitFor } from './adapters-helpers.js';

function profile(streak, endDate) {
  const currentStreak = endDate === null ? null : { endDate };
  return { users: [{ streak, streakData: { currentStreak } }] };
}

test('Duolingo uses the last streak date for today, including a zero streak', () => {
  const today = '2026-11-22';
  assert.deepEqual(parseDuolingo(profile(24, today), today), { streak: 24, doneToday: true });
  assert.deepEqual(parseDuolingo(profile(24, '2026-11-21'), today), { streak: 24, doneToday: false });
  assert.deepEqual(parseDuolingo(profile(0, null), today), { streak: 0, doneToday: false });
  assert.deepEqual(parseDuolingo(profile(24, undefined), today), { streak: 24, doneToday: null });
  assert.throws(() => parseDuolingo({ users: [] }, today), /profile unavailable/);
});

test('Duolingo keeps the last streak through an outage and restores the daily status on recovery', async (t) => {
  const ctx = makeCtx({ DUOLINGO_USERNAME: 'Example' }, { intervals: { duolingo: 10 } });
  let requests = 0;
  ctx.fetch = async (url) => {
    assert.equal(url.searchParams.get('username'), 'Example');
    const request = ++requests;
    if (request === 2) return new Response(null, { status: 503 });
    return Response.json(profile(request === 1 ? 24 : 25, '2000-01-01'));
  };
  const adapter = create(ctx);
  t.after(() => adapter.stop());
  adapter.start();

  assert.ok(await waitFor(() => ctx.published.length === 3));
  assert.deepEqual(ctx.published.map(({ topic, value }) => [topic, value]), [
    ['duolingo', { streak: 24, doneToday: false, friends: [] }],
    ['duolingo', { streak: 24, doneToday: null, friends: [] }],
    ['duolingo', { streak: 25, doneToday: false, friends: [] }],
  ]);
  assert.deepEqual(ctx.reports.slice(0, 3).map(({ ok }) => ok), [true, false, true]);
});

test('Duolingo loads public names, handles, avatars and daily streak status without requiring every profile', async (t) => {
  const ctx = makeCtx({
    DUOLINGO_USERNAME: 'Example',
    DUOLINGO_FRIENDS: 'Camille, Example, camille, Alex, Sam',
    DUOLINGO_TIMEZONE: 'UTC',
  });
  ctx.fetch = async (url) => {
    switch (url.searchParams.get('username')) {
      case 'Example': return Response.json(profile(24, '2000-01-01'));
      case 'Camille': {
        const body = profile(12, new Date().toISOString().slice(0, 10));
        Object.assign(body.users[0], { name: 'Camille D.', username: 'Camille', picture: '//simg-ssl.duolingo.com/avatar/default_2' });
        return Response.json(body);
      }
      case 'Alex': return Response.json(profile(0, null));
      case 'Sam': return Response.json({ users: [] });
      default: throw new Error('unexpected username');
    }
  };
  const adapter = create(ctx);
  t.after(() => adapter.stop());
  adapter.start();

  assert.ok(await waitFor(() => ctx.published.length === 1));
  assert.deepEqual(ctx.published[0].value, {
    streak: 24,
    doneToday: false,
    friends: [
      { name: 'Camille D.', username: 'Camille', streak: 12, doneToday: true, avatar: '/api/art/a1' },
      { name: 'Alex', username: 'Alex', streak: 0, doneToday: false, avatar: null },
      { name: 'Sam', username: 'Sam', streak: null, doneToday: null, avatar: null },
    ],
  });
  assert.deepEqual(ctx.artCalls.map(({ url }) => url), ['https://simg-ssl.duolingo.com/avatar/default_2/large']);
});
