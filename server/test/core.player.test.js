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
  advance(10_000);
  player.setDesktop(desktop({ position: 20 }));
  assert.equal(playerEvents().length, 1, 'position that follows playback does not republish');
  player.setDesktop(desktop({ playing: false, position: 20 }));
  assert.equal(playerEvents().length, 2, 'playing change republishes');
  player.setNavidrome(nav());
  advance(6 * 60 * 1000);
  player.setDesktop(desktop());
  const events = playerEvents();
  assert.equal(events.length, 4, 'navidrome takeover and new desktop both publish');
  assert.equal(events[2].source, 'navidrome');
  assert.equal(events[3].source, 'desktop');
});

test('a seek republishes the new position', () => {
  const { player, playerEvents, advance } = makePlayer();
  player.setDesktop(desktop({ position: 10 }));
  advance(5_000);
  player.setDesktop(desktop({ position: 90 }));
  assert.equal(playerEvents().length, 2, 'forward seek republishes');
  assert.equal(playerEvents()[1].position, 90);
  advance(1_000);
  player.setDesktop(desktop({ position: 30 }));
  assert.equal(playerEvents().length, 3, 'backward seek republishes');
  player.setDesktop(desktop({ playing: false, position: 30 }));
  advance(60_000);
  player.setDesktop(desktop({ playing: false, position: 30 }));
  assert.equal(playerEvents().length, 4, 'a paused position does not drift');
});

test('paused navidrome is shown when nothing plays', () => {
  const { player } = makePlayer();
  player.setNavidrome(nav({ playing: false, position: 42 }));
  const v = player.get();
  assert.equal(v.source, 'navidrome');
  assert.equal(v.playing, false);
  assert.equal(v.position, 42);
  player.setDesktop(desktop({ playing: false }));
  assert.equal(player.get().source, 'desktop', 'paused desktop ranks above paused navidrome');
});

test('published shape matches the contract', () => {
  const { player, playerEvents } = makePlayer();
  player.setDesktop(desktop({ artUrl: '/api/art/abc' }));
  assert.deepEqual(Object.keys(playerEvents()[0]).sort(), [
    'album', 'artUrl', 'artist', 'at', 'duration', 'id', 'lyrics', 'lyricsLoading', 'playing', 'position', 'source', 'title',
  ]);
  assert.equal(playerEvents()[0].id, null);
  assert.equal(playerEvents()[0].lyrics, null);
  assert.equal(playerEvents()[0].lyricsLoading, false);
});

test('lyrics that arrive for the same song are published once', () => {
  const { player, playerEvents, advance } = makePlayer();
  const lyrics = { synced: true, lang: 'en', lines: [{ start: 1000, value: 'La la' }] };
  player.setNavidrome(nav({ id: 'song-1', lyrics: null, lyricsLoading: true }));
  advance(1000);
  player.setNavidrome(nav({ id: 'song-1', lyrics }));
  advance(1000);
  player.setNavidrome(nav({ id: 'song-1', lyrics }));
  assert.equal(playerEvents().length, 2, 'the same lyrics object is not a change');
  assert.equal(playerEvents()[0].lyricsLoading, true);
  assert.equal(playerEvents()[1].lyrics, lyrics);
  assert.equal(playerEvents()[1].lyricsLoading, false);
  assert.equal(playerEvents()[1].id, 'song-1');
  advance(1000);
  player.setNavidrome(nav({ id: 'song-2', lyrics: null }));
  assert.equal(playerEvents().length, 3, 'a new song publishes');
  assert.equal(playerEvents()[2].id, 'song-2');
});

test('lyrics on their way are announced once, and their arrival or miss ends it', () => {
  const { player, playerEvents, advance } = makePlayer();
  player.setNavidrome(nav({ id: 'song-1', lyrics: null, lyricsLoading: true }));
  advance(1000);
  player.setNavidrome(nav({ id: 'song-1', lyrics: null, lyricsLoading: true }));
  assert.equal(playerEvents().length, 1, 'a poll during the request is not a change');

  advance(1000);
  player.setNavidrome(nav({ id: 'song-1', lyrics: null, lyricsLoading: false }));
  assert.equal(playerEvents().length, 2, 'a song without lyrics publishes the miss');
  assert.equal(playerEvents()[1].lyricsLoading, false);
  assert.equal(playerEvents()[1].lyrics, null);

  advance(1000);
  player.setNavidrome(nav({ id: 'song-2', lyrics: null, lyricsLoading: true }));
  advance(1000);
  player.setNavidrome(nav({ id: 'song-2', lyrics: { synced: false, lang: null, lines: [] }, lyricsLoading: false }));
  assert.equal(playerEvents().length, 4);
  assert.equal(playerEvents()[2].lyricsLoading, true);
  assert.equal(playerEvents()[3].lyricsLoading, false);
});

test('a desktop report of the same song carries its lyrics', () => {
  const { player } = makePlayer();
  const lyrics = { synced: false, lang: null, lines: [{ value: 'Line' }] };
  player.setNavidrome(nav({ id: 'song-9', title: 'Same Song', artist: 'Someone', lyrics: null, lyricsLoading: true }));
  player.setDesktop(desktop({ title: ' same song ', artist: 'SOMEONE' }));
  let v = player.get();
  assert.equal(v.source, 'desktop');
  assert.equal(v.id, 'song-9');
  assert.equal(v.lyrics, null, 'the lyrics are still on their way');
  assert.equal(v.lyricsLoading, true);

  player.setNavidrome(nav({ id: 'song-9', title: 'Same Song', artist: 'Someone', lyrics }));
  v = player.get();
  assert.equal(v.lyrics, lyrics);
  assert.equal(v.lyricsLoading, false);

  player.setNavidrome(nav({ id: 'song-9', title: 'Same Song', artist: 'Someone', lyrics: null, lyricsLoading: true }));
  player.setDesktop(desktop({ title: 'Other Song', artist: 'Someone' }));
  v = player.get();
  assert.equal(v.id, null, 'another song gets no lyrics');
  assert.equal(v.lyrics, null);
  assert.equal(v.lyricsLoading, false, 'nor the wait for them');
});
