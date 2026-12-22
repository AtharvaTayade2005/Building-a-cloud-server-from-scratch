// The console is killed at every awkward moment. It must carry on, and never copy a VM twice.
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { Stack, waitFor, type StackOptions } from './helpers.js';

async function setup(options: StackOptions = {}) {
  const stack = await Stack.start(options);
  const admin = await stack.admin();
  return { stack, admin };
}

describe('restart during a job', () => {
  it('RC1 during the copy: keeps polling the same task', async () => {
    const { stack, admin } = await setup({ sim: { cloneMs: 300 } });
    const { id } = await admin.create('web');
    await waitFor(() => stack.step(id)?.step === 'clone_wait');
    const upid = stack.step(id)?.upid;
    await stack.restart();
    expect(stack.step(id)?.upid).toBe(upid);
    await admin.waitState(id, 'running');
    expect(stack.clones()).toHaveLength(1);
  });

  it('RC2 after the copy was requested, before its task ID was saved: the task is found', async () => {
    const { stack, admin } = await setup({ sim: { cloneMs: 300 } });
    stack.sim.control.inject({ kind: 'slow', match: '/clone', ms: 400 });
    const { id } = await admin.create('web');
    await waitFor(() => stack.cloneTasks().length === 1);
    expect(stack.step(id)).toMatchObject({ step: 'clone', upid: null });
    await stack.restart();
    await admin.waitState(id, 'running');
    expect(stack.clones()).toHaveLength(1);
    expect(stack.cloneTasks()).toHaveLength(1);
  });

  it('RC3 intention saved but the request never arrived: exactly one copy is made', async () => {
    const { stack, admin } = await setup();
    stack.sim.control.inject({ kind: 'hold', match: '/clone', ms: 300 });
    const { id } = await admin.create('web');
    await waitFor(() => stack.clones().length === 1);
    expect(stack.step(id)?.submitted_at).not.toBeNull();
    await stack.restart();
    await admin.waitState(id, 'running');
    expect(stack.cloneTasks()).toHaveLength(1);
  });

  it.each(['clone_reply_lost_not_started', 'clone_reply_lost_started'] as const)(
    'RC7 during reconcile (%s): finishes with exactly one copy',
    async (kind) => {
      const { stack, admin } = await setup({ sim: { cloneMs: 300 } });
      // Slow task lists keep the job in "reconcile" long enough to kill the console there.
      stack.sim.control.inject({ kind });
      stack.sim.control.inject({ kind: 'slow', match: '/tasks', ms: 80, times: 6 });
      const { id } = await admin.create('web');
      await waitFor(() => stack.step(id)?.step === 'reconcile');
      await stack.restart();
      await admin.waitState(id, 'running');
      expect(stack.cloneTasks()).toHaveLength(1);
    },
  );

  it.each(['configure', 'resize', 'start'])('RC4 during %s: finishes', async (step) => {
    const { stack, admin } = await setup({ sim: { otherMs: 150 } });
    stack.sim.control.inject({ kind: 'slow', match: '/config', ms: 40, times: 1000 });
    const { id } = await admin.create('web', { size: 'medium' });
    await waitFor(() => stack.step(id)?.step === step && (step === 'configure' || stack.step(id)?.upid));
    await stack.restart();
    await admin.waitState(id, 'running');
    expect(stack.clones()).toHaveLength(1);
    expect(stack.simVm(id)?.config['scsi0']).toContain('size=48G');
  });

  it('never copies twice, whenever the restart happens', async () => {
    const { stack, admin } = await setup({ sim: { cloneMs: 60, otherMs: 30 } });
    for (const [i, after] of [0, 5, 15, 35, 70, 120].entries()) {
      const { id } = await admin.create(`web${i}`, { size: 'small' });
      await new Promise((r) => setTimeout(r, after));
      await stack.restart();
      await admin.waitState(id, 'running');
      expect(stack.cloneTasks().filter((t) => !t.running)).toHaveLength(i + 1);
      await admin.delete(`/api/vms/${id}`, { confirmName: `web${i}` });
      await waitFor(async () => (await admin.get(`/api/vms/${id}`)).status === 404);
    }
  });

  it('RC5 during cleanup: finishes and frees the limit', async () => {
    const { stack, admin } = await setup({ sim: { otherMs: 200 } });
    stack.sim.control.inject({ kind: 'clone_partial_managed' });
    const { id } = await admin.create('web');
    await waitFor(() => stack.step(id)?.step === 'cleanup' && stack.step(id)?.upid);
    await stack.restart();
    await admin.waitState(id, 'create_failed');
    expect(stack.sim.state.vms.has(stack.vmid(id))).toBe(false);
    expect((await admin.get('/api/me')).body.usage.vms).toBe(0);
  });

  it('RC5 during delete: finishes and frees the limit', async () => {
    const { stack, admin } = await setup({ sim: { otherMs: 200 } });
    const vm = await admin.running('web');
    await admin.delete(`/api/vms/${vm.id}`, { confirmName: 'web' });
    await waitFor(() => stack.step(vm.id)?.upid);
    await stack.restart();
    await waitFor(async () => (await admin.get(`/api/vms/${vm.id}`)).status === 404);
    expect(stack.sim.state.vms.has(stack.vmid(vm.id))).toBe(false);
    expect((await admin.get('/api/me')).body.usage.vms).toBe(0);
  });

  it('RC6 a changed APP_SECRET: the password cannot be read, so the VM is cleaned up', async () => {
    const { stack, admin } = await setup({ sim: { cloneMs: 300 } });
    const { id } = await admin.create('web');
    await waitFor(() => stack.step(id)?.step === 'clone_wait');
    await stack.restart({ APP_SECRET: randomBytes(32).toString('base64') });
    const vm = await admin.waitState(id, 'create_failed');
    expect(vm.job?.error?.code).toBe('SECRET_LOST');
    expect(stack.sim.state.vms.has(stack.vmid(id))).toBe(false);
  });
});
