import { createSyncEngine } from '../../lib/sync-engine.mjs';

const pollMs = Number(process.env.HIVE_POLL_MS) || 1500;
const engine = createSyncEngine({
  pollIntervalMs: Math.max(300, pollMs),
  logger: (msg) => {
    try {
      process.stderr.write(`[hive-bridge] ${msg}\n`);
    } catch {}
  }
});

engine.start();

// Keep the headless sidecar alive until Antigravity stops it.
const keepAlive = setInterval(() => {}, 60_000);

function shutdown() {
  clearInterval(keepAlive);
  engine.stop();
  process.exit(0);
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
