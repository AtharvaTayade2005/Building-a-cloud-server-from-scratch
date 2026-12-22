// The simulator's rights and the read calls preflight makes. Like Proxmox, these lists leave out what the
// token has no right on, instead of answering 403.
import { afterEach, describe, expect, it } from 'vitest';
import { startSim, type Sim, type SimOptions } from '../src/index.js';

let sim: Sim;
afterEach(() => sim.stop());

const start = async (options: Partial<SimOptions> = {}) => (sim = await startSim(options));
const get = async (path: string, secret = sim.tokenSecret) => {
  const res = await fetch(`${sim.apiUrl}/api2/json${path}`, { headers: { authorization: `PVEAPIToken=${sim.tokenId}=${secret}` } });
  return { status: res.status, data: ((await res.json()) as { data: any }).data };
};
const send = async (method: string, path: string, params: Record<string, string> = {}) =>
  (
    await fetch(`${sim.apiUrl}/api2/json${path}`, {
      method,
      headers: { authorization: `PVEAPIToken=${sim.tokenId}=${sim.tokenSecret}`, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(),
    })
  ).status;
const storages = async () => [...new Set<string>((await get('/cluster/resources?type=storage')).data.map((s: any) => s.storage))];
const pools = async () => (await get('/pools')).data.map((p: any) => p.poolid);
const bridges = async () => (await get('/nodes/pve1/network?type=any_bridge')).data.map((n: any) => n.iface);

describe('simulator: rights and read calls', () => {
  it('answers the version, and only with a valid token', async () => {
    await start();
    expect((await get('/version')).data).toEqual({ version: '9.3.1', release: '9.3' });
    for (const path of ['/version', '/access/permissions', '/pools', '/nodes/pve1/network']) {
      expect((await get(path, 'wrong')).status).toBe(401);
    }
  });

  it('lists only pools, storages and networks the token has a right on', async () => {
    await start();
    expect([await pools(), await storages(), await bridges()]).toEqual([['console', 'templates'], ['vmpool'], ['labnet']]);
    sim.control.setAcl('/pool/templates', ['VM.Audit']);
    sim.control.setAcl('/storage/vmpool', null);
    sim.control.setAcl('/sdn/zones/pilot/labnet', null);
    expect([await pools(), await storages(), await bridges()]).toEqual([['console'], [], []]);
    sim.control.reset();
    expect([await pools(), await storages(), await bridges()]).toEqual([['console', 'templates'], ['vmpool'], ['labnet']]);
  });

  it('/access/permissions lists /vms/N for pool members but not VM 101', async () => {
    await start();
    const data = (await get('/access/permissions')).data;
    expect(data['/pool/console']['VM.PowerMgmt']).toBe(1);
    expect(data['/vms/9000']).toEqual({ 'VM.Audit': 1, 'VM.Clone': 1, 'Pool.Audit': 1 });
    expect(Object.keys(data)).not.toContain('/vms/101');
    expect(Object.keys(data)).not.toContain('/vms');
    expect(Object.keys(data)).not.toContain('/');
  });

  it('Sys.Audit is there only when asked for, and is passed down only if told to', async () => {
    await start({ audit: true });
    let data = (await get('/access/permissions')).data;
    expect(data['/']).toEqual({ 'Sys.Audit': 0 });
    expect(data['/nodes']).toEqual({ 'Sys.Audit': 1 });
    expect(data['/vms']).toBeUndefined();
    sim.control.setAcl('/', ['Sys.Audit']);
    data = (await get('/access/permissions')).data;
    expect(data['/vms']).toEqual({ 'Sys.Audit': 1 });
    // A path with rights of its own keeps them: nothing is added from above.
    expect(data['/storage/vmpool']['Sys.Audit']).toBeUndefined();
  });

  it('rights taken from the pool are gone from its VMs at once', async () => {
    await start();
    expect((await get('/nodes/pve1/qemu/9000/config')).status).toBe(200);
    sim.control.setAcl('/pool/templates', null);
    expect((await get('/nodes/pve1/qemu/9000/config')).status).toBe(403);
    expect((await get('/nodes/pve3/qemu/101/config')).status).toBe(403);
  });

  it('power actions need VM.PowerMgmt, and settings are refused on a stale copy', async () => {
    await start();
    sim.control.patch(5000, { pool: 'console', status: 'running' });
    const vm = `/nodes/pve1/qemu/5000`;
    const { digest } = (await get(`${vm}/config?current=1`)).data;
    expect(await send('PUT', `${vm}/config`, { digest, onboot: '1' })).toBe(200);
    expect(await send('PUT', `${vm}/config`, { digest, onboot: '0' })).toBe(500);
    expect(await send('PUT', `${vm}/config`, { cores: '4' })).toBe(200);
    expect((await get(`${vm}/config?current=1`)).data.cores).toBeUndefined();
    expect((await get(`${vm}/config`)).data.cores).toBe(4);
    for (const action of ['reboot', 'reset', 'suspend', 'resume']) {
      expect(await send('POST', `${vm}/status/${action}`), action).toBe(200);
      expect(await send('POST', `/nodes/pve3/qemu/101/status/${action}`), action).toBe(403);
    }
    sim.control.setAcl('/pool/console', ['VM.Audit']);
    for (const action of ['reboot', 'reset', 'suspend', 'resume']) expect(await send('POST', `${vm}/status/${action}`), action).toBe(403);
  });

  it('shows a paused VM as paused', async () => {
    await start();
    sim.control.patch(5000, { pool: 'console', status: 'running', paused: true });
    expect((await get('/nodes/pve1/qemu/5000/status/current')).data).toMatchObject({ status: 'running', qmpstatus: 'paused' });
    expect((await get('/cluster/resources?type=vm')).data.find((v: any) => v.vmid === 5000).status).toBe('paused');
  });

  it('graphs need VM.Audit and the agent VM.GuestAgent.Audit; neither works on VM 101', async () => {
    await start();
    sim.control.patch(5000, { pool: 'console', status: 'running' });
    const vm = '/nodes/pve1/qemu/5000';
    const agent = `${vm}/agent/network-get-interfaces`;
    expect((await get(`${vm}/rrddata?timeframe=hour`)).data).toHaveLength(60);
    expect((await get(`${vm}/rrddata?timeframe=decade`)).status).toBe(400);
    expect((await get(agent)).data.result[1].name).toBe('eth0');
    for (const path of ['rrddata?timeframe=hour', 'agent/network-get-interfaces', 'status/current']) {
      expect((await get(`/nodes/pve3/qemu/101/${path}`)).status, path).toBe(403);
    }
    sim.control.patch(5000, { status: 'stopped' });
    expect((await get(agent)).status).toBe(500);
    sim.control.setAcl('/pool/console', ['VM.Audit']);
    expect((await get(agent)).status).toBe(403);
    sim.control.setAcl('/pool/console', []);
    expect((await get(`${vm}/rrddata?timeframe=hour`)).status).toBe(403);
  });

  it('task lists filter by VM and time, and hide other accounts without Sys.Audit', async () => {
    await start();
    sim.tasks.start('pve1', 'qmstart', '5000', 'root@pam', { durationMs: 1 });
    sim.tasks.start('pve1', 'qmstop', '5000', sim.tokenId, { durationMs: 1 });
    const types = async (query: string) => (await get(`/nodes/pve1/tasks?${query}`)).data.map((t: any) => t.type);
    expect(await types('vmid=5000')).toEqual(['qmstop']);
    expect(await types('vmid=5001')).toEqual([]);
    expect(await types(`vmid=5000&since=${Math.floor(Date.now() / 1000) + 60}`)).toEqual([]);
    sim.control.setAcl('/nodes', ['Sys.Audit']);
    expect(await types('vmid=5000')).toEqual(['qmstop', 'qmstart']);
  });
});


describe('simulator: snapshots and disks', () => {
  const vmid = 5000;
  const make = async () => {
    await start();
    sim.control.patch(vmid, {
      pool: 'console',
      config: { description: 'now', scsi0: 'vmpool:vm-5000-disk-0,size=32G', cores: 1, net0: 'virtio=BC:24:11:00:00:01,bridge=labnet' },
    });
    return sim.state.vms.get(vmid)!;
  };
  const base = `/nodes/pve1/qemu/${vmid}`;
  const settled = () => new Promise((r) => setTimeout(r, 60));

  it('refuses snapshot calls without VM.Snapshot, and every one of them for VM 101', async () => {
    await make();
    const rights = sim.state.acl.get('/pool/console')!.privs;
    sim.control.setAcl('/pool/console', rights.filter((p) => p !== 'VM.Snapshot'));
    expect(await send('POST', `${base}/snapshot`, { snapname: 'one' })).toBe(403);
    expect(await send('DELETE', `${base}/snapshot/one`)).toBe(403);
    expect(await send('POST', `${base}/snapshot/one/rollback`)).toBe(403);
    sim.control.setAcl('/pool/console', rights);
    for (const [method, path] of [
      ['POST', 'snapshot'], ['DELETE', 'snapshot/x'], ['POST', 'snapshot/x/rollback'], ['PUT', 'config'],
    ] as const) {
      expect(await send(method, `/nodes/pve3/qemu/101/${path}`, { delete: 'scsi0', force: '1' })).toBe(403);
    }
    expect((await get('/nodes/pve3/qemu/101/snapshot')).status).toBe(403);
  });

  it('a rollback keeps the description and restores the rest; a later disk becomes unused', async () => {
    const vm = await make();
    expect(await send('POST', `${base}/snapshot`, { snapname: 'one' })).toBe(200);
    await settled();
    sim.control.patch(vmid, { config: { description: 'later', cores: 4, scsi1: 'vmpool:vm-5000-disk-1,size=8G' } });
    expect(await send('POST', `${base}/snapshot/one/rollback`)).toBe(200);
    await settled();
    expect(vm).toBe(sim.state.vms.get(vmid));
    expect(sim.state.vms.get(vmid)!.config).toMatchObject({ description: 'later', cores: 1, unused0: 'vmpool:vm-5000-disk-1' });
    expect(sim.state.vms.get(vmid)!.config['scsi1']).toBeUndefined();
  });

  it('checks the digest, and will not free a disk that a snapshot has', async () => {
    await make();
    expect(await send('PUT', `${base}/config`, { scsi1: 'vmpool:8', digest: 'old' })).toBe(500);
    const { digest } = (await get(`${base}/config`)).data;
    expect(await send('PUT', `${base}/config`, { scsi1: 'vmpool:8', digest })).toBe(200);
    expect(await send('POST', `${base}/snapshot`, { snapname: 'one' })).toBe(200);
    await settled();
    expect(await send('PUT', `${base}/config`, { delete: 'scsi1', force: '1' })).toBe(500);
    expect(await send('PUT', `${base}/config`, { delete: 'scsi1' })).toBe(200);
    expect(sim.state.vms.get(vmid)!.config['unused0']).toBe('vmpool:vm-5000-disk-1');
  });
});

describe('simulator: firewall', () => {
  const base = '/nodes/pve1/qemu/5000';
  it('needs VM.Config.Network to change, puts new rules first, and refuses VM 101', async () => {
    await start();
    sim.control.patch(5000, { pool: 'console' });
    expect(await send('POST', `${base}/firewall/rules`, { type: 'in', action: 'ACCEPT', dport: '22' })).toBe(200);
    expect(await send('POST', `${base}/firewall/rules`, { type: 'in', action: 'ACCEPT', dport: '80' })).toBe(200);
    expect((await get(`${base}/firewall/rules`)).data.map((r: any) => r.dport)).toEqual(['80', '22']);
    expect(await send('DELETE', `${base}/firewall/rules/0`, {})).toBe(200);
    const rights = sim.state.acl.get('/pool/console')!.privs;
    sim.control.setAcl('/pool/console', rights.filter((p) => p !== 'VM.Config.Network'));
    expect(await send('PUT', `${base}/firewall/options`, { enable: '1' })).toBe(403);
    expect(await send('POST', `${base}/firewall/rules`, { type: 'in', action: 'ACCEPT' })).toBe(403);
    expect(await send('DELETE', `${base}/firewall/rules/0`)).toBe(403);
    expect((await get('/nodes/pve3/qemu/101/firewall/rules')).status).toBe(403);
    expect(await send('PUT', '/nodes/pve3/qemu/101/firewall/options', { enable: '1' })).toBe(403);
  });

  it('shows the cluster firewall only with Sys.Audit on "/"', async () => {
    await start();
    expect((await get('/cluster/firewall/options')).status).toBe(403);
    sim.control.setAcl('/', ['Sys.Audit'], false);
    expect((await get('/cluster/firewall/options')).data).toEqual({});
  });
});

describe('simulator: backups', () => {
  const content = '/nodes/pve1/storage/cephfs/content';

  it('shows and removes only archives of VMs the token has rights on', async () => {
    await start({ backups: true });
    expect((await get(content)).data).toEqual([]);
    const foreign = encodeURIComponent(sim.state.backups[0]!.volid);
    expect(await send('PUT', `${content}/${foreign}`, { protected: '0' })).toBe(403);
    expect(await send('DELETE', `${content}/${foreign}`)).toBe(403);
    expect(await send('POST', '/nodes/pve3/vzdump', { vmid: '101', storage: 'cephfs' })).toBe(403);
    expect(sim.state.backups).toHaveLength(2);
  });

  it('refuses all of it without the right to use the storage', async () => {
    await start();
    expect((await get(content)).status).toBe(403);
    sim.control.patch(5000, { pool: 'console' });
    expect(await send('POST', '/nodes/pve1/vzdump', { vmid: '5000', storage: 'cephfs' })).toBe(403);
  });
});
