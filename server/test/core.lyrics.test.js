import assert from 'node:assert/strict';
import { test } from 'node:test';
import { songOf } from '../../nowplaying.js';

test('Missing lyrics and provider markers leave the cover on its own', () => {
  for (const value of [undefined, ' ', '♪', '[Instrumental]', 'No lyrics available', 'Instrumental\n[Instrumental]']) {
    assert.equal(songOf({ lines: [{ value }] }, 180).lines.length, 0);
  }
  assert.equal(songOf(null, 180).lines.length, 0);
  assert.equal(songOf({ lines: [{ value: 'An instrumental part of me' }] }, 180).lines.length, 1);
});

test('Karaoke keeps combining marks together and lets the browser shape RTL and long runs', () => {
  const values = ['か\u3099きく。', 'مرحبا بالعالم', 'สวัสดีตอนเช้าวันนี้อากาศดีมาก', '안녕'];
  const { lines } = songOf({ synced: true, lines: values.map((value, i) => ({ value, start: i * 4000 })) }, 20);
  assert.deepEqual(lines.map(line => line.text), values);
  assert.deepEqual(lines[0].words.map(word => word.text), ['か\u3099', 'き', 'く。']);
  assert.deepEqual(lines[1].words, []);
  assert.deepEqual(lines[2].words, []);
  assert.equal(lines[3].words.length, 2);
});
