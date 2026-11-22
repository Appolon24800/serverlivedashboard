'use strict';
import test from 'node:test';
import assert from 'node:assert';
import { create } from '../src/adapters/discord.js';
import { createWsServer, makeCtx, waitFor, sleep } from './adapters-helpers.js';

const GUILD = 'g1';
const CHANNEL = 'ch-voice';
const TOKEN = 'bot-token-secret';

function guildCreate() {
  return {
    op: 0, t: 'GUILD_CREATE', s: 2,
    d: {
      id: GUILD,
      channels: [{ id: CHANNEL, name: 'Lounge' }],
      voice_states: [
        { user_id: 'u1', channel_id: CHANNEL, mute: false, self_mute: true, deaf: false, self_deaf: false, self_stream: true, self_video: false },
        { user_id: 'u2', channel_id: CHANNEL, mute: false, self_mute: false, deaf: false, self_deaf: false, self_stream: false, self_video: true },
        { user_id: 'u3', channel_id: 'other', mute: false, self_mute: false, deaf: false, self_deaf: false },
      ],
      members: [
        { user: { id: 'u1', username: 'u1name', global_name: 'Global One', avatar: 'av1' }, nick: 'Nickster' },
        { user: { id: 'u2', username: 'plainuser', avatar: null } },
      ],
      presences: [
        { user: { id: 'u1' }, activities: [{ type: 0, name: 'Baldur' }, { type: 2, name: 'Spotify' }] },
        { user: { id: 'u2' }, activities: [{ type: 1, name: 'Stream' }] },
      ],
    },
  };
}

function env(port) {
  return {
    DISCORD_BOT_TOKEN: TOKEN,
    DISCORD_GUILD_ID: GUILD,
    DISCORD_VOICE_CHANNEL_ID: CHANNEL,
    DISCORD_GATEWAY_URL: 'ws://127.0.0.1:' + port,
  };
}

test('discord identifies, maps voice payload, publishes only on change', async () => {
  const got = { identify: null, count: 0 };
  const { server, conns } = createWsServer((conn) => {
    got.count++;
    conn.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 60000 } }));
    conn.on('message', (raw) => {
      const m = JSON.parse(raw);
      if (m.op === 2) got.identify = m.d;
      if (m.op === 6) got.resume = m.d;
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const ctx = makeCtx(env(server.address().port));
  const adapter = create(ctx);
  assert.equal(adapter.configured, true);
  adapter.start();
  const conn = () => conns[conns.length - 1];
  assert.ok(await waitFor(() => got.identify));
  assert.equal(got.identify.token, TOKEN);
  assert.equal(got.identify.intents, (1 << 0) | (1 << 1) | (1 << 8));
  conn().send(JSON.stringify({ op: 0, t: 'READY', s: 1, d: { session_id: 'sess1', resume_url: 'ws://127.0.0.1:' + server.address().port } }));
  conn().send(JSON.stringify(guildCreate()));
  assert.ok(await waitFor(() => ctx.published.length > 0));
  let v = ctx.published[ctx.published.length - 1].value;
  assert.equal(v.channel, 'Lounge');
  assert.equal(v.members.length, 2);
  const u1 = v.members.find((m) => m.id === 'u1');
  const u2 = v.members.find((m) => m.id === 'u2');
  assert.equal(u1.name, 'Nickster');
  assert.equal(u1.muted, true);
  assert.equal(u1.deafened, false);
  assert.equal(u1.streaming, true);
  assert.equal(u1.video, false);
  assert.equal(u1.game, 'Baldur');
  assert.equal(u2.name, 'plainuser');
  assert.equal(u2.game, null);
  assert.equal(u2.video, true);
  assert.ok(await waitFor(() => u1Avatar(ctx) === '/api/art/a1'), 'avatar art');
  const after = ctx.published.length;
  conn().send(JSON.stringify(guildCreate())); // no change
  await sleep(120);
  assert.equal(ctx.published.length, after, 'must not republish unchanged state');
  conn().send(JSON.stringify({ op: 0, t: 'VOICE_STATE_UPDATE', s: 3, d: { user_id: 'u2', channel_id: null } }));
  assert.ok(await waitFor(() => lastVoice(ctx).members.length === 1));
  conn().send(JSON.stringify({ op: 0, t: 'PRESENCE_UPDATE', s: 4, d: { user: { id: 'u1' }, activities: [{ type: 0, name: 'New Game' }] } }));
  assert.ok(await waitFor(() => lastVoice(ctx).members.find((m) => m.id === 'u1').game === 'New Game'));
  assert.ok(ctx.reports.some((r) => r.ok));
  adapter.stop();
  await new Promise((r) => server.close(r));
});

function lastVoice(ctx) {
  const xs = ctx.published.filter((p) => p.topic === 'voice');
  return xs[xs.length - 1].value;
}
function u1Avatar(ctx) {
  const m = lastVoice(ctx).members.find((x) => x.id === 'u1');
  return m && m.avatarUrl;
}

test('discord fatal close 4004 does not reconnect and hides token', async () => {
  const { server, conns } = createWsServer((conn) => {
    conn.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 60000 } }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const ctx = makeCtx(env(server.address().port));
  const adapter = create(ctx);
  adapter.start();
  assert.ok(await waitFor(() => conns.length === 1));
  conns[0].sendClose(4004);
  assert.ok(await waitFor(() => ctx.reports.some((r) => !r.ok)), 'expected fatal report');
  const msg = ctx.reports.find((r) => !r.ok).msg;
  assert.ok(!String(msg).includes(TOKEN), 'token leaked');
  await sleep(400);
  assert.equal(conns.length, 1, 'must not reconnect after fatal close');
  adapter.stop();
  await new Promise((r) => server.close(r));
});

test('discord resumes after non-fatal close', async () => {
  const seen = { identify: 0, resume: null };
  const { server, conns } = createWsServer((conn) => {
    conn.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 60000 } }));
    conn.on('message', (raw) => {
      const m = JSON.parse(raw);
      if (m.op === 2) seen.identify++;
      if (m.op === 6) seen.resume = m.d;
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const ctx = makeCtx(env(server.address().port));
  const adapter = create(ctx);
  adapter.start();
  assert.ok(await waitFor(() => seen.identify === 1));
  conns[0].send(JSON.stringify({ op: 0, t: 'READY', s: 5, d: { session_id: 's9', resume_url: 'ws://127.0.0.1:' + server.address().port } }));
  conns[0].close();
  assert.ok(await waitFor(() => conns.length === 2), 'expected reconnect');
  assert.ok(await waitFor(() => seen.resume), 'expected RESUME after reconnect');
  assert.equal(seen.resume.session_id, 's9');
  assert.equal(seen.resume.seq, 5);
  adapter.stop();
  await new Promise((r) => server.close(r));
});

test('discord unconfigured without env', () => {
  const ctx = makeCtx({ DISCORD_BOT_TOKEN: 'x' });
  const adapter = create(ctx);
  assert.equal(adapter.configured, false);
  adapter.start();
  adapter.stop();
  assert.equal(ctx.published.length, 0);
});
