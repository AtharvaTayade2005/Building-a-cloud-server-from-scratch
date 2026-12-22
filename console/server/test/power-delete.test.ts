import { describe, expect, it } from 'vitest';
import { Stack, waitFor, type Client, type StackOptions } from './helpers.js';

async function setup(options: StackOptions = {}) {
  const stack = await Stack.start(options);
  const admin = await stack.admin();
  const vm = await admin.running('web');
  return { stack, admin, id: vm.id };
}

const stop = (c: Client, id: string, mode = 'shutdown') => c.post(`/api/vms/${id}/stop`, { mode });
const remove = (c: Client, id: string) => c.delete(`/api/vms/${id}`, { confirmName: 'web' });
const gone = (c: Client, id: string) => waitFor(async () => (await c.get(`/api/vms/${id}`)).status === 404);
const failedJob = (c: Client, id: string) =>
  waitFor(async () => {
    const vm = await c.vm(id);
    return vm.job?.status === 'failed' ? vm : undefined;
  });

describe('start and stop', () => {
  it('shuts down and starts again', async () => {
    const { stack, admin, id } = await setup();
    expect((await stop(admin, id)).status).toBe(202);
    await admin.waitState(id, 'stopped');
    expect(stack.simVm(id)?.status).toBe('stopped');
    expect(stack.mutations().at(-1)?.values).toMatchObject({ forceStop: '0', timeout: '60' });
    expect((await stop(admin, id)).body.error.code).toBe('WRONG_STATE');
    await admin.post(`/api/vms/${id}/start`);
    await admin.waitState(id, 'running');
    expect((await admin.post(`/api/vms/${id}/start`)).body.error.code).toBe('WRONG_STATE');
  });

  it('PW1 a guest that ignores shutdown: still running, and Force stop works', async () => {
    const { stack, admin, id } = await setup();
    stack.sim.control.inject({ kind: 'shutdown_timeout' });
    await stop(admin, id);
    const vm = await failedJob(admin, id);
    expect(vm).toMatchObject({ state: 'running', job: { error: { code: 'SHUTDOWN_TIMEOUT' } } });
    expect(vm.error?.message).toContain('Force stop');
    await stop(admin, id, 'force');
    const stopped = await admin.waitState(id, 'stopped');
    expect(stopped.error).toBeNull();
  });

  it('a VM locked by a backup gives a clear message', async () => {
    const { stack, admin, id } = await setup();
    stack.sim.control.patch(stack.vmid(id), { lock: 'backup' });
    await stop(admin, id, 'force');
    expect((await failedJob(admin, id)).job?.error?.code).toBe('VM_LOCKED');
  });

  it.each(['running', 'stopped'] as const)(
    'deleting a %s VM during a backup changes nothing, and works once the backup is over',
    async (state) => {
      const { stack, admin, id } = await setup();
      if (state === 'stopped') {
        await stop(admin, id, 'force');
        await admin.waitState(id, 'stopped');
      }
      const bob = await stack.user(admin, 'bob');
      stack.db.prepare('UPDATE vms SET owner_id = ? WHERE public_id = ?').run(bob.userId, id);
      stack.sim.control.patch(stack.vmid(id), { lock: 'backup' });
      expect((await remove(bob, id)).status).toBe(202);
      const vm = await failedJob(bob, id);
      expect(vm).toMatchObject({ state, job: { error: { code: 'VM_LOCKED' } }, error: { code: 'VM_LOCKED' } });
      expect((await bob.get('/api/me')).body.usage.vms).toBe(1);
      expect(stack.simVm(id)).toBeDefined();

      stack.sim.control.patch(stack.vmid(id), { lock: null });
      expect((await remove(bob, id)).status).toBe(202); // the owner, not only an admin
      await gone(bob, id);
    },
  );

  it.each(['cleanup_failed', 'delete_failed'] as const)(
    'a %s VM never becomes usable because a delete met a lock',
    async (state) => {
      const { stack, admin, id } = await setup();
      const bob = await stack.user(admin, 'bob');
      stack.db.prepare('UPDATE vms SET owner_id = ?, state = ? WHERE public_id = ?').run(bob.userId, state, id);
      stack.sim.control.patch(stack.vmid(id), { lock: 'backup' });
      expect((await remove(admin, id)).status).toBe(202);
      expect(await failedJob(admin, id)).toMatchObject({ state, error: { code: 'VM_LOCKED' } });
      expect((await bob.get('/api/me')).body.usage.vms).toBe(1);
      expect((await bob.post(`/api/vms/${id}/start`)).body.error.code).toBe('WRONG_STATE');
      expect((await remove(bob, id)).body.error.code).toBe('ADMIN_ONLY');

      stack.sim.control.patch(stack.vmid(id), { lock: null });
      expect((await remove(admin, id)).status).toBe(202);
      await gone(admin, id);
    },
  );

  it('a backup lock met while starting is named too', async () => {
    const { stack, admin, id } = await setup();
    await stop(admin, id, 'force');
    await admin.waitState(id, 'stopped');
    stack.sim.control.patch(stack.vmid(id), { lock: 'backup' });
    await admin.post(`/api/vms/${id}/start`);
    expect(await failedJob(admin, id)).toMatchObject({ state: 'stopped', job: { error: { code: 'VM_LOCKED' } } });
  });

  it('says in plain words that no VM number is left when it runs out while creating', async () => {
    const stack = await Stack.start({ env: { VMID_MIN: '5000', VMID_MAX: '5001' } });
    const admin = await stack.admin();
    await admin.running('web');
    stack.sim.control.patch(5001, {}); // used by a VM the console cannot see
    const vm = await admin.create('second');
    expect((await admin.waitState(vm.id, 'create_failed')).job?.error?.code).toBe('NO_VMID_LEFT');
  });

  it('never shows the Proxmox address when it cannot be reached', async () => {
    let offset = 0;
    const { stack, admin, id } = await setup({ now: () => Date.now() + offset });
    await stop(admin, id, 'force');
    await admin.waitState(id, 'stopped');
    stack.sim.control.inject({ kind: 'api_down', ms: 60_000 });
    await admin.post(`/api/vms/${id}/start`);
    await waitFor(() => stack.step(id)?.status === 'running');
    offset = 6 * 60_000;
    const vm = await failedJob(admin, id);
    expect(vm.job?.error).toEqual({ code: 'PROXMOX_UNREACHABLE', message: expect.any(String) });
    expect(vm.error).toEqual(vm.job?.error);
    expect(JSON.stringify(vm)).not.toMatch(/ECONN|127\.0\.0\.1|socket/);
    expect(stack.logs.some((l) => l.startsWith('job: cannot reach Proxmox'))).toBe(true);
  });

  it('refuses a second action while one is running', async () => {
    const { admin, id } = await setup({ sim: { otherMs: 200 } });
    await stop(admin, id);
    expect((await stop(admin, id)).body.error.code).toBe('VM_BUSY');
    expect((await remove(admin, id)).body.error.code).toBe('VM_BUSY');
  });

  it('starting checks every network card again', async () => {
    const { stack, admin, id } = await setup();
    await stop(admin, id, 'force');
    await admin.waitState(id, 'stopped');
    stack.sim.control.patch(stack.vmid(id), { config: { net1: 'virtio=BC:24:11:00:00:09,bridge=vmbr0' } });
    const starts = () => stack.mutations().filter((r) => r.path.endsWith('/status/start')).length;
    const before = starts();
    await admin.post(`/api/vms/${id}/start`);
    expect((await failedJob(admin, id)).job?.error?.code).toBe('NETWORK_NOT_ALLOWED');
    expect(starts()).toBe(before);
  });
});

