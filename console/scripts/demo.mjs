// Starts a local demo: the Proxmox simulator plus the console, with throw-away data and new secrets.
// Build first (npm run build). Then:  node scripts/demo.mjs [--clone-ms 3000] [--status-lag-ms 2000] [--port 8080]
// Like real Proxmox, the simulator's cluster-wide list shows running/stopped a little late.
// Prints ONE JSON line: {"url","adminUser","adminPassword","controlUrl"}. Ctrl+C or SIGTERM stops both.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    'clone-ms': { type: 'string', default: '3000' },
    'status-lag-ms': { type: 'string', default: '2000' },
    port: { type: 'string', default: '0' },
  },
});
const simCli = fileURLToPath(new URL('../sim/dist/cli.js', import.meta.url));
const serverMain = fileURLToPath(new URL('../server/dist/main.js', import.meta.url));
for (const file of [simCli, serverMain]) {
  if (!existsSync(file)) {
    console.error(`Not built yet: ${file}\nRun: npm run build`);
    process.exit(1);
  }
}

const dir = mkdtempSync(join(tmpdir(), 'console-demo-'));
const children = [];
let stopping = false;

function stop(code) {
  if (stopping) return;
  stopping = true;
  const running = children.filter((c) => c.exitCode === null && c.signalCode === null);
  const done = () => {
    rmSync(dir, { recursive: true, force: true });
    process.exit(code);
  };
  let left = running.length;
  if (left === 0) done();
  for (const child of running) {
    child.on('exit', () => --left === 0 && done());
    child.kill('SIGTERM');
  }
}
process.on('SIGTERM', () => stop(0));
process.on('SIGINT', () => stop(0));
process.on('exit', () => children.forEach((c) => c.kill('SIGKILL')));

/** Starts a program and resolves with the first output line that `match` accepts. Other output goes to stderr. */
function start(args, env, match) {
  const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'inherit'] });
  children.push(child);
  return new Promise((resolve) => {
    createInterface({ input: child.stdout }).on('line', (line) => {
      const found = match(line);
      if (found) resolve(found);
      else process.stderr.write(`${line}\n`);
    });
    child.on('exit', (code) => {
      if (!stopping) console.error(`${args[0]} stopped unexpectedly (${code})`);
      stop(1);
    });
  });
}

/** The page address must be known before the server starts, so pick a free port first. */
const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

const tokenFile = join(dir, 'token');
const sim = await start(
  [simCli, '--port', '0', '--control-port', '0', '--token-file', tokenFile, '--clone-ms', values['clone-ms'], '--status-lag-ms', values['status-lag-ms'], '--audit', '--backups'],
  process.env,
  (line) => (line.startsWith('{') ? JSON.parse(line) : null),
);
const port = Number(values.port) || (await freePort());
const url = `http://127.0.0.1:${port}`;
const adminPassword = randomBytes(12).toString('base64url');
await start(
  [serverMain],
  {
    PATH: process.env.PATH,
    PUBLIC_URL: url,
    LISTEN_HOST: '127.0.0.1',
    LISTEN_PORT: String(port),
    DATA_DIR: join(dir, 'data'),
    APP_SECRET: randomBytes(32).toString('base64'),
    PVE_API_URL: sim.apiUrl,
    PVE_TOKEN_ID: sim.tokenId,
    PVE_TOKEN_SECRET_FILE: tokenFile,
    PVE_POOL: 'console',
    PVE_TEMPLATE_POOL: 'templates',
    PVE_BACKUP_STORAGE: 'cephfs',
    BOOTSTRAP_ADMIN_PASSWORD: adminPassword,
    ...(process.env.WEB_DIR ? { WEB_DIR: process.env.WEB_DIR } : {}),
  },
  (line) => (line.startsWith('listening on') ? line : null),
);
console.log(JSON.stringify({ url, adminUser: 'admin', adminPassword, controlUrl: sim.controlUrl }));
