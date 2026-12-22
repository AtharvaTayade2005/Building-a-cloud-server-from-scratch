// Checks, before anyone relies on it, that the console can reach Proxmox with exactly the rights it needs.
// Everything here only reads (GET requests), and nothing printed holds a secret.
import type { Config } from '../config.js';
import { ConfigError, loadConfig } from '../config.js';
import { clientFor, PveError, PveUnreachable, type ProxmoxClient } from '../proxmox/client.js';
import type { ClusterVm } from '../proxmox/types.js';
import { redact } from '../security/redact.js';
import { checkPermissions, OPTIONAL_PRIVILEGES, type OptionalPrivilege } from './preflight-permissions.js';
import { inspectTemplate } from './templates.js';

export { checkPermissions };

export type Level = 'PASS' | 'WARN' | 'FAIL';
export interface Finding {
  level: Level;
  check: string;
  message: string;
  fix?: string;
}

export type ReadOnlyPve = Pick<
  ProxmoxClient,
  'version' | 'permissions' | 'listPools' | 'listStorages' | 'listVms' | 'listNodes' | 'listBridges' | 'getConfig' | 'isVmidFree'
>;

const SUPPORTED_MAJOR = 9;
const LOW_SPACE = 100 * 1024 ** 3;
const INSTALL = 'docs/console/install.md';

const CA_ERRORS = new Set([
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'CERT_SIGNATURE_FAILURE', 'CERT_UNTRUSTED',
]);

/** Turns a failed first request into words that say what to change. */
export function explainConnection(err: unknown): Finding {
  const fail = (message: string, fix: string): Finding => ({ level: 'FAIL', check: 'Proxmox answers', message, fix });
  if (err instanceof PveError) {
    if (err.status === 401) {
      return fail('Proxmox refused the API token (401).',
        'Check PVE_TOKEN_ID and the secret file. "pveum user token list console@pve" shows the token names; a lost secret means making a new token.');
    }
    return fail(`Proxmox answered with an error: ${err.status} ${err.pveMessage}`, 'Check that PVE_API_URL points at a Proxmox node, port 8006.');
  }
  const code = err instanceof PveUnreachable ? (err.code ?? '') : '';
  const detail = err instanceof Error ? err.message : String(err);
  if (code === 'ECONNREFUSED') {
    return fail('Nothing is listening at that address (connection refused).', 'Check the address and port in PVE_API_URL (Proxmox uses 8006).');
  }
  if (CA_ERRORS.has(code)) {
    return fail("The server's certificate is not signed by the CA in PVE_CA_FILE.",
      'Copy /etc/pve/pve-root-ca.pem from a node of this cluster again, and point PVE_CA_FILE at it.');
  }
  if (code === 'ERR_TLS_CERT_ALTNAME_INVALID') {
    return fail('The certificate was made for another name or address than the one in PVE_API_URL.',
      "Use the node's IP address or the name written in its certificate.");
  }
  if (code === 'CERT_HAS_EXPIRED' || code === 'CERT_NOT_YET_VALID') {
    return fail(`The certificate is not valid at this time (${code}).`, 'Check the clock on this computer and on the node.');
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return fail('The name in PVE_API_URL is not known.', "Use the node's IP address, or check the spelling.");
  }
  if (['ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH'].includes(code)) {
    return fail('No answer from that address (timed out).', 'Are you on the campus network? Can a browser here open the Proxmox page?');
  }
  return fail(detail, 'Check PVE_API_URL, and that a browser on this computer can open the Proxmox page.');
}

