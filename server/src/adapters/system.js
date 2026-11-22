import { readFile, readdir } from 'node:fs/promises';

const POLL_MS = 1000;
const KIB = 1024;
const GB = KIB * KIB * KIB;

async function text(file) {
  try {
    return await readFile(file, 'utf8');
  } catch {
    return null;
  }
}

function pct(prevTotal, prevIdle, total, idle) {
  const dTotal = total - prevTotal;
  const dIdle = idle - prevIdle;
  if (dTotal <= 0) return 0;
  return Math.min(100, Math.max(0, ((dTotal - dIdle) / dTotal) * 100));
}

function round(v, digits) {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

function parseStat(content) {
  if (!content) return null;
  let total = 0;
  let idle = 0;
  const cores = [];
  for (const line of content.split('\n')) {
    const m = /^(cpu\d*)\s+(.*)$/.exec(line);
    if (!m) continue;
    const v = m[2].trim().split(/\s+/).map(Number);
    const cIdle = (v[3] || 0) + (v[4] || 0);
    let cTotal = 0;
    for (let i = 0; i < 8 && i < v.length; i += 1) cTotal += v[i] || 0;
    if (m[1] === 'cpu') {
      total = cTotal;
      idle = cIdle;
    } else {
      cores.push({ total: cTotal, idle: cIdle });
    }
  }
  return { total, idle, cores };
}

function parseMeminfo(content) {
  const out = {};
  if (!content) return out;
  for (const line of content.split('\n')) {
    const m = /^(\w+):\s+(\d+)\s*kB/.exec(line);
    if (m) out[m[1]] = Number(m[2]) * KIB;
  }
  return out;
}

function arcReclaimable(arcstatsText) {
  if (!arcstatsText) return 0;
  const get = (key) => {
    const m = new RegExp(`^${key}\\s+\\d+\\s+(\\d+)`, 'm').exec(arcstatsText);
    return m ? Number(m[1]) : null;
  };
  const size = get('size');
  const cMin = get('c_min');
  if (size == null || cMin == null) return 0;
  return Math.max(0, size - cMin);
}

function arcSize(arcstatsText) {
  const m = arcstatsText ? /^size\s+\d+\s+(\d+)/m.exec(arcstatsText) : null;
  return m ? Number(m[1]) : null;
}

/* Splits physical memory by owner: containers, virtual machines, ARC, the host and free space. */
function memoryParts(mem, appsText, vmsText, arcstatsText) {
  const apps = Number((appsText || '').trim());
  const vms = Number((vmsText || '').trim());
  const arc = arcSize(arcstatsText);
  if (!appsText || !vmsText || arc === null || !Number.isFinite(apps) || !Number.isFinite(vms) || mem.MemFree == null) return null;
  const system = Math.max(0, mem.MemTotal - mem.MemFree - apps - vms - arc);
  return {
    apps: round(apps / GB, 2),
    vms: round(vms / GB, 2),
    arc: round(arc / GB, 2),
    system: round(system / GB, 2),
    free: round(mem.MemFree / GB, 2),
  };
}

async function readTemp(sys) {
  let dirs;
  try {
    dirs = await readdir(`${sys}/class/hwmon`);
  } catch {
    return null;
  }
  for (const dir of dirs) {
    const base = `${sys}/class/hwmon/${dir}`;
    const name = (await text(`${base}/name`))?.trim();
    if (name !== 'k10temp') continue;
    let files;
    try {
      files = await readdir(base);
    } catch {
      continue;
    }
    let fallback = null;
    for (const file of files.sort()) {
      const m = /^temp(\d+)_input$/.exec(file);
      if (!m) continue;
      const label = ((await text(`${base}/temp${m[1]}_label`)) || '').trim();
      const raw = Number(((await text(`${base}/${file}`)) || '').trim());
      if (!Number.isFinite(raw)) continue;
      const value = round(raw / 1000, 1);
      if (/tctl/i.test(label)) return value;
      if (fallback === null) fallback = value;
    }
    return fallback;
  }
  return null;
}

export function create(ctx) {
  const env = ctx.env || {};
  const proc = env.HOST_PROC || '/host/proc';
  const sys = env.HOST_SYS || '/host/sys';
  const iface = env.NET_IFACE || '';

  let timer = null;
  let lastCpu = null;
  let lastNet = null;
  let reported = false;

  async function sample() {
    const now = Date.now();
    const [statText, meminfoText, loadavgText, uptimeText, arcstatsText, temp, appsMemText, vmsMemText] = await Promise.all([
      text(`${proc}/stat`),
      text(`${proc}/meminfo`),
      text(`${proc}/loadavg`),
      text(`${proc}/uptime`),
      text(`${proc}/spl/kstat/zfs/arcstats`),
      readTemp(sys),
      text(`${sys}/fs/cgroup/docker/memory.current`),
      text(`${sys}/fs/cgroup/machine.slice/memory.current`),
    ]);

    const cpu = parseStat(statText);
    let cpuPct = 0;
    let cores = [];
    if (cpu) {
      cores = cpu.cores.map(() => 0);
      if (lastCpu) {
        cpuPct = round(pct(lastCpu.total, lastCpu.idle, cpu.total, cpu.idle), 1);
        cores = cpu.cores.map((c, i) => {
          const p = lastCpu.cores[i];
          return p ? round(pct(p.total, p.idle, c.total, c.idle), 1) : 0;
        });
      }
      lastCpu = cpu;
    }

    const mem = parseMeminfo(meminfoText);
    const memTotal = mem.MemTotal != null ? round(mem.MemTotal / GB, 2) : null;
    let memUsed = null;
    if (memTotal != null && mem.MemAvailable != null) {
      const reclaim = arcReclaimable(arcstatsText);
      memUsed = round(Math.max(0, mem.MemTotal - mem.MemAvailable - reclaim) / GB, 2);
    }
    const memParts = memTotal != null ? memoryParts(mem, appsMemText, vmsMemText, arcstatsText) : null;
    if (memParts) memUsed = round(memParts.apps + memParts.vms + memParts.system, 2);

    const loadavg = (loadavgText || '').trim().split(/\s+/);
    const load = Number(loadavg[0]);

    let down = 0;
    let up = 0;
    if (iface) {
      const rx = Number(((await text(`${sys}/class/net/${iface}/statistics/rx_bytes`)) || '').trim());
      const tx = Number(((await text(`${sys}/class/net/${iface}/statistics/tx_bytes`)) || '').trim());
      if (Number.isFinite(rx) && Number.isFinite(tx)) {
        if (lastNet) {
          const dt = (now - lastNet.t) / 1000;
          if (dt > 0) {
            down = round(((rx - lastNet.rx) * 8) / 1e6 / dt, 2);
            up = round(((tx - lastNet.tx) * 8) / 1e6 / dt, 2);
          }
        }
        lastNet = { rx, tx, t: now };
      }
    }

    const uptime = Number((uptimeText || '').trim().split(/\s+/)[0]);
    const value = {
      t: now,
      cpu: cpuPct,
      cores,
      load: Number.isFinite(load) ? load : null,
      threads: cores.length,
      memUsed,
      memTotal,
      memParts,
      down,
      up,
      temp: temp ?? null,
      uptime: Number.isFinite(uptime) ? Math.round(uptime) : null,
    };
    ctx.publish('system', value);
    ctx.publish('history', value);
    if (!reported) {
      reported = true;
      ctx.report(true);
    }
    return value;
  }

  return {
    name: 'system',
    configured: true,
    start() {
      const first = sample();
      if (!timer) timer = setInterval(() => sample().catch(() => {}), POLL_MS);
      return first;
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
