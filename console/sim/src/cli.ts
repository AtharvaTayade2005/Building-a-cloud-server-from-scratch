// Runs the simulator on its own:  node dist/cli.js --token-file /tmp/token [--clone-ms 3000 | --realistic]
// Prints one JSON line with the addresses. The token secret goes to the file only, never to the screen.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { startSim } from './index.js';

const { values } = parseArgs({
  options: {
    port: { type: 'string', default: '8006' },
    'control-port': { type: 'string', default: '8007' },
    'token-file': { type: 'string' },
    'clone-ms': { type: 'string' },
    'status-lag-ms': { type: 'string', default: '0' },
    realistic: { type: 'boolean', default: false },
    audit: { type: 'boolean', default: false },
    backups: { type: 'boolean', default: false },
  },
});

if (!values['token-file']) {
  console.error('Usage: sim --token-file <path> [--port 8006] [--control-port 8007] [--clone-ms N | --realistic] [--status-lag-ms N] [--audit] [--backups]');
  process.exit(2);
}

const cloneMs = values['clone-ms'] !== undefined ? Number(values['clone-ms']) : values.realistic ? 60_000 : 3000;
const sim = await startSim({
  apiPort: Number(values.port),
  controlPort: Number(values['control-port']),
  cloneMs,
  statusLagMs: Number(values['status-lag-ms']),
  otherMs: values.realistic ? 2000 : 300,
  audit: values.audit,
  backups: values.backups,
});
mkdirSync(dirname(values['token-file']), { recursive: true });
writeFileSync(values['token-file'], `${sim.tokenSecret}\n`, { mode: 0o600 });
console.log(JSON.stringify({ apiUrl: sim.apiUrl, controlUrl: sim.controlUrl, tokenId: sim.tokenId }));

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => void sim.stop().then(() => process.exit(0)));
}
