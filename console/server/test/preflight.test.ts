// The preflight check decides whether the real connection is safe, so each answer it can give is tried.
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import type { RequestListener, Server } from 'node:http';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { startSim, type Sim, type SimOptions } from '@console/sim';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig, type Config } from '../src/config.js';
import { clientFor, PveError } from '../src/proxmox/client.js';
import { OPTIONAL_PRIVILEGES } from '../src/services/preflight-permissions.js';
import { preflightCommand, runPreflight, type Finding, type ReadOnlyPve } from '../src/services/preflight.js';
import { makeCerts } from './helpers.js';

const sims: Sim[] = [];
const servers: Server[] = [];
let certs: string;
beforeAll(() => {
  certs = makeCerts();
});
afterAll(() => rmSync(certs, { recursive: true, force: true }));
afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    s.close();
  }
  for (const sim of sims.splice(0)) {
    // Preflight only reads, and never asks about VM 101.
    expect(sim.requests.filter((r) => r.method !== 'GET')).toEqual([]);
    expect(sim.requests.filter((r) => r.vmids.includes(101) || r.path.includes('/101'))).toEqual([]);
    await sim.stop();
  }
});

/** A simulator whose template pool holds only the templates named. */
async function cluster(templates: number[] = [9000], options: Partial<SimOptions> = {}): Promise<Sim> {
  const sim = await startSim(options);
  sims.push(sim);
  for (const vmid of [9000, 9001, 9002]) if (!templates.includes(vmid)) sim.control.patch(vmid, { remove: true });
  return sim;
}

const envFor = (sim: Sim, extra: Record<string, string> = {}): Record<string, string> => ({
  PUBLIC_URL: 'http://127.0.0.1:8080',
  LISTEN_HOST: '127.0.0.1',
  APP_SECRET: randomBytes(32).toString('base64'),
  PVE_API_URL: sim.apiUrl,
  PVE_TOKEN_ID: sim.tokenId,
  PVE_TOKEN_SECRET: sim.tokenSecret,
  PVE_POOL: 'console',
  PVE_TEMPLATE_POOL: 'templates',
  ...extra,
});

async function command(env: Record<string, string>): Promise<{ code: number; out: string; lines: string[] }> {
  const lines: string[] = [];
  const code = await preflightCommand(env, (l) => lines.push(l));
  return { code, out: lines.join('\n'), lines };
}

async function findings(config: Config, client: ReadOnlyPve = clientFor(config), optional = OPTIONAL_PRIVILEGES) {
  const all: Finding[] = [];
  const ok = await runPreflight(config, client, (f) => all.push(f), optional);
  return { ok, all, fails: all.filter((f) => f.level === 'FAIL'), warns: all.filter((f) => f.level === 'WARN') };
}

const check = (sim: Sim, extra: Record<string, string> = {}) => findings(loadConfig(envFor(sim, extra)));
const rights = (sim: Sim, path: string) => sim.state.acl.get(path)!.privs;
const without = (sim: Sim, path: string, priv: string) => sim.control.setAcl(path, rights(sim, path).filter((p) => p !== priv));

