import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPlayer } from '../src/player.js';

function makePlayer() {
  let t = 1_000_000;
  const events = [];
  const player = createPlayer({
    publish: (topic, value) => events.push({ topic, value }),
    now: () => t,
  });
  return {
    player,
    events,
    playerEvents: () => events.filter((e) => e.topic === 'player').map((e) => e.value),
    advance: (ms) => { t += ms; },
    set now(v) { t = v; },
  };
}

const desktop = (over = {}) => ({
  title: 'Desktop Song', artist: 'A', album: 'B', duration: 100, position: 10, playing: true, ...over,
});
const nav = (over = {}) => ({ title: 'Nav Song', artist: 'N', duration: 200, position: 5, playing: true, ...over });

test('playing desktop wins over playing navidrome', () => {
  const { player } = makePlayer();
  player.setNavidrome(nav());
  player.setDesktop(desktop());
  const v = player.get();
  assert.equal(v.source, 'desktop');
  assert.equal(v.title, 'Desktop Song');
});

test('navidrome used when desktop is idle', () => {
  const { player } = makePlayer();
  player.setNavidrome(nav());
  player.setDesktop(desktop({ playing: false }));
  assert.equal(player.get().source, 'navidrome');
});

test('paused desktop under 5 minutes is shown as paused', () => {
  const { player, advance } = makePlayer();
  player.setDesktop(desktop({ playing: false }));
  advance(4 * 60 * 1000);
  const v = player.get();
  assert.equal(v.source, 'desktop');
  assert.equal(v.playing, false);
});

test('paused desktop older than 5 minutes falls back to navidrome', () => {
  const { player, advance } = makePlayer();
  player.setDesktop(desktop({ playing: false }));
  player.setNavidrome(nav());
  advance(5 * 60 * 1000 + 1000);
  const v = player.get();
  assert.equal(v.source, 'navidrome');
});

test('stale playing desktop is demoted to paused, then dropped', () => {
  const { player, advance } = makePlayer();
  player.setDesktop(desktop());
  advance(31 * 1000);
  let v = player.get();
  assert.equal(v.playing, false, 'stale playing report shows as paused');
  advance(5 * 60 * 1000);
  v = player.get();
  assert.equal(v, null, 'desktop expired after 5 minutes without a report');
});

test('stopped report clears the desktop state', () => {
  const { player } = makePlayer();
  player.setDesktop(desktop());
  player.setDesktop(desktop({ stopped: true }));
  assert.equal(player.get(), null);
});

test('publishes only on meaningful change', () => {
  const { player, playerEvents, advance } = makePlayer();
  player.setDesktop(desktop());
  player.setDesktop(desktop({ position: 20 }));
  assert.equal(playerEvents().length, 1, 'position-only change does not republish');
  player.setDesktop(desktop({ playing: false }));
  assert.equal(playerEvents().length, 2, 'playing change republishes');
  player.setNavidrome(nav());
  advance(6 * 60 * 1000);
  player.setDesktop(desktop());
  const events = playerEvents();
  assert.equal(events.length, 4, 'navidrome takeover and new desktop both publish');
  assert.equal(events[2].source, 'navidrome');
  assert.equal(events[3].source, 'desktop');
});

test('published shape matches the contract', () => {
  const { player, playerEvents } = makePlayer();
  player.setDesktop(desktop({ artUrl: '/api/art/abc' }));
  assert.deepEqual(Object.keys(playerEvents()[0]).sort(), [
    'album', 'artUrl', 'artist', 'at', 'duration', 'playing', 'position', 'source', 'title',
  ]);
});
