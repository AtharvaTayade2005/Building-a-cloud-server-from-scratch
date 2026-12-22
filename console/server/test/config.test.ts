import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config.js';

const good = (): Record<string, string> => ({
  PUBLIC_URL: 'https://console.example',
  APP_SECRET: randomBytes(32).toString('base64'),
  PVE_API_URL: 'https://pve.example:8006',
  PVE_CA_FILE: '/ca.pem',
  PVE_TOKEN_ID: 'console@pve!web',
  PVE_TOKEN_SECRET: randomUUID(),
  PVE_POOL: 'console',
  PVE_TEMPLATE_POOL: 'templates',
});
const files: Record<string, string> = { '/ca.pem': 'ca' };
const read = (p: string) => {
  if (!(p in files)) throw new Error('missing');
  return files[p] as string;
};
const load = (changes: Record<string, string> = {}) => loadConfig({ ...good(), ...changes }, read);
const problems = (changes: Record<string, string>): string => {
  try {
    load(changes);
  } catch (err) {
    expect(err).toBeInstanceOf(ConfigError);
    return (err as ConfigError).message;
  }
  throw new Error('expected the configuration to be refused');
};

describe('configuration', () => {
  it('accepts a good configuration with the documented defaults', () => {
    const c = load();
    expect([c.vmNetwork, c.vmidMin, c.vmidMax, c.createConcurrency, c.cloneMode]).toEqual(['labnet', 5000, 5999, 1, 'full']);
    expect([...c.protectedVmids]).toEqual([101]);
    expect(c.defaultLimits).toEqual({ vms: 2, cores: 4, memoryMb: 8192, diskGb: 100, snapshots: 4, backups: 2 });
  });

  it('CF1 refuses a vmbr bridge', () => {
    for (const VM_NETWORK of ['vmbr0', 'VMBR1']) expect(problems({ VM_NETWORK })).toContain('VM_NETWORK');
  });

  it('CF2 refuses a protected number inside the range, and always protects 101', () => {
    expect(problems({ VMID_MIN: '1000', PROTECTED_VMIDS: '1500' })).toContain('PROTECTED_VMIDS');
    expect(load({ PROTECTED_VMIDS: '200' }).protectedVmids.has(101)).toBe(true);
  });

  it('CF3 allows plain http only to this computer', () => {
    expect(problems({ PVE_API_URL: 'http://pve.example' })).toContain('PVE_API_URL');
    for (const url of ['http://127.0.0.1:1', 'http://localhost:1', 'http://[::1]:1']) expect(load({ PVE_API_URL: url }).pveApiUrl).toBeDefined();
  });

  it('CF4 names the variable but never shows the value', () => {
    const message = problems({ APP_SECRET: 'not-a-secret-value', PVE_TOKEN_SECRET: 'also-wrong-value' });
    expect(message).toContain('APP_SECRET');
    expect(message).toContain('PVE_TOKEN_SECRET');
    expect(message).not.toContain('not-a-secret-value');
    expect(message).not.toContain('also-wrong-value');
  });

  it('lists all problems at once', () => {
    const message = problems({ PUBLIC_URL: 'https://a.example/path', VM_IPCONFIG: 'nonsense', CREATE_CONCURRENCY: '9', PVE_TEMPLATE_POOL: 'console' });
    for (const name of ['PUBLIC_URL', 'VM_IPCONFIG', 'CREATE_CONCURRENCY', 'PVE_TEMPLATE_POOL']) expect(message).toContain(name);
  });

  it('a problem with the first password is noted, not fatal by itself', () => {
    const missing = load({ BOOTSTRAP_ADMIN_PASSWORD_FILE: '/gone' });
    expect(missing.bootstrapAdminPassword).toBeUndefined();
    expect(missing.bootstrapAdminProblem).toContain('BOOTSTRAP_ADMIN_PASSWORD_FILE');
    const short = load({ BOOTSTRAP_ADMIN_PASSWORD: 'short' });
    expect(short.bootstrapAdminPassword).toBeUndefined();
    expect(short.bootstrapAdminProblem).toContain('BOOTSTRAP_ADMIN_PASSWORD');
  });

  it('.env.example has no comment after a value, so any line can be uncommented', () => {
    const text = readFileSync(new URL('../../.env.example', import.meta.url), 'utf8');
    const settings = text.split('\n').filter((l) => /^(# )?[A-Z_]+=/.test(l));
    expect(settings.length).toBeGreaterThan(20);
    expect(settings.filter((l) => l.replace(/^# /, '').includes('#'))).toEqual([]);
  });

  it('refuses a root token', () => {
    expect(problems({ PVE_TOKEN_ID: 'root@pam!web' })).toContain('PVE_TOKEN_ID');
  });

  it('reads NAME_FILE and refuses both forms together', () => {
    const secret = randomUUID();
    files['/token'] = `${secret}\n`;
    const env: Record<string, string> = { ...good(), PVE_TOKEN_SECRET_FILE: '/token' };
    expect(problems({ PVE_TOKEN_SECRET_FILE: '/token' })).toContain('PVE_TOKEN_SECRET');
    delete env['PVE_TOKEN_SECRET'];
    expect(loadConfig(env, read).pveTokenSecret).toBe(secret);
  });
});
