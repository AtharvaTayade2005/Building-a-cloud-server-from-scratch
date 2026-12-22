// Starts the console and stops it cleanly on SIGTERM or Ctrl+C.
import { buildApp } from './app.js';
import { ConfigError, loadConfig } from './config.js';

process.umask(0o077);

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const app = await buildApp(config);
  const address = await app.start();
  console.log(`listening on ${config.listenHost}:${new URL(address).port}, public address ${config.publicUrl.origin}`);

  let stopping = false;
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, () => {
      if (stopping) return;
      stopping = true;
      console.log('stopping');
      // Jobs carry on at the next start, so it is safe to give up after a while.
      setTimeout(() => process.exit(1), 10_000).unref();
      void app.close().then(() => process.exit(0));
    });
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof ConfigError ? err.message : err);
  process.exit(1);
});
