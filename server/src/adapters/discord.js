'use strict';

const DEFAULT_GATEWAY = 'wss://gateway.discord.gg/?v=10&encoding=json';
const INTENTS = (1 << 0) | (1 << 1) | (1 << 8); // GUILDS | GUILD_VOICE_STATES | GUILD_PRESENCES
const FATAL_CLOSE = new Set([4004, 4010, 4011, 4012, 4013, 4014]);

function create(ctx) {
  const env = ctx.env || {};
  const token = env.DISCORD_BOT_TOKEN;
  const guildId = env.DISCORD_GUILD_ID;
  const channelId = env.DISCORD_VOICE_CHANNEL_ID;
  const gateway = env.DISCORD_GATEWAY_URL || DEFAULT_GATEWAY;
  const configured = Boolean(token && guildId && channelId);
  const WS = ctx.WebSocket || globalThis.WebSocket;

  let ws = null;
  let stopped = false;
  let seq = null;
  let sessionId = null;
  let resumeUrl = null;
  let hbTimer = null;
  let jitterTimer = null;
  let reconnectTimer = null;
  let ackMissed = false;
  let lastPublished = null;
  let failures = 0;
  let channelName = null;
  const members = new Map();
  const voiceStates = new Map();
  const avatarCache = new Map();

  function send(obj) {
    if (ws && ws.readyState === 1) try { ws.send(JSON.stringify(obj)); } catch {}
  }
  function heartbeat() {
    send({ op: 1, d: seq });
    ackMissed = true;
  }
  function clearHeartbeat() {
    if (hbTimer) clearInterval(hbTimer);
    if (jitterTimer) clearTimeout(jitterTimer);
    hbTimer = jitterTimer = null;
  }

  function startHeartbeat(interval) {
    clearHeartbeat();
    jitterTimer = setTimeout(() => {
      heartbeat();
      hbTimer = setInterval(() => { if (ackMissed) reconnect(); else heartbeat(); }, interval);
    }, Math.floor(Math.random() * interval));
  }

  function identify() {
    send({ op: 2, d: { token, intents: INTENTS, properties: { os: 'linux', browser: 'server-live', device: 'server-live' } } });
  }
  function resume() {
    send({ op: 6, d: { token, session_id: sessionId, seq } });
  }

  function reconnect() {
    clearHeartbeat();
    if (ws) { try { ws.close(4000, 'reconnect'); } catch {} try { ws.terminate && ws.terminate(); } catch {} }
    scheduleReconnect();
  }

  function scheduleReconnect() {
    if (stopped || reconnectTimer) return;
    const delay = Math.min(500 * Math.pow(2, Math.min(failures++, 7)), 30000);
    reconnectTimer = setTimeout(() => { reconnectTimer = null; connect(); }, delay);
  }

  function ensureAvatar(m) {
    m.avatarUrl = null;
    const key = m.id + ':' + m.avatarHash;
    if (!avatarCache.has(key)) {
      const p = ctx.art.fetch('https://cdn.discordapp.com/avatars/' + m.id + '/' + m.avatarHash + '.png?size=64').catch(() => null);
      avatarCache.set(key, p);
    }
    avatarCache.get(key).then((u) => { if (!stopped) { m.avatarUrl = u; publishIfNeeded(true); } });
  }

  function rememberUser(u, nick) {
    const cur = members.get(u.id) || {};
    members.set(u.id, {
      id: u.id,
      name: nick || u.global_name || u.username || cur.name || u.id,
      avatarHash: u.avatar != null ? u.avatar : (cur.avatarHash != null ? cur.avatarHash : null),
      game: 'game' in cur ? cur.game : null,
      avatarUrl: 'avatarUrl' in cur ? cur.avatarUrl : undefined,
    });
    const m = members.get(u.id);
    if (m.avatarHash && m.avatarUrl === undefined) ensureAvatar(m);
  }
  function ingestPresence(p) {
    if (!p || !p.user) return;
    const game = (p.activities || []).find((a) => a && a.type === 0);
    const cur = members.get(p.user.id);
    if (cur) cur.game = game ? game.name : null;
    else members.set(p.user.id, { id: p.user.id, name: p.user.global_name || p.user.username || p.user.id, avatarHash: null, game: game ? game.name : null, avatarUrl: null });
  }
  function ingestVoice(v) {
    if (!v || !v.user_id) return;
    if (v.channel_id === channelId) voiceStates.set(v.user_id, v);
    else voiceStates.delete(v.user_id);
  }

  function ingestGuild(g) {
    if (!g || g.id !== guildId) return;
    const ch = (g.channels || []).find((c) => c.id === channelId);
    channelName = ch ? ch.name : channelId;
    voiceStates.clear();
    for (const v of g.voice_states || []) ingestVoice(v);
    for (const m of g.members || []) rememberUser(m.user, m.nick);
    for (const p of g.presences || []) ingestPresence(p);
  }

  function buildValue() {
    const list = [];
    for (const [uid, st] of voiceStates) {
      const m = members.get(uid) || { name: uid, avatarUrl: null, game: null };
      list.push({
        id: uid, name: m.name || uid,
        avatarUrl: m.avatarUrl != null ? m.avatarUrl : null,
        muted: Boolean(st.mute || st.self_mute), deafened: Boolean(st.deaf || st.self_deaf),
        streaming: Boolean(st.self_stream), video: Boolean(st.self_video),
        game: m.game != null ? m.game : null,
      });
    }
    list.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return { configured: true, channel: channelName, members: list };
  }

  function publishIfNeeded(force) {
    const value = buildValue();
    const key = JSON.stringify(value);
    if (force || key !== lastPublished) {
      lastPublished = key;
      ctx.publish('voice', value);
    }
  }

  function handle(msg) {
    if (msg.s != null) seq = msg.s;
    if (msg.t === 'READY') {
      sessionId = msg.d && msg.d.session_id;
      resumeUrl = (msg.d && msg.d.resume_url) || gateway;
      failures = 0;
      ctx.report(true);
    } else if (msg.t === 'GUILD_CREATE') {
      ingestGuild(msg.d);
      publishIfNeeded();
    } else if (msg.t === 'VOICE_STATE_UPDATE') {
      ingestVoice(msg.d);
      const d = msg.d || {};
      if (d.user_id) rememberUser(d.member ? d.member.user : { id: d.user_id }, d.member && d.member.nick);
      publishIfNeeded();
    } else if (msg.t === 'PRESENCE_UPDATE') {
      ingestPresence(msg.d);
      publishIfNeeded();
    }
    if (msg.op === 10) {
      startHeartbeat(msg.d && msg.d.heartbeat_interval);
      if (sessionId && seq != null) resume(); else identify();
    } else if (msg.op === 11) {
      ackMissed = false;
    } else if (msg.op === 9) {
      clearHeartbeat();
      if (!msg.d) { sessionId = null; seq = null; }
      if (!reconnectTimer && !stopped) reconnectTimer = setTimeout(() => { reconnectTimer = null; connect(); }, 3000);
    } else if (msg.op === 7) {
      reconnect();
    } else if (msg.op === 1) {
      heartbeat();
    }
  }

  function connect() {
    if (stopped) return;
    try {
      ws = new WS(sessionId && resumeUrl ? resumeUrl : gateway);
    } catch {
      scheduleReconnect();
      return;
    }
    ws.addEventListener('message', (ev) => {
      try { handle(JSON.parse(ev.data)); } catch {}
    });
    ws.addEventListener('close', (ev) => {
      clearHeartbeat();
      if (stopped) return;
      const code = ev && ev.code;
      if (FATAL_CLOSE.has(code)) {
        stopped = true;
        ctx.report(false, 'discord gateway fatal close code ' + code);
        return;
      }
      scheduleReconnect();
    });
    ws.addEventListener('error', () => {});
  }

  return {
    name: 'discord',
    configured,
    start() {
      if (!configured || stopped) return;
      connect();
    },
    stop() {
      stopped = true;
      clearHeartbeat();
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (ws) { try { ws.close(); } catch {} try { ws.terminate && ws.terminate(); } catch {} }
      ws = null;
    },
  };
}

export { create };
