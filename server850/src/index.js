#!/usr/bin/env node
import { BUILD, loadConfig } from './config.js';
import { createApp } from './app.js';

let config;
try {
  config = loadConfig(process.env);
} catch (err) {
  console.error(`Configuration error: ${err.message}`);
  process.exit(1);
}

const app = createApp({ config });

app.server.on('error', (err) => {
  console.error(`Server error: ${err.message}`);
  process.exit(1);
});

app.server.listen(config.port, config.host, () => {
  const address = app.server.address();
  const shownHost = config.host === '0.0.0.0' || config.host === '::' ? 'localhost' : config.host;
  console.log(`Fortnite Lobby Server ${BUILD} - fan-made project, not affiliated with Epic Games.`);
  console.log(`Listening on http://${shownHost}:${address.port}`);
  console.log(`Status page: http://${shownHost}:${address.port}/`);
  console.log(`Data file:   ${app.store.dbFile}`);
  const botText = config.botsEnabled
    ? config.botCount > 0
      ? `${config.botCount} bots per match (max ${config.matchCapacity} players)`
      : `fill every empty slot to ${config.matchCapacity} players`
    : 'off';
  console.log(`Bots:        ${botText}`);
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n${signal} received. Shutting down.`);
  app.close();
  app.server.close(() => process.exit(0));
  app.server.closeAllConnections?.();
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