describe('preflight', () => {
  it('PF1: good rights and a good template give no problem, exit 0, only reading requests', async () => {
    const sim = await cluster();
    const { code, out } = await command(envFor(sim));
    expect(out).not.toMatch(/^(FAIL|WARN)/m);
    expect(out).toContain('PASS  Proxmox answers      Version 9.3.1.');
    expect(out).toContain('Result: 0 problems, 0 warnings. Nothing was changed in Proxmox.');
    expect(code).toBe(0);
    expect(sim.requests.length).toBeGreaterThan(5);
    expect(new Set(sim.requests.map((r) => r.method))).toEqual(new Set(['GET']));
  });

  it('PF2: no template yet is only a warning', async () => {
    const { code, out } = await command(envFor(await cluster([])));
    expect(out).toContain('WARN  Template             No template is in the pool "templates" yet.');
    expect(out).toContain('Result: 0 problems, 1 warning.');
    expect(code).toBe(0);
  });

  it('PF3: a template with a card on vmbr0 fails and names the card', async () => {
    const { code, out } = await command(envFor(await cluster([9001])));
    expect(out).toMatch(/^FAIL  Template .*9001.*net1 is on "vmbr0"/m);
    expect(code).toBe(1);
  });

  it('PF4: VM.Clone missing on the template pool fails', async () => {
    const sim = await cluster();
    without(sim, '/pool/templates', 'VM.Clone');
    const { ok, fails } = await check(sim);
    expect(ok).toBe(false);
    expect(fails.map((f) => f.message)).toContain('Missing on /pool/templates: VM.Clone.');
    expect(fails[0]?.fix).toContain("pveum role modify ConsoleTemplate --privs \"VM.Clone\" --append 1");
    expect(fails[0]?.fix).toContain('pveum acl modify /pool/templates --tokens');
  });

  it('PF5: VM.Snapshot missing warns that snapshots will not work', async () => {
    const sim = await cluster();
    without(sim, '/pool/console', 'VM.Snapshot');
    const config = loadConfig(envFor(sim));
    const shipped = await findings(config);
    expect(shipped.warns.map((f) => f.message)).toEqual([expect.stringContaining("Snapshots won't work")]);
    expect(shipped.ok).toBe(true);
    // A right for a feature that is not in use is not mentioned.
    const off = OPTIONAL_PRIVILEGES.map((o) => (o.priv === 'VM.Snapshot' ? { ...o, inUse: false } : o));
    const quiet = await findings(config, clientFor(config), off);
    expect([quiet.fails, quiet.warns]).toEqual([[], []]);
  });

  it('PF6: rights on "/", on "/vms" or on VM 101 fail', async () => {
    for (const [path, priv] of [['/', 'VM.PowerMgmt'], ['/vms', 'VM.PowerMgmt'], ['/vms/101', 'VM.Audit']] as const) {
      const sim = await cluster();
      sim.control.setAcl(path, [priv]);
      const { ok, fails } = await check(sim);
      expect([path, ok]).toEqual([path, false]);
      expect(fails.some((f) => f.message.includes(` ${path}`) && f.message.includes(priv))).toBe(true);
    }
  });

  it('PF7: SDN.Use on vmbr0 fails', async () => {
    const sim = await cluster();
    sim.control.setAcl('/sdn/zones/localnetwork/vmbr0', ['SDN.Use']);
    const { fails } = await check(sim);
    expect(fails.map((f) => f.message)).toEqual([expect.stringContaining('/sdn/zones/localnetwork/vmbr0')]);
  });

  it('PF8: Sys.Audit passed down from "/" gives exactly one warning', async () => {
    const sim = await cluster([9000], { audit: true });
    const expected = await check(sim);
    expect([expected.fails, expected.warns]).toEqual([[], []]);
    sim.control.setAcl('/', ['Sys.Audit'], true);
    const { ok, warns, fails } = await check(sim);
    expect(fails).toEqual([]);
    expect(warns).toHaveLength(1);
    expect(warns[0]?.message).toContain('Sys.Audit on "/"');
    expect(ok).toBe(true);
  });

  it('PF9: wrong CA, wrong name, wrong token and a closed port are explained differently, exit 1', async () => {
    const file = (n: string) => readFileSync(join(certs, n));
    const tls = async (name: string) => {
      const answer: RequestListener = (_req, res) => void res.end(JSON.stringify({ data: { version: '9.3.1' } }));
      const server = createServer({ cert: file(`${name}.pem`), key: file(`${name}.key`) }, answer) as unknown as Server;
      servers.push(server);
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      return `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
    };
    const sim = await cluster();
    const cases = {
      wrongCa: { PVE_API_URL: await tls('server'), PVE_CA_FILE: join(certs, 'other.pem') },
      wrongName: { PVE_API_URL: await tls('misnamed'), PVE_CA_FILE: join(certs, 'ca.pem') },
      wrongToken: { PVE_TOKEN_SECRET: randomUUID() },
      closedPort: { PVE_API_URL: 'http://127.0.0.1:1' },
    };
    const messages: string[] = [];
    for (const extra of Object.values(cases)) {
      const { code, lines } = await command(envFor(sim, extra));
      expect(code).toBe(1);
      expect(lines[0]).toMatch(/^FAIL  Proxmox answers/);
      // It stops at the connection: nothing else can be checked.
      expect(lines).toHaveLength(2);
      messages.push(lines[0]!.split('\n')[0]!);
    }
    expect(messages).toEqual([
      expect.stringContaining('not signed by the CA'),
      expect.stringContaining('another name or address'),
      expect.stringContaining('refused the API token'),
      expect.stringContaining('connection refused'),
    ]);
    // With the right CA and name the certificate is accepted.
    const good = await command(envFor(sim, { PVE_API_URL: await tls('server'), PVE_CA_FILE: join(certs, 'ca.pem') }));
    expect(good.lines[0]).toContain('PASS  Proxmox answers');
  });

  it('PF10: a secret inside an error from Proxmox is not printed', async () => {
    const sim = await cluster();
    const config = loadConfig(envFor(sim));
    const real = clientFor(config);
    const client: ReadOnlyPve = {
      version: () => real.version(),
      permissions: () => real.permissions(),
      listStorages: () => real.listStorages(),
      listVms: () => real.listVms(),
      listNodes: () => real.listNodes(),
      listBridges: (node) => real.listBridges(node),
      getConfig: (node, vmid) => real.getConfig(node, vmid),
      isVmidFree: (vmid) => real.isVmidFree(vmid),
      listPools: () => Promise.reject(new PveError(500, `echo ${config.pveTokenSecret} ${config.appSecret.toString('base64')}`)),
    };
    const { all, fails } = await findings(config, client);
    expect(fails.map((f) => f.check)).toEqual(['Pools']);
    expect(fails[0]?.message).toContain('[redacted]');
    const text = JSON.stringify(all);
    expect(text).not.toContain(config.pveTokenSecret);
    expect(text).not.toContain(config.appSecret.toString('base64'));
    // The other checks still ran.
    expect(all.map((f) => f.check)).toContain('VM numbers');
  });

  it('PF11: Proxmox 8 fails', async () => {
    const sim = await cluster();
    sim.state.version = '8.4.1';
    const { code, out } = await command(envFor(sim));
    expect(out).toMatch(/^FAIL  Proxmox answers .*8\.4\.1/m);
    expect(code).toBe(1);
  });

  it('bad settings exit 1 and name the variable', async () => {
    const { code, out } = await command(envFor(await cluster(), { PVE_TOKEN_SECRET: 'nonsense', PVE_BACKUP_STORAGE: 'a b' }));
    expect(code).toBe(1);
    expect(out).toContain('PVE_TOKEN_SECRET:');
    expect(out).toContain('PVE_BACKUP_STORAGE:');
    expect(out).not.toContain('nonsense');
  });

  it('a CA file without a certificate fails before anything is sent; open http is a warning', async () => {
    const sim = await cluster();
    const config = loadConfig(envFor(sim, { LISTEN_HOST: '0.0.0.0' }));
    const open = await findings(config);
    expect(open.warns.map((f) => f.check)).toEqual(['Settings']);
    const sent = sim.requests.length;
    const broken = await findings({ ...config, pveCa: Buffer.from('\uFEFFnot a certificate', 'utf16le') });
    expect(broken.ok).toBe(false);
    expect(sim.requests.length).toBe(sent);
  });

  it('judges rights beyond what the console needs', async () => {
    const cases: [string, string, 'WARN' | 'FAIL'][] = [
      ['/pool/console', 'VM.Migrate', 'WARN'],
      ['/pool/console', 'VM.GuestAgent.Unrestricted', 'FAIL'],
      ['/pool/console', 'Permissions.Modify', 'FAIL'],
      ['/pool/templates', 'VM.GuestAgent.Audit', 'WARN'],
      ['/pool/templates', 'VM.Allocate', 'FAIL'],
      ['/storage/vmpool', 'Datastore.AllocateTemplate', 'WARN'],
      ['/storage/vmpool', 'Datastore.Allocate', 'FAIL'],
      ['/storage/other', 'Datastore.Audit', 'WARN'],
      ['/storage/other', 'Datastore.AllocateSpace', 'FAIL'],
      ['/vms/7000', 'VM.Audit', 'FAIL'],
      ['/nodes', 'Sys.Modify', 'FAIL'],
      ['/sdn/zones/pilot', 'SDN.Use', 'WARN'],
      ['/sdn/zones/pilot/other', 'SDN.Use', 'FAIL'],
    ];
    for (const [path, priv, level] of cases) {
      const sim = await cluster();
      sim.control.setAcl(path, [...(sim.state.acl.get(path)?.privs ?? []), priv]);
      const { all } = await check(sim);
      const bad = all.filter((f) => f.level !== 'PASS');
      expect([path, priv, [...new Set(bad.map((f) => f.level))]]).toEqual([path, priv, [level]]);
      expect(bad.map((f) => f.message).join(' ')).toContain(priv);
    }
  });

  it('checks the storage, the network and the VM numbers', async () => {
    const sim = await cluster();
    sim.state.storages.get('vmpool')!.used = sim.state.storages.get('vmpool')!.total - 10 * 1024 ** 3;
    sim.control.patch(5000, {});
    sim.control.setAcl('/sdn/zones/pilot/labnet', null);
    const { all } = await check(sim, { PVE_BACKUP_STORAGE: 'cephfs' });
    const at = (name: string) => all.filter((f) => f.check === name).map((f) => `${f.level} ${f.message}`);
    expect(at('Storage')).toEqual(['WARN "vmpool" has 10 GB free.', expect.stringContaining('FAIL PVE_BACKUP_STORAGE "cephfs" is not listed')]);
    expect(at('Network')).toEqual(['WARN "labnet" is not shown on: pve1, pve3, pve4.']);
    expect(at('VM numbers')).toEqual(['WARN Already used: 5000.']);
    expect(at('Permissions')).toEqual(['FAIL Missing SDN.Use for the network "labnet".']);
  });

  it('R15 fails a Proxmox Backup Server as the backup storage, which the console cannot use', async () => {
    const sim = await cluster();
    sim.control.setAcl('/storage/cephfs', ['Datastore.AllocateSpace', 'Datastore.Audit']);
    sim.state.storages.get('cephfs')!.plugintype = 'pbs';
    const { ok, fails } = await check(sim, { PVE_BACKUP_STORAGE: 'cephfs' });
    expect(ok).toBe(false);
    expect(fails.map((f) => f.message)).toEqual([expect.stringContaining('Proxmox Backup Server')]);
  });

  it('accepts a configured backup storage, and fails one that cannot hold backups', async () => {
    const sim = await cluster();
    sim.control.setAcl('/storage/cephfs', ['Datastore.AllocateSpace', 'Datastore.Audit']);
    const good = await check(sim, { PVE_BACKUP_STORAGE: 'cephfs' });
    expect([good.fails, good.warns]).toEqual([[], []]);
    sim.state.storages.get('cephfs')!.content = 'iso';
    const bad = await check(sim, { PVE_BACKUP_STORAGE: 'cephfs' });
    expect(bad.fails.map((f) => f.message)).toEqual(['PVE_BACKUP_STORAGE "cephfs" does not accept "backup".']);
  });
});
