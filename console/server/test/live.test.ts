// What a VM is doing: addresses, usage, graphs and Proxmox's own task list.
import { describe, expect, it } from 'vitest';
import type { MetricPoint, VmLive, VmTask } from '../src/api-types.js';
import { Stack, waitFor, type StackOptions } from './helpers.js';

async function setup(options: StackOptions = {}) {
  const stack = await Stack.start(options);
  const admin = await stack.admin();
  const bob = await stack.user(admin, 'bob');
  const { id } = await bob.running('web');
  const live = async () => (await bob.get<VmLive>(`/api/vms/${id}/live`)).body;
  const tasks = async () => (await bob.get<{ items: VmTask[] }>(`/api/vms/${id}/tasks`)).body.items;
  return { stack, admin, bob, id, live, tasks };
}

describe('live data', () => {
  it('shows usage, addresses and disks of a running VM', async () => {
    const { live } = await setup();
    const data = await live();
    expect(data).toMatchObject({ addresses: ['192.168.100.1'], disks: [{ id: 'scsi0', sizeGb: 32, boot: true }] });
    expect(data.memoryTotalBytes).toBe(2 * 1024 ** 3);
    expect(data.cpuPercent).toBeGreaterThan(0);
    expect(data.uptimeSeconds).not.toBeNull();
  });

  it('LV1 an agent that is down gives no addresses, and only usable ones are passed on', async () => {
    const { stack, id, live } = await setup();
    stack.sim.control.patch(stack.vmid(id), { agent: { down: true } });
    expect((await live()).addresses).toBeNull();
    stack.sim.control.patch(stack.vmid(id), {
      agent: { addresses: ['evil', '<b>', '127.0.0.1', 'fe80::1', 'fe80::2%eth0', '169.254.1.1', '0.0.0.0', '192.168.100.5'] },
    });
    expect((await live()).addresses).toEqual(['192.168.100.5']);
    stack.sim.control.patch(stack.vmid(id), { agent: { addresses: Array.from({ length: 20 }, (_, i) => `172.16.0.${i + 1}`) } });
    expect((await live()).addresses).toHaveLength(8);
  });

  it('works without the right to ask the agent', async () => {
    const { stack, live } = await setup();
    stack.sim.control.setAcl('/pool/console', stack.sim.state.acl.get('/pool/console')!.privs.filter((p) => p !== 'VM.GuestAgent.Audit'));
    expect(await live()).toMatchObject({ addresses: null, disks: [{ id: 'scsi0' }] });
  });

  it('a stopped VM has no usage, and the agent is not asked', async () => {
    const { stack, bob, id, live } = await setup();
    await bob.post(`/api/vms/${id}/stop`, { mode: 'force' });
    await bob.waitState(id, 'stopped');
    const before = stack.sim.requests.length;
    expect(await live()).toMatchObject({ uptimeSeconds: null, cpuPercent: null, addresses: null, disks: [{ id: 'scsi0' }] });
    expect(stack.sim.requests.slice(before).some((r) => r.path.includes('/agent/'))).toBe(false);
  });

  it('gives graph points, with gaps where Proxmox has no value', async () => {
    const { stack, bob, id } = await setup();
    // An old VM: every graph shows only the time since the VM was made.
    stack.db.prepare('UPDATE vms SET created_at = created_at - ?').run(40 * 86_400_000);
    for (const range of ['hour', 'day', 'week', 'month']) {
      const res = await bob.get<{ items: MetricPoint[] }>(`/api/vms/${id}/metrics?range=${range}`);
      expect([range, res.status, res.body.items.length]).toEqual([range, 200, 60]);
      const [first, gap] = [res.body.items[0]!, res.body.items[22]!];
      expect(first.cpuPercent).toBeGreaterThan(0);
      expect(first.memoryPercent).toBeLessThan(100);
      expect(gap).toMatchObject({ cpuPercent: null, memoryPercent: null, netIn: null, netOut: null, diskRead: null, diskWrite: null });
    }
    expect((await bob.get(`/api/vms/${id}/metrics?range=year`)).status).toBe(400);
  });

  it('a VM the console cannot prove is its own is not read', async () => {
    const { stack, bob, id } = await setup();
    stack.sim.control.patch(stack.vmid(id), { config: { description: 'someone else' } });
    for (const path of ['live', 'metrics', 'tasks']) {
      const res = await bob.get(`/api/vms/${id}/${path}`);
      expect([path, res.status, res.body.error.code]).toEqual([path, 409, 'NOT_OUR_VM']);
    }
  });
});

describe('Proxmox tasks', () => {
  it('lists this VM\'s tasks, newest first, without names of servers, accounts or addresses', async () => {
    const { stack, bob, id, tasks } = await setup({ sim: { audit: true } });
    stack.sim.control.inject({ kind: 'task_fail', match: 'qmreset' });
    await bob.post(`/api/vms/${id}/reset`);
    await waitFor(() => stack.step(id)!.status === 'failed');
    const failed = [...stack.sim.tasks.tasks.values()].find((t) => t.type === 'qmreset')!;
    failed.exitstatus = `ssh to 192.168.7.7 (fd00:1:2:3::4) on pve3 as console@pve!sim failed: ${failed.upid}`;
    const list = await tasks();
    expect(list.map((t) => t.type)).toEqual(['qmreset', 'qmstart']);
    expect(list[0]).toMatchObject({ result: 'failed', detail: 'ssh to [address] ([address]) on [server] as [account] failed: [task]' });
    expect(list[1]).toMatchObject({ result: 'ok', detail: null });
    expect(JSON.stringify(list)).not.toMatch(/UPID|pve\d|@pve|192\.168/);
  });

  it('IS3 a VM that gets an old number does not show the old VM\'s tasks', async () => {
    const stack = await Stack.start({ env: { VMID_MIN: '5000', VMID_MAX: '5001' } });
    const admin = await stack.admin();
    const alice = await stack.user(admin, 'alice');
    const bob = await stack.user(admin, 'bob');
    for (const name of ['one', 'two']) {
      const old = await alice.running(name);
      await alice.delete(`/api/vms/${old.id}`, { confirmName: name });
      await waitFor(async () => (await alice.get(`/api/vms/${old.id}`)).status === 404);
    }
    for (const task of stack.sim.tasks.tasks.values()) task.starttime -= 3600;
    const next = await bob.running('next');
    expect(stack.vmid(next.id)).toBe(5000);
    const list = (await bob.get<{ items: VmTask[] }>(`/api/vms/${next.id}/tasks`)).body.items;
    expect(list.map((t) => t.type)).toEqual(['qmstart']);
    // Proxmox keeps its graphs by VM number, so they reach back into the old owners' time.
    const { created_at: made } = stack.db.prepare('SELECT created_at FROM vms WHERE public_id = ?').get(next.id) as { created_at: number };
    for (const range of ['hour', 'day', 'week', 'month']) {
      const points = (await bob.get<{ items: MetricPoint[] }>(`/api/vms/${next.id}/metrics?range=${range}`)).body.items;
      expect(points.filter((p) => p.at < made), range).toEqual([]);
    }
  });

  it('skips a server that does not answer', async () => {
    const { stack, tasks } = await setup();
    stack.sim.control.inject({ kind: 'node_offline', node: 'pve4', ms: 60_000 });
    expect((await tasks()).map((t) => t.type)).toEqual(['qmstart']);
  });
});
