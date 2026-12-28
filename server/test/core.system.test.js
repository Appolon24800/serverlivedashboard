import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { create } from '../src/adapters/system.js';

async function makeFixtures() {
  const root = await mkdtemp(path.join(tmpdir(), 'dash-sys-'));
  const proc = path.join(root, 'proc');
  const sys = path.join(root, 'sys');
  await mkdir(path.join(proc, 'spl/kstat/zfs'), { recursive: true });
  await mkdir(path.join(sys, 'class/net/eth0/statistics'), { recursive: true });
  await mkdir(path.join(sys, 'class/hwmon/hwmon0'), { recursive: true });
  await mkdir(path.join(sys, 'class/hwmon/hwmon1'), { recursive: true });

  const files = new Map([
    [`${proc}/stat`, 'cpu  100 0 100 100 0 0 0 0\ncpu0 100 0 100 100 0 0 0 0\ncpu1 100 0 100 100 0 0 0 0\nintr 0\n'],
    [`${proc}/meminfo`, 'MemTotal:  16777216 kB\nMemFree:       1024 kB\nMemAvailable: 4194304 kB\nBuffers: 1 kB\n'],
    [`${proc}/loadavg`, '0.52 0.58 0.59 3/489 12345\n'],
    [`${proc}/uptime`, '123456.78 999999.99\n'],
    [`${proc}/spl/kstat/zfs/arcstats`, 'n_alloc 4 0 0\nsize 4 1073741824 0\nc_min 4 268435456 0\nhits 4 123 0\n'],
    [`${sys}/class/net/eth0/statistics/rx_bytes`, '1000\n'],
    [`${sys}/class/net/eth0/statistics/tx_bytes`, '500\n'],
    [`${sys}/class/hwmon/hwmon0/name`, 'k10temp\n'],
    [`${sys}/class/hwmon/hwmon0/temp1_label`, 'Tdie\n'],
    [`${sys}/class/hwmon/hwmon0/temp1_input`, '47000\n'],
    [`${sys}/class/hwmon/hwmon0/temp2_label`, 'Tctl\n'],
    [`${sys}/class/hwmon/hwmon0/temp2_input`, '48500\n'],
    [`${sys}/class/hwmon/hwmon1/name`, 'coretemp\n'],
    [`${sys}/class/hwmon/hwmon1/temp1_input`, '99000\n'],
  ]);
  for (const [file, content] of files) await writeFile(file, content);
  return { proc, sys };
}

function makeCtx(proc, sys) {
  const events = [];
  return {
    events,
    ctx: {
      env: { HOST_PROC: proc, HOST_SYS: sys, NET_IFACE: 'eth0' },
      publish: (topic, value) => events.push({ topic, value }),
      report: () => {},
      art: {},
      player: {},
    },
  };
}

function waitFor(events, topic, count, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const check = () => {
      if (events.filter((e) => e.topic === topic).length >= count) resolve();
      else if (Date.now() > deadline) reject(new Error('timeout waiting for samples'));
      else setTimeout(check, 50);
    };
    check();
  });
}

test('system adapter parses proc/sys fixtures and prefers Tctl', async (t) => {
  const { proc, sys } = await makeFixtures();
  const { ctx, events } = makeCtx(proc, sys);
  const adapter = create(ctx);
  t.after(() => adapter.stop());

  const first = await adapter.start();
  assert.equal(adapter.name, 'system');
  assert.equal(first.cpu, 0, 'cpu is 0 before a second sample');
  assert.deepEqual(first.cores, [0, 0]);
  assert.equal(first.load, 0.52);
  assert.equal(first.threads, 2, 'threads counts logical CPUs, not running processes');
  assert.equal(first.memTotal, 16);
  assert.equal(first.memUsed, 11.25); // 16 - 4 - 0.75 (ARC reclaimable) GiB
  assert.equal(first.temp, 48.5, 'Tctl label preferred over Tdie');
  assert.equal(first.uptime, 123457);
  assert.equal(first.down, 0, 'no rate before a second sample');

  await writeFile(`${proc}/stat`, 'cpu  200 0 100 100 0 0 0 0\ncpu0 200 0 100 100 0 0 0 0\ncpu1 150 0 100 150 0 0 0 0\nintr 0\n');
  await writeFile(`${sys}/class/net/eth0/statistics/rx_bytes`, '11000\n');
  await writeFile(`${sys}/class/net/eth0/statistics/tx_bytes`, '1500\n');
  await waitFor(events, 'system', 2);
  const second = events.filter((e) => e.topic === 'system').at(-1).value;
  assert.equal(second.cpu, 100);
  assert.deepEqual(second.cores, [100, 50]);
  assert.ok(second.down > 0, `down rate computed, got ${second.down}`);
  assert.ok(second.up > 0, `up rate computed, got ${second.up}`);
});

test('system adapter publishes system and history topics every second', async (t) => {
  const { proc, sys } = await makeFixtures();
  const { ctx, events } = makeCtx(proc, sys);
  const adapter = create(ctx);
  t.after(() => adapter.stop());
  await adapter.start();
  await waitFor(events, 'system', 2);
  assert.ok(events.filter((e) => e.topic === 'history').length >= 2);
});

test('memUsed never goes below zero when ARC is huge', async (t) => {
  const { proc, sys } = await makeFixtures();
  await writeFile(`${proc}/spl/kstat/zfs/arcstats`, 'size 4 16106127360 0\nc_min 4 268435456 0\n');
  const { ctx } = makeCtx(proc, sys);
  const adapter = create(ctx);
  t.after(() => adapter.stop());
  const first = await adapter.start();
  assert.equal(first.memUsed, 0);
});

test('memory by owner needs only the container total, with no virtual machine slice', async (t) => {
  const { proc, sys } = await makeFixtures();
  /* 2 GiB in containers. The NAS runs no VM, so no machine.slice cgroup exists after a reboot. */
  await mkdir(path.join(sys, 'fs/cgroup/docker'), { recursive: true });
  await writeFile(`${sys}/fs/cgroup/docker/memory.current`, String(2 * 1024 ** 3));
  const { ctx } = makeCtx(proc, sys);
  const adapter = create(ctx);
  t.after(() => adapter.stop());
  const first = await adapter.start();
  assert.deepEqual(first.memParts, { apps: 2, arc: 1, system: 13, free: 0 });
  assert.equal(first.memUsed, 15, 'containers and the host, without the ZFS cache');
});

test('memory by owner is null without the container total', async (t) => {
  const { proc, sys } = await makeFixtures();
  const { ctx } = makeCtx(proc, sys);
  const adapter = create(ctx);
  t.after(() => adapter.stop());
  const first = await adapter.start();
  assert.equal(first.memParts, null);
  assert.equal(first.memUsed, 11.25, 'without owners, memory used comes from MemAvailable');
});

test('missing iface and hwmon degrade to zeros and null', async (t) => {
  const { proc, sys } = await makeFixtures();
  const { ctx } = makeCtx(proc, sys);
  ctx.env.NET_IFACE = 'doesnotexist0';
  const { rm } = await import('node:fs/promises');
  await rm(path.join(sys, 'class/hwmon'), { recursive: true, force: true });
  const adapter = create(ctx);
  t.after(() => adapter.stop());
  const first = await adapter.start();
  assert.equal(first.down, 0);
  assert.equal(first.up, 0);
  assert.equal(first.temp, null);
});
