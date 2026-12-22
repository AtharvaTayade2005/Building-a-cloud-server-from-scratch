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
});
