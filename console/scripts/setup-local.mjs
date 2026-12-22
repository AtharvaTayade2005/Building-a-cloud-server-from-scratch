// Makes the settings folder for running the console on your own computer.
// Run it in the console folder:
//   node scripts/setup-local.mjs --dir <folder> --address <PVE_NODE_ADDRESS> --ca <pve-root-ca.pem> [--port 8080] [--token-id console@pve!web]
// It asks for the token secret without showing it. The folder holds secrets, so it must stay out of git.
// Why a script: PowerShell can save text files as UTF-16, which would make a pasted secret unreadable.
import { randomBytes, X509Certificate } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';

const USAGE = 'Usage: node scripts/setup-local.mjs --dir <folder> --address <PVE_NODE_ADDRESS> --ca <pve-root-ca.pem> [--port 8080] [--token-id console@pve!web]';

function fail(message) {
  console.error(message);
  process.exit(1);
}

let values;
try {
  ({ values } = parseArgs({
    options: {
      dir: { type: 'string' },
      address: { type: 'string' },
      ca: { type: 'string' },
      port: { type: 'string', default: '8080' },
      'token-id': { type: 'string', default: 'console@pve!web' },
    },
  }));
} catch (err) {
  fail(`${err.message}\n${USAGE}`);
}
const { dir, address, ca, port } = values;
const tokenId = values['token-id'];
if (!dir || !address || !ca) fail(USAGE);
if (!/^[A-Za-z0-9.-]+$/.test(address)) fail('--address must be only the IP address or name of a Proxmox node, without https:// or a port.');
if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) fail('--port must be a number from 1 to 65535.');
if (!/^[^\s@!="]+@[^\s@!="]+![^\s@!="]+$/.test(tokenId)) fail('--token-id must look like user@realm!name.');

/** The real path, also for a folder that does not exist yet (links are followed as far as it exists). */
function realTarget(path) {
  if (existsSync(path)) return realpathSync(path);
  const parent = dirname(path);
  return parent === path ? path : join(realTarget(parent), basename(path));
}

const target = realTarget(resolve(dir));
for (let at = target; ; at = dirname(at)) {
  if (existsSync(join(at, '.git'))) fail(`Refused: ${target} is inside a git repository (${at}). Secrets must not end up in git.`);
  if (dirname(at) === at) break;
}
// Forward slashes work on Windows too, and need no escaping in the settings file.
const slashed = target.replaceAll('\\', '/');
if (/["\r\n]/.test(slashed)) fail('The folder name must not contain quotes or line breaks.');
if (existsSync(target) && readdirSync(target).length > 0) fail(`Refused: ${target} is not empty. Choose a new folder, so nothing is overwritten.`);

let caText;
try {
  caText = readFileSync(ca, 'utf8');
  new X509Certificate(caText);
} catch {
  fail(`--ca: ${ca} cannot be read as a PEM certificate. It should start with "-----BEGIN CERTIFICATE-----".`);
}
if (!caText.includes('BEGIN CERTIFICATE') || caText.includes('PRIVATE KEY')) fail('--ca must be the certificate file only, in PEM text form.');

/** Reads one line. In a terminal nothing is shown while typing or pasting. */
function askSecret() {
  const { stdin, stderr } = process;
  if (!stdin.isTTY) {
    return new Promise((done) => {
      const lines = createInterface({ input: stdin });
      lines.once('line', (line) => {
        done(line);
        lines.close();
      });
      lines.once('close', () => done(''));
    });
  }
  stderr.write('Paste the token secret (nothing is shown), then press Enter: ');
  stdin.setRawMode(true);
  stdin.setEncoding('utf8');
  return new Promise((done) => {
    let typed = '';
    stdin.on('data', (chunk) => {
      for (const char of chunk) {
        if (char === '\r' || char === '\n' || char === '\u0004') {
          stdin.setRawMode(false);
          stdin.pause();
          stderr.write('\n');
          return done(typed);
        }
        if (char === '\u0003') {
          stdin.setRawMode(false);
          stderr.write('\n');
          process.exit(130);
        }
        if (char === '\u007f' || char === '\b') typed = typed.slice(0, -1);
        else typed += char;
      }
    });
  });
}

// A paste can bring a byte-order mark or spaces along.
const secret = (await askSecret()).replace(/^\uFEFF/, '').trim();
if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(secret)) {
  fail('That is not a token secret. It is the long "value" (8-4-4-4-12 characters) shown once by "pveum user token add".');
}

mkdirSync(target, { recursive: true, mode: 0o700 });
// "wx": never overwrite.
const write = (name, text) => writeFileSync(join(target, name), text, { mode: 0o600, flag: 'wx' });
write('app_secret', `${randomBytes(32).toString('base64')}\n`);
write('admin_password', `${randomBytes(18).toString('base64url')}\n`);
write('pve_token_secret', `${secret}\n`);
write('pve-ca.pem', caText);
const file = (name) => `"${slashed}/${name}"`;
write(
  'console.env',
  [
    '# Settings of the console on this computer. This folder holds secrets: never put it in git or share it.',
    `PUBLIC_URL=http://127.0.0.1:${port}`,
    '# Only this computer can reach the console.',
    'LISTEN_HOST=127.0.0.1',
    `LISTEN_PORT=${port}`,
    `DATA_DIR=${file('data')}`,
    `APP_SECRET_FILE=${file('app_secret')}`,
    '# Used on the very first start only.',
    `BOOTSTRAP_ADMIN_PASSWORD_FILE=${file('admin_password')}`,
    `PVE_API_URL=https://${address}:8006`,
    `PVE_CA_FILE=${file('pve-ca.pem')}`,
    `PVE_TOKEN_ID="${tokenId}"`,
    `PVE_TOKEN_SECRET_FILE=${file('pve_token_secret')}`,
    'PVE_POOL=cloud-console',
    'PVE_TEMPLATE_POOL=cloud-templates',
    'PVE_STORAGE=vmpool',
    'VM_NETWORK=labnet',
    '',
  ].join('\n'),
);

console.log(`Settings written to ${slashed}

Next, in the console folder:
  1. Check the connection (changes nothing):  node --env-file="${slashed}/console.env" server/dist/preflight.js
  2. Start the console:                       node --env-file="${slashed}/console.env" server/dist/main.js
Then open http://127.0.0.1:${port} and log in as "admin".
The first password is in the file ${slashed}/admin_password`);
