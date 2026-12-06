import { sanitizeError } from './sanitize.js';

const ADAPTER_NAMES = ['system', 'truenas', 'jellyfin', 'navidrome', 'github', 'arr', 'freebox', 't3usage', 'markets', 'weather', 'cs2', 'bambu', 'perseus', 'duolingo', 'pronote'];

export async function loadAdapters(baseCtx, log = console) {
  const adapters = [];
  const sources = {};

  function reportFor(name, getInstance) {
    return (ok, errorMessage) => {
      const prev = sources[name];
      const inst = getInstance();
      sources[name] = {
        configured: Boolean(inst && inst.configured),
        ok: Boolean(ok),
        lastOk: ok ? Date.now() : prev && prev.lastOk != null ? prev.lastOk : null,
        error: ok ? null : sanitizeError(errorMessage ?? 'unknown error'),
      };
      baseCtx.publish('sources', { ...sources });
    };
  }

  const instances = new Map();
  for (const name of ADAPTER_NAMES) {
    let inst = null;
    const report = reportFor(name, () => inst);
    try {
      const mod = await import(`./adapters/${name}.js`);
      inst = mod.create({ ...baseCtx, report });
      instances.set(name, inst);
      adapters.push(inst);
    } catch (err) {
      const code = err && (err.code === 'ERR_MODULE_NOT_FOUND' || err.code === 'MODULE_NOT_FOUND');
      if (code) log.log(`[loader] adapter not present: ${name}`);
      else log.error(`[loader] adapter ${name} failed to load: ${err instanceof Error ? err.message : err}`);
    }
  }

  return {
    adapters,
    sources,
    async start() {
      await Promise.all(
        adapters.map((a) => Promise.resolve(a.start()).catch((err) => {
          log.error(`[loader] adapter ${a.name} start failed: ${err instanceof Error ? err.message : err}`);
        })),
      );
    },
    async stop() {
      await Promise.all(
        adapters.map((a) => Promise.resolve(a.stop()).catch(() => {})),
      );
    },
  };
}
