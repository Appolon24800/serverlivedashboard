'use strict';
import test from 'node:test';
import assert from 'node:assert';
import { create } from '../src/adapters/github.js';
import { jsonServer, makeCtx, waitFor } from './adapters-helpers.js';

const FIXTURE = {
  data: {
    search: {
      nodes: [
        {
          id: 'PR_1', number: 101, title: 'Add pools', state: 'MERGED', isDraft: false,
          createdAt: '2026-11-01T10:00:00Z', mergedAt: '2026-11-03T10:00:00Z',
          repository: { nameWithOwner: 'me/homedash' }, author: { login: 'me' },
        },
        {
          id: 'PR_2', number: 102, title: 'WIP streams', state: 'OPEN', isDraft: true,
          createdAt: '2026-11-05T10:00:00Z', mergedAt: null,
          repository: { nameWithOwner: 'me/homedash' }, author: { login: 'me' },
        },
        {
          id: 'PR_3', number: 103, title: 'Closed not merged', state: 'CLOSED', isDraft: false,
          createdAt: '2026-10-01T10:00:00Z', mergedAt: null,
          repository: { nameWithOwner: 'me/other' }, author: { login: 'me' },
        },
        {
          id: 'PR_4', number: 104, title: 'Open pr', state: 'OPEN', isDraft: false,
          createdAt: '2026-11-06T10:00:00Z', mergedAt: null,
          repository: { nameWithOwner: 'me/third' }, author: { login: 'me' },
        },
        {
          id: 'PR_5', number: 105, title: 'Second merged', state: 'MERGED', isDraft: false,
          createdAt: '2026-11-02T10:00:00Z', mergedAt: '2026-11-04T10:00:00Z',
          repository: { nameWithOwner: 'me/homedash' }, author: { login: 'me' },
        },
        {
          id: 'PR_6', number: 106, title: 'Someone else', state: 'OPEN', isDraft: false,
          createdAt: '2026-11-07T10:00:00Z', mergedAt: null,
          repository: { nameWithOwner: 'me/homedash' }, author: { login: 'notme' },
        },
      ],
    },
    viewer: {
      contributionsCollection: {
        contributionCalendar: {
          weeks: [
            { contributionDays: [
              { date: '2026-10-29', contributionCount: 1 }, // Thursday
              { date: '2026-10-30', contributionCount: 2 },
              { date: '2026-10-31', contributionCount: 3 },
              { date: '2026-11-01', contributionCount: 4 },
              { date: '2026-11-02', contributionCount: 5 }, // Monday
            ] },
            { contributionDays: [{ date: '2026-11-03', contributionCount: 6 }] },
          ],
        },
      },
    },
  },
};

test('github maps prs, omits closed-unmerged, trims days to monday', async () => {
  const server = jsonServer({
    '/graphql': (req, res, url, body, bodies) => {
      bodies.push({ auth: req.headers.authorization, body: JSON.parse(body) });
      return FIXTURE;
    },
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const ctx = makeCtx({
    GITHUB_TOKEN: 'gh-token-9',
    GITHUB_LOGIN: 'me',
    GITHUB_API_URL: 'http://127.0.0.1:' + server.address().port + '/graphql',
  }, { intervals: { git: 60 } });
  const adapter = create(ctx);
  assert.equal(adapter.configured, true);
  adapter.start();
  assert.ok(await waitFor(() => ctx.published.length > 0));
  const v = ctx.published[0].value;
  assert.equal(v.prs.length, 4);
  assert.ok(!v.prs.some((p) => p.title === 'Closed not merged'));
  assert.ok(!v.prs.some((p) => p.title === 'Someone else'));
  assert.deepEqual(v.prs[0], {
    id: 'PR_1', repo: 'me/homedash', number: 101, title: 'Add pools',
    state: 'merged', at: Date.parse('2026-11-03T10:00:00Z'),
  });
  assert.equal(v.prs[1].state, 'draft');
  assert.equal(v.prs[2].state, 'open');
  assert.equal(v.prs[3].state, 'merged');
  assert.deepEqual(v.days, [
    { date: '2026-11-02', count: 5 },
    { date: '2026-11-03', count: 6 },
  ]);
  assert.equal(server.bodies[0].auth, 'Bearer gh-token-9');
  assert.ok(server.bodies[0].body.query.includes('contributionCalendar'));
  assert.deepEqual(server.bodies[0].body.variables, { q: 'author:me is:pr sort:updated-desc' });
  adapter.stop();
  await new Promise((r) => server.close(r));
});

test('github errors carry no token and graphql errors reported', async () => {
  const server = jsonServer({
    '/graphql': () => ({ errors: [{ message: 'Bad credentials' }] }),
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const ctx = makeCtx({
    GITHUB_TOKEN: 'super-secret-gh',
    GITHUB_LOGIN: 'me',
    GITHUB_API_URL: 'http://127.0.0.1:' + server.address().port + '/graphql',
  }, { intervals: { git: 60 } });
  const adapter = create(ctx);
  adapter.start();
  const fails = () => ctx.reports.filter((r) => !r.ok);
  assert.ok(await waitFor(() => fails().length > 0), 'expected failure report');
  for (const r of fails()) {
    assert.ok(!String(r.msg).includes('super-secret-gh'), 'token leaked');
    assert.ok(String(r.msg).includes('Bad credentials'));
  }
  assert.equal(ctx.published.length, 0);
  adapter.stop();
  await new Promise((r) => server.close(r));
});

test('github unconfigured without env', () => {
  const ctx = makeCtx({ GITHUB_TOKEN: 'x' });
  const adapter = create(ctx);
  assert.equal(adapter.configured, false);
  adapter.start();
  adapter.stop();
  assert.equal(ctx.published.length, 0);
});