/** Runs every check and reports each result at once. True when nothing failed. */
export async function runPreflight(
  config: Config,
  client: ReadOnlyPve,
  emit: (f: Finding) => void,
  optional: readonly OptionalPrivilege[] = OPTIONAL_PRIVILEGES,
): Promise<boolean> {
  const secrets = [config.pveTokenSecret, config.appSecret.toString('base64')];
  let ok = true;
  const report = (f: Finding) => {
    if (f.level === 'FAIL') ok = false;
    emit({ ...f, message: redact(f.message, secrets), ...(f.fix ? { fix: redact(f.fix, secrets) } : {}) });
  };
  const add = (level: Level, check: string, message: string, fix?: string) => report({ level, check, message, ...(fix ? { fix } : {}) });

  // 1. Settings. loadConfig() has already checked the rest.
  if (config.pveCa && !config.pveCa.toString('latin1').includes('BEGIN CERTIFICATE')) {
    add('FAIL', 'Settings', 'The file in PVE_CA_FILE holds no certificate (no "BEGIN CERTIFICATE" line).',
      'Copy /etc/pve/pve-root-ca.pem from a node again. It must be a plain text file.');
    return false;
  }
  if (config.publicUrl.protocol === 'http:' && !['127.0.0.1', 'localhost', '::1'].includes(config.listenHost)) {
    add('WARN', 'Settings', 'PUBLIC_URL uses http and other computers can connect: passwords cross the network unprotected.',
      'Set LISTEN_HOST=127.0.0.1, or use https.');
  }

  // 2 and 3. Connection and version.
  let version: string;
  try {
    ({ version } = await client.version());
  } catch (err) {
    report(explainConnection(err));
    return false;
  }
  const major = Number(/^(\d+)\./.exec(version)?.[1] ?? NaN);
  if (!(major >= SUPPORTED_MAJOR)) {
    add('FAIL', 'Proxmox answers', `Version "${version}" is not supported; the console needs ${SUPPORTED_MAJOR}.`);
  } else if (major > SUPPORTED_MAJOR) {
    add('WARN', 'Proxmox answers', `Version ${version} is newer than this console knows.`);
  } else add('PASS', 'Proxmox answers', `Version ${version}.`);

  /** One check that Proxmox refuses or cannot answer does not stop the others. */
  const step = async (check: string, run: () => Promise<void>) => {
    try {
      await run();
    } catch (err) {
      if (err instanceof PveError) add('FAIL', check, `Proxmox answered: ${err.status} ${err.pveMessage}`);
      else if (err instanceof PveUnreachable) add('FAIL', check, err.message);
      else throw err;
    }
  };
  let listed: Promise<ClusterVm[]> | undefined;
  const vms = () => (listed ??= client.listVms());

  await step('Pools', async () => {
    const pools = await client.listPools();
    const missing = [config.pvePool, config.pveTemplatePool].filter((p) => !pools.includes(p));
    for (const pool of missing) {
      add('FAIL', 'Pools', `The pool "${pool}" does not exist, or the token has no Pool.Audit on it.`, `${INSTALL}, step 1.`);
    }
    if (missing.length === 0) add('PASS', 'Pools', `"${config.pvePool}" and "${config.pveTemplatePool}" exist.`);
  });

  await step('Permissions', async () => {
    const permissions = await client.permissions();
    const poolOf = new Map((await vms()).flatMap((v) => (v.pool ? [[v.vmid, v.pool] as const] : [])));
    const findings = checkPermissions(permissions, config, poolOf, optional);
    for (const f of findings) report(f);
    if (findings.length === 0) add('PASS', 'Permissions', 'The token has the rights the console needs, and no others.');
    // Optional, so neither answer is a warning.
    add('PASS', 'Cluster page', 'Sys.Audit' in (permissions['/'] ?? {})
      ? 'The token has Sys.Audit, so the Cluster page can show the nodes and Ceph.'
      : `Without Sys.Audit (optional) the Cluster page shows less. ${INSTALL}, "Cluster page".`);
  });

  await step('Storage', async () => {
    const all = await client.listStorages();
    const wanted = [
      { name: config.pveStorage, setting: 'PVE_STORAGE', content: 'images' },
      ...(config.pveBackupStorage ? [{ name: config.pveBackupStorage, setting: 'PVE_BACKUP_STORAGE', content: 'backup' }] : []),
    ];
    for (const { name, setting, content } of wanted) {
      const entries = all.filter((s) => s.storage === name);
      const up = entries.filter((s) => s.status === 'available');
      if (entries.length === 0) {
        add('FAIL', 'Storage', `${setting} "${name}" is not listed: it does not exist, or the token has no right on it.`, `${INSTALL}, step 1.`);
      } else if (up.length === 0) {
        add('FAIL', 'Storage', `${setting} "${name}" is not available on any node.`, 'Look at the storage in the Proxmox page.');
      } else if (!up.some((s) => s.content.includes(content))) {
        add('FAIL', 'Storage', `${setting} "${name}" does not accept "${content}".`, `Datacenter > Storage in Proxmox shows what "${name}" may hold.`);
      } else if (content === 'backup' && up.some((s) => s.plugintype === 'pbs')) {
        add('FAIL', 'Storage', `${setting} "${name}" is a Proxmox Backup Server, whose archives the console cannot handle yet.`,
          `Choose a storage that keeps vzdump files, or remove ${setting}. ${INSTALL}, "Backups".`);
      } else {
        const free = Math.min(...up.map((s) => s.total - s.used));
        const text = `"${name}" has ${Math.floor(free / 1024 ** 3)} GB free.`;
        if (free < LOW_SPACE) add('WARN', 'Storage', text, 'Launching VMs fails when the storage is full.');
        else add('PASS', 'Storage', text);
      }
    }
  });

  await step('Network', async () => {
    const without: string[] = [];
    const online = (await client.listNodes()).filter((n) => n.online);
    for (const { node } of online) if (!(await client.listBridges(node)).includes(config.vmNetwork)) without.push(node);
    if (without.length > 0) {
      add('WARN', 'Network', `"${config.vmNetwork}" is not shown on: ${without.join(', ')}.`,
        'Check Datacenter > SDN in Proxmox (press Apply), and SDN.Use on the network.');
    } else add('PASS', 'Network', `"${config.vmNetwork}" is on every online node (${online.length}).`);
  });

  await step('Template', async () => {
    // Never even ask about a protected VM.
    const found = (await vms()).filter((v) => v.pool === config.pveTemplatePool && !config.protectedVmids.has(v.vmid));
    if (found.length === 0) {
      add('WARN', 'Template', `No template is in the pool "${config.pveTemplatePool}" yet.`,
        `${INSTALL}, step 2. Launching VMs is blocked until then; the other checks are still valid.`);
    }
    for (const vm of found.sort((a, b) => a.vmid - b.vmid)) {
      const { problems } = inspectTemplate(config, vm, await client.getConfig(vm.node, vm.vmid));
      if (problems.length > 0) add('FAIL', 'Template', `VM ${vm.vmid} (${vm.name}): ${problems.join(' ')}`, `${INSTALL}, step 2.`);
      else add('PASS', 'Template', `VM ${vm.vmid} (${vm.name}) can be approved.`);
    }
  });

  await step('VM numbers', async () => {
    const first = Array.from({ length: 10 }, (_, i) => config.vmidMin + i).filter((id) => id <= config.vmidMax);
    const probes = [...new Set([...first, config.vmidMax])];
    const taken: number[] = [];
    for (const id of probes) if (!(await client.isVmidFree(id))) taken.push(id);
    const range = `${config.vmidMin}-${config.vmidMax}`;
    if (taken.length === probes.length) {
      add('FAIL', 'VM numbers', `None of the numbers tried in ${range} is free.`, 'Set VMID_MIN and VMID_MAX to an unused range.');
    } else if (taken.length > 0) {
      add('WARN', 'VM numbers', `Already used: ${taken.join(', ')}.`, `Fine if the console made those VMs. Otherwise choose another range than ${range}.`);
    } else add('PASS', 'VM numbers', `The range ${range} looks free.`);
  });

  return ok;
}

