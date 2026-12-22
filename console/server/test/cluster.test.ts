// The cluster page, and what still works with only the rights of the first version.
import { describe, expect, it } from 'vitest';
import type { ClusterInfo } from '../src/api-types.js';
import { run, Stack, waitFor, withVm } from './helpers.js';

const read = async (c: Awaited<ReturnType<Stack['admin']>>) => c.get<ClusterInfo>('/api/admin/cluster');

describe('cluster page', () => {
  it('CL2 shows what it may, without Sys.Audit and then with it', async () => {
    const without = await Stack.start();
    const first = (await read(await without.admin())).body;
    expect(first.notPermitted).toEqual(['nodes', 'ceph', 'firewall']);
    expect(first.nodes).toHaveLength(3);
    expect(first.nodes[0]).toEqual({ name: 'pve1', online: true, cpuPercent: null, cores: null, memoryUsed: null, memoryTotal: null, uptimeSeconds: null });
    expect([first.ceph, first.clusterFirewall]).toEqual([null, null]);
    // Shared storage appears once.
    expect(first.storages).toEqual([{ name: 'vmpool', node: null, used: expect.any(Number), total: expect.any(Number) }]);

    const audit = await Stack.start({ sim: { audit: true } });
    audit.sim.state.ceph = { health: 'HEALTH_WARN', checks: ['mon on 192.0.2.11:6789/0 is slow, also fe80:0:0:1::2'], osdsUp: 2, osdsTotal: 3 };
    const res = await read(await audit.admin());
    expect(res.body).toMatchObject({
      notPermitted: [], clusterFirewall: false,
      ceph: { health: 'HEALTH_WARN', messages: ['mon on [address] is slow, also [address]'], osdsUp: 2, osdsTotal: 3 },
    });
    expect(res.body.nodes[0]).toMatchObject({ cpuPercent: 7, cores: 32, uptimeSeconds: 93000 });
    expect(res.text).not.toMatch(/\d+\.\d+\.\d+\.\d+|fe80/);
  });

  it('is for administrators only', async () => {
    const stack = await Stack.start({ sim: { audit: true } });
    const admin = await stack.admin();
    const user = await stack.user(admin, 'bob');
    expect((await read(user)).status).toBe(403);
  });
});

describe('with only the rights of the first version', () => {
  it('everything from before works, and the new features name the missing right', async () => {
    const { stack, bob, id, stop } = await withVm({ env: { PVE_BACKUP_STORAGE: 'cephfs' } });
    const rights = stack.sim.state.acl.get('/pool/console')!.privs;
    stack.sim.control.setAcl('/pool/console', rights.filter((p) => !['VM.Snapshot', 'VM.GuestAgent.Audit', 'VM.Backup'].includes(p)));
    await stop();
    expect(await run(stack, bob, id, 'start', {})).toMatchObject({ state: 'running', job: null });
    expect((await bob.get(`/api/vms/${id}/live`)).body).toMatchObject({ addresses: null });
    for (const [path, body] of [['snapshots', { label: 's' }], ['backups', { label: 'b' }]] as const) {
      expect([path, (await run(stack, bob, id, path, body)).job?.error?.code]).toEqual([path, 'MISSING_PERMISSION']);
      expect([path, (await bob.get(`/api/vms/${id}/${path}`)).body.items]).toEqual([path, []]);
    }
    expect((await bob.delete(`/api/vms/${id}`, { confirmName: 'web' })).status).toBe(202);
    await waitFor(() => (stack.db.prepare('SELECT state FROM vms WHERE public_id = ?').get(id) as { state: string }).state === 'deleted');
  });
});
