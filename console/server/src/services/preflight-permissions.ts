// Compares the token's rights, as Proxmox reports them, with what the console needs. No requests here.
import type { Config } from '../config.js';
import type { Finding } from './preflight.js';

/** Path, then privilege, then 1 if it also applies below that path (GET /access/permissions). */
export type Permissions = Record<string, Record<string, number>>;

/** A privilege the console can do without. */
export interface OptionalPrivilege {
  priv: string;
  /** What does not work without it, as a sentence subject: "Snapshots". */
  feature: string;
  /** False while the feature is not built yet: having the right is accepted, missing it is not mentioned. */
  inUse: boolean;
  /** Only matters when PVE_BACKUP_STORAGE is set. */
  needsBackupStorage?: boolean;
}

/** Later features switch their line on here. */
export const OPTIONAL_PRIVILEGES: readonly OptionalPrivilege[] = [
  { priv: 'VM.Snapshot', feature: 'Snapshots', inUse: true },
  { priv: 'VM.GuestAgent.Audit', feature: "Showing a VM's IP address", inUse: true },
  { priv: 'VM.Backup', feature: 'Backups', inUse: true, needsBackupStorage: true },
];

const VM_PRIVS = [
  'VM.Allocate', 'VM.Audit', 'VM.PowerMgmt', 'VM.Console', 'VM.Config.CPU', 'VM.Config.Memory',
  'VM.Config.Network', 'VM.Config.Cloudinit', 'VM.Config.Disk', 'VM.Config.Options', 'Pool.Audit',
];
const TEMPLATE_PRIVS = ['VM.Audit', 'VM.Clone', 'Pool.Audit'];
const STORAGE_PRIVS = ['Datastore.AllocateSpace', 'Datastore.Audit'];
/** Too much even on the console's own VMs: they open a way into the guest, the pool or the rights. */
const NEVER_ON_VMS = new Set([
  'Permissions.Modify', 'Pool.Allocate', 'VM.GuestAgent.Unrestricted', 'VM.GuestAgent.FileRead', 'VM.GuestAgent.FileWrite',
]);

const readOnly = (priv: string) => priv.endsWith('.Audit');
const quote = (s: string) => `'${s}'`;