export const formatFinding = (f: Finding) =>
  `${f.level.padEnd(6)}${f.check.padEnd(21)}${f.message}${f.fix ? `\n      Fix: ${f.fix}` : ''}`;

/** The command: reads the settings, runs the checks and returns the exit code (0 fine, 1 a problem, 2 it crashed). */
export async function preflightCommand(env: NodeJS.ProcessEnv, print: (line: string) => void): Promise<number> {
  const secrets = [env['PVE_TOKEN_SECRET'] ?? '', env['APP_SECRET'] ?? ''];
  try {
    let config: Config;
    try {
      config = loadConfig(env);
    } catch (err) {
      if (!(err instanceof ConfigError)) throw err;
      for (const problem of err.problems) print(redact(formatFinding({ level: 'FAIL', check: 'Settings', message: problem }), secrets));
      print(`Result: ${count(err.problems.length, 'problem')}. Nothing was changed in Proxmox.`);
      return 1;
    }
    secrets.push(config.pveTokenSecret, config.appSecret.toString('base64'));
    let problems = 0;
    let warnings = 0;
    const ok = await runPreflight(config, clientFor(config), (f) => {
      if (f.level === 'FAIL') problems += 1;
      if (f.level === 'WARN') warnings += 1;
      print(formatFinding(f));
    });
    print(`Result: ${count(problems, 'problem')}, ${count(warnings, 'warning')}. Nothing was changed in Proxmox.`);
    return ok ? 0 : 1;
  } catch (err) {
    print(redact(`The check itself failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`, secrets));
    return 2;
  }
}

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
