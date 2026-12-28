import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { loadConfig } from './config.js';
import { createState } from './state.js';
import { createHub } from './sse.js';
import { createArt } from './art.js';
import { createPlayer } from './player.js';
import { createApp } from './http.js';
import { loadAdapters } from './loader.js';
import { createShapes } from './shapes.js';
import { createWake } from './wake.js';

export async function main(env = process.env) {
  const config = loadConfig(env);
  const state = createState();
  const hub = createHub();
  const art = createArt({ maxItems: 192 });
  const shapes = createShapes();
  const player = createPlayer({ publish: state.publish });

  const adapters = await loadAdapters({
    env,
    publish: state.publish,
    art: { put: art.put, fetch: art.fetch },
    shapes,
    player: { setNavidrome: player.setNavidrome, setDesktop: player.setDesktop },
  });

  state.subscribe((topic, value) => hub.broadcast(topic, value));

  const { server } = createApp({ config, state, hub, art, shapes, player, wake: createWake({ token: config.wakeToken }) });
  await new Promise((resolve) => server.listen(config.port, resolve));
  hub.start();
  player.start();
  await adapters.start();

  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`received ${signal}, shutting down`);
    hub.stop();
    player.stop();
    adapters.stop().finally(() => {
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 3000).unref();
    });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  const addr = server.address();
  console.log(`dashboard server listening on port ${addr.port}`);
  return { server, state, hub, art, player, adapters, config };
}

const isMain = import.meta.url === pathToFileURL(path.resolve(process.argv[1] || '')).href;
if (isMain) {
  main().catch((err) => {
    console.error('fatal:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