describe('delete', () => {
  it('needs the name, stops a running VM first and confirms it is gone', async () => {
    const { stack, admin, id } = await setup();
    expect((await admin.delete(`/api/vms/${id}`, { confirmName: 'wrong' })).body.error.code).toBe('NAME_MISMATCH');
    expect((await remove(admin, id)).body.state).toBe('deleting');
    await gone(admin, id);
    const actions = stack.mutations().slice(-2).map((r) => `${r.method} ${r.path.split('/qemu/')[1]}`);
    expect(actions).toEqual(['POST 5000/status/stop', 'DELETE 5000']);
    expect(stack.mutations().at(-1)?.values).toEqual({ purge: '1', 'destroy-unreferenced-disks': '0' });
  });

  it('DE1 already removed by hand: deleted, and nothing is sent', async () => {
    const { stack, admin, id } = await setup();
    stack.sim.control.patch(stack.vmid(id), { remove: true });
    await remove(admin, id);
    await gone(admin, id);
    expect(stack.mutations().filter((r) => r.method === 'DELETE')).toEqual([]);
  });

  it('a double click makes one job', async () => {
    const { stack, admin, id } = await setup({ sim: { otherMs: 100 } });
    const [a, b] = await Promise.all([remove(admin, id), remove(admin, id)]);
    expect([a.status, b.status].sort()).toEqual([202, 409]);
    expect(stack.jobs(id)).toHaveLength(2); // create and one delete
    await gone(admin, id);
  });

  it('a failed delete stays, still counts, and an admin can retry', async () => {
    const { stack, admin, id } = await setup();
    stack.sim.control.inject({ kind: 'delete_fail' });
    await remove(admin, id);
    const vm = await admin.waitState(id, 'delete_failed');
    expect(vm.job?.error?.code).toBe('DELETE_FAILED');
    expect((await admin.get('/api/me')).body.usage.vms).toBe(1);
    await remove(admin, id);
    await gone(admin, id);
    expect((await admin.get('/api/me')).body.usage.vms).toBe(0);
  });

  it('a queued creation is cancelled at once; a running one cannot be deleted yet', async () => {
    const { stack, admin } = await setup();
    await stack.raiseLimits(admin);
    stack.sim.control.inject({ kind: 'slow', match: '/clone', ms: 200 });
    const busy = await admin.create('busy');
    const queued = await admin.create('later');
    await waitFor(() => stack.step(busy.id)?.status === 'running');
    expect((await admin.delete(`/api/vms/${busy.id}`, { confirmName: 'busy' })).body.error.code).toBe('VM_BUSY');
    const cancelled = await admin.delete(`/api/vms/${queued.id}`, { confirmName: 'later' });
    expect([cancelled.status, cancelled.body.state]).toEqual([200, 'deleted']);
    await admin.waitState(busy.id, 'running');
    expect(stack.cloneTasks()).toHaveLength(2); // "web" and "busy", never "later"
  });
});

describe('monitor', () => {
  it('shows changes made outside the console and flags a VM that disappeared', async () => {
    const { stack, admin, id } = await setup();
    stack.sim.control.patch(stack.vmid(id), { status: 'stopped' });
    await admin.waitState(id, 'stopped');
    stack.sim.control.patch(stack.vmid(id), { status: 'running' });
    await admin.waitState(id, 'running');

    stack.sim.control.patch(stack.vmid(id), { pool: null });
    const hidden = await waitFor(async () => {
      const vm = await admin.vm(id);
      return vm.error ? vm : undefined;
    });
    // Never assume it was deleted.
    expect(hidden).toMatchObject({ state: 'running', error: { code: 'NOT_FOUND_IN_PROXMOX' } });
    stack.sim.control.patch(stack.vmid(id), { pool: 'console' });
    await waitFor(async () => !(await admin.vm(id)).error);
  });

  it('keeps the last known state while Proxmox cannot be reached', async () => {
    const { stack, admin, id } = await setup();
    stack.sim.control.inject({ kind: 'api_down', ms: 60_000 });
    await waitFor(async () => !(await admin.get('/api/options')).body.proxmoxReachable);
    expect((await admin.vm(id)).state).toBe('running');
  });
});
