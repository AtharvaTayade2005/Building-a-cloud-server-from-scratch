// Settings come from environment variables. Everything is checked at start, so a mistake shows up at once
// instead of in the middle of creating a VM. Error messages name the variable, never its value.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Limits } from './api-types.js';

export interface Timing {
  taskPollMs: number;
  monitorMs: number;
  requestTimeoutMs: number;
  reconcileWaitMs: number;
  consoleTicketMs: number;
  visibleWaitMs: number;
  shutdownSeconds: number;
  /** How long a restarted VM is given to be started again by Proxmox. */
  rebootStartMs: number;
  /** How long a task with no time limit may go unanswered, its server listed as off, before it is given up. */
  nodeLostMs: number;
  /** How often an open VM screen checks that its user may still see it. */
  consoleRecheckMs: number;
}

export interface Config {
  publicUrl: URL;
  listenHost: string;
  listenPort: number;
  tlsCert?: string;
  tlsKey?: string;
  trustProxy: boolean;
  /** The built web page. The server also runs without it (API only). */
  webDir: string;
  dataDir: string;
  dbPath: string;
  appSecret: Buffer;
  pveApiUrl: URL;
  pveCa?: Buffer;
  pveTokenId: string;
  pveTokenSecret: string;
  pvePool: string;
  pveTemplatePool: string;
  pveStorage: string;
  /** Where backups go. Unset means backups are off. */
  pveBackupStorage?: string;
  vmNetwork: string;
  vmIpconfig: string;
  vmidMin: number;
  vmidMax: number;
  protectedVmids: ReadonlySet<number>;
  cloneMode: 'full' | 'linked';
  createConcurrency: number;
  cloneTimeoutMs: number;
  /** How long a backup may take, waiting for the nightly job included. Restores are never stopped. */
  backupTimeoutMs: number;
  bootstrapAdminUser: string;
  bootstrapAdminPassword?: string;
  /** Why the first password cannot be used. Matters only while there are no users. */
  bootstrapAdminProblem?: string;
  sessionIdleMs: number;
  sessionMaxMs: number;
  consoleIdleMs: number;
  consoleMaxMs: number;
  defaultLimits: Limits;
  timing: Timing;
}

