// The guard decides what the console may touch. Whenever something is not as expected: change nothing.
import { describe, expect, it } from 'vitest';
import { assertManaged, GuardError, type GuardDeps } from '../src/proxmox/guard.js';
import { Stack, waitFor, type Client } from './helpers.js';
import { openScreen } from './screen.js';

async function setup() {
  const stack = await Stack.start();
  const admin = await stack.admin();
  return { stack, admin };
}

const changes = (stack: Stack) => stack.mutations().filter((r) => !r.path.endsWith('/clone')).length;
const rowId = (stack: Stack, id: string) => (stack.db.prepare('SELECT id FROM vms WHERE public_id = ?').get(id) as { id: number }).id;

async function fails(admin: Client, id: string, path: string, body: unknown): Promise<string | undefined> {
  const res = await admin.request(path === '' ? 'DELETE' : 'POST', `/api/vms/${id}${path}`, body);
  expect(res.status, res.text).toBe(202);
  const vm = await waitFor(async () => {
    const v = await admin.vm(id);
    return v.job?.status === 'failed' ? v : undefined;
  });
  return vm.job?.error?.code;
}

describe('cleanup', () => {
  it('CL1 a half copy outside the pool is left alone for an admin', async () => {
    const { stack, admin } = await setup();
    stack.sim.control.inject({ kind: 'clone_partial' });
    const { id } = await admin.create('web');
    const vm = await admin.waitState(id, 'cleanup_failed');
    expect(vm.job?.error?.code).toBe('CLONE_FAILED');
    expect(vm.error?.detail).toContain('NOT_VISIBLE');
    expect(stack.mutations().filter((r) => r.method === 'DELETE')).toEqual([]);
    expect(stack.simVm(id)).toBeDefined();
    expect((await admin.get('/api/admin/status')).body.needsAttention.map((v: { id: string }) => v.id)).toEqual([id]);
  });

  it('a half copy inside the pool with our marker is removed', async () => {
    const { stack, admin } = await setup();
    stack.sim.control.inject({ kind: 'clone_partial_managed' });
    const { id } = await admin.create('web');
    await admin.waitState(id, 'create_failed');
    expect(stack.sim.state.vms.has(stack.vmid(id))).toBe(false);
  });

  it('an admin can retry after removing the leftover by hand', async () => {
    const { stack, admin } = await setup();
    const bob = await stack.user(admin, 'bob');
    stack.sim.control.inject({ kind: 'clone_partial' });
    const { id } = await bob.create('web');
    await bob.waitState(id, 'cleanup_failed');
    expect((await bob.delete(`/api/vms/${id}`, { confirmName: 'web' })).body.error.code).toBe('ADMIN_ONLY');
    stack.sim.control.patch(stack.vmid(id), { remove: true });
    const before = changes(stack);
    expect((await admin.delete(`/api/vms/${id}`, { confirmName: 'web' })).status).toBe(202);
    await waitFor(async () => (await admin.get(`/api/vms/${id}`)).status === 404);
    expect(changes(stack)).toBe(before);
  });
});

describe('guard', () => {
  const breakers: [string, (stack: Stack, vmid: number) => void][] = [
    ['NOT_VISIBLE', (s, v) => s.sim.control.patch(v, { pool: null })],
    ['WRONG_POOL', (s, v) => s.sim.control.patch(v, { pool: 'templates' })],
    ['IS_TEMPLATE', (s, v) => (s.sim.state.vms.get(v)!.template = true)],
    ['NO_MARKER', (s, v) => s.sim.control.patch(v, { config: { description: 'somebody else\n' } })],
    ['NO_MARKER', (s, v) => s.sim.control.patch(v, { config: { description: null } })],
  ];

  it.each(breakers)('CL2 %s: start, stop, delete and screen change nothing', async (reason, breakIt) => {
    const { stack, admin } = await setup();
    const running = await admin.running('up');
    const stopped = await admin.running('down');
    await admin.post(`/api/vms/${stopped.id}/stop`, { mode: 'force' });
    await admin.waitState(stopped.id, 'stopped');
    breakIt(stack, stack.vmid(running.id));
    breakIt(stack, stack.vmid(stopped.id));
    const before = changes(stack);

    await expect(assertManaged(stack.app.ctx, rowId(stack, running.id))).rejects.toMatchObject({ reason });
    // The screen first: a failed job would not change the VM's state, but keep the order simple.
    const screen = await openScreen(stack, admin, running.id);
    expect(await screen.closeCode()).toBe(4500);
    expect(await fails(admin, stopped.id, '/start', {})).toBe('NOT_OUR_VM');
    expect(await fails(admin, running.id, '/stop', { mode: 'force' })).toBe('NOT_OUR_VM');
    expect(await fails(admin, running.id, '', { confirmName: 'up' })).toBe('NOT_OUR_VM');
    expect((await admin.vm(running.id)).state).toBe('delete_failed');
    expect(changes(stack)).toBe(before);
  });

  it('refuses numbers outside the range, protected numbers and rows that are gone, without asking Proxmox', async () => {
    const { stack, admin } = await setup();
    const vm = await admin.running('web');
    const id = rowId(stack, vm.id);
    const { ctx } = stack.app;
    const reason = async (config: Partial<GuardDeps['config']>, row = id) => {
      try {
        await assertManaged({ db: ctx.db, client: ctx.client, config: { ...ctx.config, ...config } }, row);
        return 'passed';
      } catch (err) {
        return (err as GuardError).reason;
      }
    };
    expect(await reason({})).toBe('passed');
    expect(await reason({ vmidMin: 6000, vmidMax: 6999 })).toBe('OUT_OF_RANGE');
    expect(await reason({ protectedVmids: new Set([stack.vmid(vm.id)]) })).toBe('PROTECTED');
    expect(await reason({}, 9999)).toBe('NO_DB_ROW');
    stack.db.prepare("UPDATE vms SET state = 'deleted' WHERE id = ?").run(id);
    expect(await reason({})).toBe('NO_DB_ROW');
  });

  it('a database row pointing at VM 101 is refused before any request names it', async () => {
    const { stack, admin } = await setup();
    const vm = await admin.running('web');
    stack.db.prepare('UPDATE vms SET vmid = 101 WHERE public_id = ?').run(vm.id);
    await expect(assertManaged(stack.app.ctx, rowId(stack, vm.id))).rejects.toMatchObject({ reason: 'OUT_OF_RANGE' });
  });

  it('GD1 follows a VM that was moved to another node', async () => {
    const { stack, admin } = await setup();
    const vm = await admin.running('web');
    const target = stack.simVm(vm.id)!.node === 'pve4' ? 'pve1' : 'pve4';
    stack.sim.control.migrate(stack.vmid(vm.id), target);
    await admin.post(`/api/vms/${vm.id}/stop`, { mode: 'force' });
    await admin.waitState(vm.id, 'stopped');
    await admin.post(`/api/vms/${vm.id}/start`);
    await admin.waitState(vm.id, 'running');
    await admin.delete(`/api/vms/${vm.id}`, { confirmName: 'web' });
    await waitFor(async () => (await admin.get(`/api/vms/${vm.id}`)).status === 404);
    expect(stack.mutations().at(-1)?.path).toBe(`/nodes/${target}/qemu/5000`);
  });
});