export function checkPermissions(
  p: Permissions,
  config: Config,
  poolOf: ReadonlyMap<number, string>,
  optional: readonly OptionalPrivilege[] = OPTIONAL_PRIVILEGES,
): Finding[] {
  const findings: Finding[] = [];
  const add = (level: 'WARN' | 'FAIL', message: string, fix: string) => void findings.push({ level, check: 'Permissions', message, fix });

  const token = config.pveTokenId;
  const user = token.slice(0, token.indexOf('!'));
  const grant = (path: string, role: string) =>
    `pveum acl modify ${path} --users ${user} --roles ${role} ; pveum acl modify ${path} --tokens ${quote(token)} --roles ${role}`;
  const revoke = (path: string) =>
    `Find the role with "pveum acl list", then: pveum acl delete ${path} --tokens ${quote(token)} --roles <ROLE>`;

  const consolePool = `/pool/${config.pvePool}`;
  const templatePool = `/pool/${config.pveTemplatePool}`;
  const storages = new Set([config.pveStorage, config.pveBackupStorage].filter(Boolean).map((s) => `/storage/${s}`));

  // Sys.Audit given on "/" for everything below would show up on every path: say so once, then look past it.
  const auditEverywhere = p['/']?.['Sys.Audit'] === 1;
  if (auditEverywhere) {
    add('WARN', 'Sys.Audit on "/" reaches every path (it only reads, but it reads everything).',
      `Give it without passing it down: pveum acl modify / --tokens ${quote(token)} --roles <ROLE> --propagate 0`);
  }
  const held = (path: string) => Object.keys(p[path] ?? {}).filter((priv) => !(auditEverywhere && priv === 'Sys.Audit'));

  // 1. What is missing.
  const require = (path: string, privs: readonly string[], role: string) => {
    const missing = privs.filter((priv) => !(priv in (p[path] ?? {})));
    if (missing.length === 0) return;
    add('FAIL', `Missing on ${path}: ${missing.join(', ')}.`,
      `pveum role modify ${role} --privs "${missing.join(' ')}" --append 1 ; ${grant(path, role)}`);
  };
  require(consolePool, VM_PRIVS, 'ConsoleVM');
  require(templatePool, TEMPLATE_PRIVS, 'ConsoleTemplate');
  require(`/storage/${config.pveStorage}`, STORAGE_PRIVS, 'ConsoleStorage');
  for (const o of optional) {
    if (!o.inUse || (o.needsBackupStorage && !config.pveBackupStorage) || o.priv in (p[consolePool] ?? {})) continue;
    add('WARN', `${o.feature} won't work: ${o.priv} is missing on ${consolePool}.`,
      `pveum role modify ConsoleVM --privs "${o.priv}" --append 1`);
  }

  const backups = config.pveBackupStorage;
  if (backups && backups !== config.pveStorage) {
    const path = `/storage/${backups}`;
    const missing = STORAGE_PRIVS.filter((priv) => !(priv in (p[path] ?? {})));
    // With no right at all the storage is not even listed, and the storage check says so.
    if (missing.length > 0 && missing.length < STORAGE_PRIVS.length) add('WARN', `Backups won't work: ${missing.join(', ')} is missing on ${path}.`, grant(path, 'ConsoleStorage'));
  }

  // 2. What is there but should not be. VMs are gathered per pool, so one mistake gives one line, not fifty.
  const consoleExtra = { privs: new Set<string>(), paths: [] as string[] };
  const templateExtra = { privs: new Set<string>(), paths: [] as string[] };
  const collect = (into: typeof consoleExtra, path: string, allowed: readonly string[]) => {
    const extra = held(path).filter((priv) => !allowed.includes(priv));
    if (extra.length === 0) return;
    into.paths.push(path);
    for (const priv of extra) into.privs.add(priv);
  };
  const consoleAllowed = [...VM_PRIVS, ...optional.map((o) => o.priv)];

  const network = new RegExp(`^/sdn/zones/([^/]+)/${config.vmNetwork}$`);
  let networkFound = false;

  for (const path of Object.keys(p).sort()) {
    const privs = held(path);
    if (privs.length === 0) continue;
    const vm = /^\/vms\/(\d+)$/.exec(path);
    const vmid = vm ? Number(vm[1]) : undefined;
    const pool = vmid === undefined ? undefined : poolOf.get(vmid);

    if (path === '/vms' || (vmid !== undefined && config.protectedVmids.has(vmid))) {
      add('FAIL', `The token has rights on ${path} (${privs.join(', ')}). It must have none there.`, revoke(path));
    } else if (path === consolePool || pool === config.pvePool) {
      collect(consoleExtra, path, consoleAllowed);
    } else if (path === templatePool || pool === config.pveTemplatePool) {
      collect(templateExtra, path, TEMPLATE_PRIVS);
    } else if (vmid !== undefined) {
      add('FAIL', `The token has rights on ${path} (${privs.join(', ')}), a VM outside the console's two pools.`, revoke(path));
    } else if (storages.has(path)) {
      const extra = privs.filter((priv) => !STORAGE_PRIVS.includes(priv));
      if (extra.length > 0) add(extra.includes('Datastore.Allocate') ? 'FAIL' : 'WARN', `Extra rights on ${path}: ${extra.join(', ')}.`, revoke(path));
    } else if (path === '/sdn' || path.startsWith('/sdn/')) {
      const zone = network.exec(path)?.[1];
      const local = path === '/sdn/zones/localnetwork' || path.startsWith('/sdn/zones/localnetwork/');
      const tooBroad = !local && (path === '/sdn' || path === '/sdn/zones' || /^\/sdn\/zones\/[^/]+$/.test(path));
      const others = privs.filter((priv) => priv !== 'SDN.Use');
      const uses = privs.includes('SDN.Use');
      if (uses && zone !== undefined && !local) networkFound = true;
      else if (uses && tooBroad) {
        networkFound = true;
        add('WARN', `SDN.Use on ${path} is too broad: it covers more networks than "${config.vmNetwork}".`, revoke(path));
      } else if (uses) add('FAIL', `SDN.Use on ${path}: only the network "${config.vmNetwork}" may be used.`, revoke(path));
      if (others.length > 0) {
        add(others.every(readOnly) ? 'WARN' : 'FAIL', `Extra rights on ${path}: ${others.join(', ')}.`, revoke(path));
      }
    } else {
      const expected = path === '/' || path === '/nodes' || path.startsWith('/nodes/') ? 'Sys.Audit' : '';
      const extra = privs.filter((priv) => priv !== expected);
      if (extra.length > 0) add(extra.every(readOnly) ? 'WARN' : 'FAIL', `Rights the console does not need on ${path}: ${extra.join(', ')}.`, revoke(path));
    }
  }

  if (!networkFound) {
    const zone = `/sdn/zones/<ZONE>/${config.vmNetwork}`;
    add('FAIL', `Missing SDN.Use for the network "${config.vmNetwork}".`, `${grant(zone, 'ConsoleNet')}  (<ZONE> is the SDN zone of the network)`);
  }

  const report = (found: typeof consoleExtra, pool: string, fails: (priv: string) => boolean) => {
    if (found.paths.length === 0) return;
    const vms = found.paths.filter((path) => path !== pool).length;
    const where = `${found.paths.includes(pool) ? pool : found.paths[0]}${vms > 0 ? ` (and on ${vms} of its VMs)` : ''}`;
    add([...found.privs].some(fails) ? 'FAIL' : 'WARN', `Extra rights on ${where}: ${[...found.privs].join(', ')}.`, revoke(pool));
  };
  report(consoleExtra, consolePool, (priv) => NEVER_ON_VMS.has(priv));
  report(templateExtra, templatePool, (priv) => !readOnly(priv));

  return findings;
}