export class ConfigError extends Error {
  constructor(readonly problems: string[]) {
    super(`Configuration problems:\n  ${problems.join('\n  ')}`);
  }
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validIpconfig(value: string): boolean {
  if (value === '') return true;
  const octet = '(25[0-5]|2[0-4]\\d|1?\\d?\\d)';
  const ip = `${octet}(\\.${octet}){3}`;
  const part = new RegExp(`^(ip=(dhcp|${ip}/([0-9]|[12]\\d|3[0-2]))|gw=${ip})$`);
  const parts = value.split(',');
  return parts.every((p) => part.test(p)) && parts.some((p) => p.startsWith('ip='));
}

export function loadConfig(env: NodeJS.ProcessEnv, readFile: (p: string) => string = (p) => readFileSync(p, 'utf8')): Config {
  const problems: string[] = [];
  const bad = (name: string, why: string) => void problems.push(`${name}: ${why}`);
  const text = (name: string, fallback = '') => env[name]?.trim() || fallback;

  const read = (name: string, path: string): string => {
    try {
      return readFile(path);
    } catch {
      bad(name, 'the file cannot be read');
      return '';
    }
  };
  /** A secret may be given directly or as NAME_FILE (a mounted file), not both. */
  const secret = (name: string): string => {
    const direct = env[name];
    const file = env[`${name}_FILE`];
    if (direct && file) bad(name, `give either ${name} or ${name}_FILE, not both`);
    const value = file ? read(`${name}_FILE`, file) : (direct ?? '');
    return value.replace(/[\r\n]+$/, '');
  };
  const required = (name: string): string => {
    const v = text(name);
    if (!v) bad(name, 'is required');
    return v;
  };
  const int = (name: string, fallback: number, min: number, max: number): number => {
    const raw = text(name, String(fallback));
    const n = Number(raw);
    if (!/^\d+$/.test(raw) || n < min || n > max) bad(name, `must be a whole number from ${min} to ${max}`);
    return n;
  };
  const url = (name: string, fallback: string): URL => {
    const v = required(name);
    try {
      return new URL(v || fallback);
    } catch {
      bad(name, 'is not a URL');
      return new URL(fallback);
    }
  };

  const publicUrl = url('PUBLIC_URL', 'http://invalid');
  if (!['http:', 'https:'].includes(publicUrl.protocol) || publicUrl.pathname !== '/' || publicUrl.search || publicUrl.hash || publicUrl.username) {
    bad('PUBLIC_URL', 'must be an http or https address without a path');
  }

  const tlsCert = text('TLS_CERT_FILE') || undefined;
  const tlsKey = text('TLS_KEY_FILE') || undefined;
  if (!tlsCert !== !tlsKey) bad('TLS_CERT_FILE', 'set both TLS_CERT_FILE and TLS_KEY_FILE, or neither');
  const trustProxy = text('TRUST_PROXY', 'false');
  if (!['true', 'false'].includes(trustProxy)) bad('TRUST_PROXY', 'must be true or false');

  const appSecretText = secret('APP_SECRET');
  const appSecret = Buffer.from(appSecretText, 'base64');
  if (!/^[A-Za-z0-9+/]{43}=?$/.test(appSecretText) || appSecret.length !== 32) bad('APP_SECRET', 'must be 32 random bytes in base64');

  const pveApiUrl = url('PVE_API_URL', 'https://invalid');
  const plainLoopback = pveApiUrl.protocol === 'http:' && LOOPBACK.has(pveApiUrl.hostname);
  if (pveApiUrl.protocol !== 'https:' && !plainLoopback) bad('PVE_API_URL', 'must use https (http is accepted only for this computer)');
  const caFile = text('PVE_CA_FILE');
  if (!caFile && pveApiUrl.protocol === 'https:') bad('PVE_CA_FILE', 'is required for https');
  const pveCa = caFile ? Buffer.from(read('PVE_CA_FILE', caFile)) : undefined;

  const pveTokenId = secret('PVE_TOKEN_ID').trim();
  if (!/^[^\s@!=]+@[^\s@!=]+![^\s@!=]+$/.test(pveTokenId)) bad('PVE_TOKEN_ID', 'must look like user@realm!name');
  if (pveTokenId.startsWith('root@pam!')) bad('PVE_TOKEN_ID', 'a root token is refused; make a user for the console');
  const pveTokenSecret = secret('PVE_TOKEN_SECRET').trim();
  if (!UUID.test(pveTokenSecret)) bad('PVE_TOKEN_SECRET', 'must be the token secret (a UUID)');

  const pvePool = required('PVE_POOL');
  const pveTemplatePool = required('PVE_TEMPLATE_POOL');
  if (pvePool && pvePool === pveTemplatePool) bad('PVE_TEMPLATE_POOL', 'must differ from PVE_POOL');

  const pveBackupStorage = text('PVE_BACKUP_STORAGE') || undefined;
  if (pveBackupStorage && !/^[a-z][a-z0-9._-]*$/i.test(pveBackupStorage)) bad('PVE_BACKUP_STORAGE', 'is not a valid storage name');

  const vmNetwork = text('VM_NETWORK', 'labnet');
  if (/^vmbr/i.test(vmNetwork)) bad('VM_NETWORK', 'must not be a vmbr bridge: student VMs stay off the management network');
  else if (!/^[a-z][a-z0-9]{0,7}$/i.test(vmNetwork)) bad('VM_NETWORK', 'is not a valid network name');
  const vmIpconfig = text('VM_IPCONFIG');
  if (!validIpconfig(vmIpconfig)) bad('VM_IPCONFIG', 'must be empty, ip=dhcp, or ip=<address/bits>[,gw=<address>]');

  const vmidMin = int('VMID_MIN', 5000, 1000, 999_999_999);
  const vmidMax = int('VMID_MAX', 5999, 1000, 999_999_999);
  if (vmidMax <= vmidMin) bad('VMID_MAX', 'must be greater than VMID_MIN');
  const protectedText = text('PROTECTED_VMIDS', '101');
  const protectedVmids = new Set([101, ...protectedText.split(',').map((s) => Number(s.trim()))]);
  if (!/^\s*\d+(\s*,\s*\d+)*\s*$/.test(protectedText)) bad('PROTECTED_VMIDS', 'must be a comma-separated list of VM numbers');
  if ([...protectedVmids].some((id) => id >= vmidMin && id <= vmidMax)) bad('PROTECTED_VMIDS', 'must not lie inside VMID_MIN..VMID_MAX');

  const cloneMode = text('CLONE_MODE', 'full');
  if (cloneMode !== 'full' && cloneMode !== 'linked') bad('CLONE_MODE', 'must be full or linked');

  const bootstrapAdminUser = text('BOOTSTRAP_ADMIN_USER', 'admin');
  if (!/^[a-z][a-z0-9_.-]{1,31}$/i.test(bootstrapAdminUser)) bad('BOOTSTRAP_ADMIN_USER', 'is not a valid user name');
  // Needed for the very first start only. Admins delete the file afterwards, while a container can keep the
  // setting, so a problem with it is remembered here and reported only if there are no users yet.
  const before = problems.length;
  let bootstrapAdminPassword: string | undefined = secret('BOOTSTRAP_ADMIN_PASSWORD') || undefined;
  if (bootstrapAdminPassword !== undefined && (bootstrapAdminPassword.length < 12 || bootstrapAdminPassword.length > 128)) {
    bad('BOOTSTRAP_ADMIN_PASSWORD', 'must have 12 to 128 characters');
  }
  const bootstrapAdminProblem = problems.splice(before).join('; ') || undefined;
  if (bootstrapAdminProblem) bootstrapAdminPassword = undefined;

  const minutes = 60_000;
  const config: Config = {
    publicUrl,
    listenHost: text('LISTEN_HOST', '0.0.0.0'),
    listenPort: int('LISTEN_PORT', 8443, 0, 65535),
    tlsCert,
    tlsKey,
    trustProxy: trustProxy === 'true',
    // console/web/dist, seen from server/dist (or server/src in tests).
    webDir: text('WEB_DIR') || fileURLToPath(new URL('../../web/dist', import.meta.url)),
    dataDir: text('DATA_DIR', '/data'),
    dbPath: join(text('DATA_DIR', '/data'), 'console.db'),
    appSecret,
    pveApiUrl,
    pveCa,
    pveTokenId,
    pveTokenSecret,
    pvePool,
    pveTemplatePool,
    pveStorage: text('PVE_STORAGE', 'vmpool'),
    pveBackupStorage,
    vmNetwork,
    vmIpconfig,
    vmidMin,
    vmidMax,
    protectedVmids,
    cloneMode: cloneMode as 'full' | 'linked',
    createConcurrency: int('CREATE_CONCURRENCY', 1, 1, 4),
    cloneTimeoutMs: int('CLONE_TIMEOUT_MINUTES', 180, 5, 1440) * minutes,
    backupTimeoutMs: int('BACKUP_TIMEOUT_MINUTES', 720, 5, 10_080) * minutes,
    bootstrapAdminUser,
    bootstrapAdminPassword,
    bootstrapAdminProblem,
    sessionIdleMs: int('SESSION_IDLE_MINUTES', 60, 1, 10_080) * minutes,
    sessionMaxMs: int('SESSION_MAX_HOURS', 12, 1, 720) * 60 * minutes,
    consoleIdleMs: int('CONSOLE_IDLE_MINUTES', 30, 1, 1440) * minutes,
    consoleMaxMs: int('CONSOLE_MAX_MINUTES', 240, 1, 1440) * minutes,
    defaultLimits: {
      vms: int('DEFAULT_MAX_VMS', 2, 0, 10_000),
      cores: int('DEFAULT_MAX_CORES', 4, 0, 10_000),
      memoryMb: int('DEFAULT_MAX_MEMORY_MB', 8192, 0, 10_000_000),
      diskGb: int('DEFAULT_MAX_DISK_GB', 100, 0, 1_000_000),
      snapshots: int('DEFAULT_MAX_SNAPSHOTS', 4, 0, 10_000),
      backups: int('DEFAULT_MAX_BACKUPS', 2, 0, 10_000),
    },
    timing: {
      taskPollMs: 2000,
      monitorMs: 5000,
      requestTimeoutMs: 30_000,
      reconcileWaitMs: 60_000,
      consoleTicketMs: 30_000,
      visibleWaitMs: 30_000,
      shutdownSeconds: 60,
      rebootStartMs: 60_000,
      nodeLostMs: 30 * 60_000,
      consoleRecheckMs: 15_000,
    },
  };
  if (problems.length > 0) throw new ConfigError(problems);
  return config;
}
