'use strict';

const QUERY = `query($q: String!) {
  search(query: $q, type: ISSUE, first: 10) {
    nodes {
      ... on PullRequest {
        id
        number
        title
        state
        isDraft
        createdAt
        mergedAt
        repository { nameWithOwner }
        author { login }
      }
    }
  }
  viewer {
    contributionsCollection {
      contributionCalendar {
        weeks { contributionDays { date contributionCount } }
      }
    }
  }
}`;

function prState(pr) {
  if (pr.state === 'MERGED') return 'merged';
  if (pr.state === 'OPEN') return pr.isDraft ? 'draft' : 'open';
  return null; // closed without merging: omitted
}

function trimToMonday(days) {
  const idx = days.findIndex((d) => {
    const wd = new Date(d.date + 'T00:00:00Z').getUTCDay();
    return wd === 1;
  });
  return idx >= 0 ? days.slice(idx) : days;
}

function create(ctx) {
  const env = ctx.env || {};
  const token = env.GITHUB_TOKEN;
  const login = env.GITHUB_LOGIN;
  const apiUrl = env.GITHUB_API_URL || 'https://api.github.com/graphql';
  const configured = Boolean(token && login);
  const iv = Object.assign({ git: 300000 }, ctx.intervals);

  let timer = null;
  let inFlight = false;
  let failures = 0;
  let lastOk = null;
  let stopped = false;

  function note(ok, message) {
    if (ok) { if (lastOk !== true) { ctx.report(true); lastOk = true; } }
    else { lastOk = false; ctx.report(false, message); }
  }

  async function poll() {
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 15000);
    let res;
    try {
      res = await fetch(apiUrl, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ query: QUERY, variables: { q: 'author:' + login + ' is:pr sort:updated-desc' } }),
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(to);
    }
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const body = await res.json();
    if (body.errors && body.errors.length) throw new Error('graphql error: ' + body.errors[0].message);
    const data = body.data || {};
    const nodes = (((data.search || {}).nodes) || []);
    const prs = [];
    for (const pr of nodes) {
      const state = prState(pr);
      if (!state) continue;
      if (pr.author && pr.author.login && pr.author.login.toLowerCase() !== String(login).toLowerCase()) continue;
      prs.push({
        id: pr.id,
        repo: pr.repository ? pr.repository.nameWithOwner : '',
        number: pr.number,
        title: pr.title,
        state,
        at: Date.parse(pr.mergedAt || pr.createdAt) || null,
      });
      if (prs.length === 4) break;
    }
    const calendar = (((((data.viewer || {}).contributionsCollection) || {}).contributionCalendar) || {}).weeks;
    let days = [];
    if (Array.isArray(calendar)) {
      for (const week of calendar) {
        for (const day of (week && week.contributionDays) || []) {
          days.push({ date: day.date, count: day.contributionCount || 0 });
        }
      }
    }
    days = trimToMonday(days);
    ctx.publish('git', { prs, days });
  }

  function schedule(ms, firstDelay) {
    if (stopped) return;
    const backoff = firstDelay ?? (failures ? Math.min(ms * Math.pow(2, failures), 3600000) : ms);
    timer = setTimeout(async () => {
      if (stopped) return;
      if (!inFlight) {
        inFlight = true;
        try {
          await poll();
          failures = 0;
          note(true);
        } catch (e) {
          failures = Math.min(failures + 1, 5);
          note(false, 'github poll failed: ' + (e && e.message ? e.message : 'error'));
        }
        inFlight = false;
      }
      schedule(ms);
    }, backoff);
  }

  return {
    name: 'github',
    configured,
    start() {
      if (!configured || stopped) return;
      schedule(iv.git, 0);
    },
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}

export { create };
