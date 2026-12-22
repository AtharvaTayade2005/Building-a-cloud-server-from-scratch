// scripts/setup-local.mjs writes the settings folder for a laptop. It is run here as the separate program it is.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { makeCerts } from './helpers.js';

const script = fileURLToPath(new URL('../../scripts/setup-local.mjs', import.meta.url));
let certs: string;
let dir: string;
beforeAll(() => {
  certs = makeCerts();
  dir = mkdtempSync(join(tmpdir(), 'console-setup-'));
});
afterAll(() => {
  rmSync(certs, { recursive: true, force: true });
  rmSync(dir, { recursive: true, force: true });
});

const run = (target: string, secret: string, extra: string[] = [], ca = join(certs, 'ca.pem')) =>
  spawnSync(process.execPath, [script, '--dir', target, '--address', 'pve.example.invalid', '--ca', ca, ...extra], {
    input: `${secret}\r\n`,
    encoding: 'utf8',
  });

describe('setup-local', () => {
  it('SL1: writes settings the console accepts, in a folder with a space, without showing a secret', () => {
    const target = join(dir, 'cloud console');
    const secret = randomUUID();
    const result = run(target, `\uFEFF${secret} `, ['--port', '9090']);
    expect(result.status, result.stderr).toBe(0);
    expect(readdirSync(target).sort()).toEqual(['admin_password', 'app_secret', 'console.env', 'pve-ca.pem', 'pve_token_secret']);
    for (const name of readdirSync(target)) expect(statSync(join(target, name)).mode & 0o777).toBe(0o600);

    const env = parseEnv(readFileSync(join(target, 'console.env'), 'utf8')) as Record<string, string>;
    const config = loadConfig(env);
    expect(config.pveTokenSecret).toBe(secret);
    expect(config.pveTokenId).toBe('console@pve!web');
    expect(config.pveApiUrl.href).toBe('https://pve.example.invalid:8006/');
    expect([config.publicUrl.origin, config.listenHost, config.listenPort]).toEqual(['http://127.0.0.1:9090', '127.0.0.1', 9090]);
    expect([config.pvePool, config.pveTemplatePool]).toEqual(['cloud-console', 'cloud-templates']);
    expect(config.dataDir).toBe(`${target}/data`);
    expect(config.bootstrapAdminPassword?.length).toBeGreaterThanOrEqual(12);

    const shown = result.stdout + result.stderr;
    for (const value of [secret, readFileSync(join(target, 'app_secret'), 'utf8').trim(), config.bootstrapAdminPassword!]) {
      expect(shown).not.toContain(value);
    }
    expect(shown).toContain('server/dist/preflight.js');
  });

  it('SL2: refuses a folder inside a git repository or one that is not empty, and writes nothing', () => {
    mkdirSync(join(dir, 'repo', '.git'), { recursive: true });
    const inGit = run(join(dir, 'repo', 'deep', 'settings'), randomUUID());
    expect(inGit.status).toBe(1);
    expect(inGit.stderr).toContain('git repository');
    expect(readdirSync(join(dir, 'repo'))).toEqual(['.git']);

    mkdirSync(join(dir, 'used'));
    writeFileSync(join(dir, 'used', 'app_secret'), 'keep me');
    const used = run(join(dir, 'used'), randomUUID());
    expect(used.status).toBe(1);
    expect(used.stderr).toContain('not empty');
    expect(readdirSync(join(dir, 'used'))).toEqual(['app_secret']);
    expect(readFileSync(join(dir, 'used', 'app_secret'), 'utf8')).toBe('keep me');
  });

  it('refuses a wrong secret or a file that is no certificate, before writing anything', () => {
    const secretResult = run(join(dir, 'a'), 'not-a-secret');
    const caResult = run(join(dir, 'b'), randomUUID(), [], join(certs, 'ca.key'));
    expect([secretResult.status, caResult.status]).toEqual([1, 1]);
    expect(secretResult.stderr).not.toContain('not-a-secret');
    expect(readdirSync(dir)).not.toContain('a');
    expect(readdirSync(dir)).not.toContain('b');
  });
});
