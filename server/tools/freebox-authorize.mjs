#!/usr/bin/env node
'use strict';
import fs from 'node:fs';

const POLL_MS = 2000;
const APP_INFO = {
  app_id: 'server-live-dashboard',
  app_name: 'Server Live Dashboard',
  app_version: '1.0',
  device_name: 'TrueNAS',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

async function httpJson(u, opts = {}) {
  const ctrl = new AbortController();
  const to = setTimeout(() => ctrl.abort(), 10000);
  let res;
  try {
    res = await fetch(u, {
      method: opts.method || 'GET',
      headers: opts.headers || {},
      body: opts.body,
      signal: ctrl.signal,
    });
  } finally {
    clearTimeout(to);
  }
  const data = await res.json().catch(() => null);
  /* /api_version is the one endpoint without the success/result wrapper. */
  if (opts.raw && res.ok && data) return data;
  if (!res.ok || !data || data.success !== true) {
    throw new Error('request failed: HTTP ' + res.status);
  }
  return data.result;
}

async function main() {
  const [routerUrl, outFile] = process.argv.slice(2);
  if (!routerUrl || !outFile) fail('usage: freebox-authorize.mjs <router-url> <output-file>');
  if (fs.existsSync(outFile)) fail('refusing to overwrite existing file: ' + outFile);
  const root = routerUrl.replace(/\/+$/, '');
  const info = await httpJson(root + '/api_version', { raw: true });
  const major = String((info && info.api_version) || '').split('.')[0];
  if (!info || !info.api_base_url || !major) fail('unexpected api_version response');
  const base = root + '/' + String(info.api_base_url).replace(/^\/+|\/+$/g, '') + '/v' + major + '/';
  const auth = await httpJson(base + 'login/authorize/', {
    method: 'POST',
    body: JSON.stringify(APP_INFO),
  });
  if (!auth || !auth.app_token || auth.track_id == null) fail('unexpected authorize response');
  console.log('Please confirm the authorization request on the Freebox front panel.');
  for (;;) {
    const st = await httpJson(base + 'login/authorize/' + auth.track_id);
    const s = st && st.status;
    if (s === 'granted') break;
    if (s === 'denied') fail('authorization denied on the Freebox');
    if (s === 'timeout') fail('authorization timed out');
    await sleep(POLL_MS);
  }
  try {
    fs.writeFileSync(outFile, auth.app_token, { flag: 'wx', mode: 0o600 });
  } catch (e) {
    if (e && e.code === 'EEXIST') fail('refusing to overwrite existing file: ' + outFile);
    throw e;
  }
  console.log('App token written to ' + outFile);
}

main().catch((e) => fail(e && e.message ? e.message : 'error'));
