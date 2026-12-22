import { describe, expect, it } from 'vitest';
import { Stack, waitFor } from './helpers.js';

async function setup(options: Parameters<typeof Stack.start>[0] = {}) {
  const stack = await Stack.start(options);
  const admin = await stack.admin();
  return { stack, admin };
}

describe('creating a VM', () => {
  it('copies, configures, grows the disk, checks the network and starts', async () => {
    const { stack, admin } = await setup();
    const accepted = await admin.create('web', { size: 'medium' });
    expect(accepted).toMatchObject({ state: 'queued', job: { kind: 'create', status: 'queued', step: 'queued', queuePosition: 1 } });
    const vm = await admin.waitState(accepted.id, 'running');
    expect(vm).toMatchObject({ error: null, job: null, cores: 2, memoryMb: 4096, diskGb: 48 });
    const sim = stack.simVm(vm.id)!;
    expect(sim).toMatchObject({ status: 'running', pool: 'console' });
    expect(sim.config).toMatchObject({ cores: 2, memory: 4096, ciuser: 'student', description: `cloud-console:${vm.id}\n` });
    expect(sim.config['net0']).toMatch(/bridge=labnet,mtu=1$/);
    expect(sim.config['scsi0']).toContain('size=48G');
    expect(sim.config['cipassword']).toBe('vm-password-1');
    expect(sim.config['ipconfig0']).toBeUndefined();
    expect(stack.jobs(vm.id)).toMatchObject([{ status: 'succeeded', secret: null, upid: null }]);
    expect(stack.clones()).toHaveLength(1);
  });

  it('sends the network address setting only when configured', async () => {
    const { stack, admin } = await setup({ env: { VM_IPCONFIG: 'ip=dhcp' } });
    const vm = await admin.running('web');
    expect(stack.simVm(vm.id)?.config['ipconfig0']).toBe('ip=dhcp');
  });

  it('shows the progress of the copy', async () => {
    const { admin } = await setup({ sim: { cloneMs: 300 } });
    const vm = await admin.create('web');
    await waitFor(async () => {
      const job = (await admin.vm(vm.id)).job;
      return job?.step === 'clone_wait' && (job.percent ?? 0) > 0;
    });
  });

  it('copies one at a time and shows the place in the queue', async () => {
    const { stack, admin } = await setup({ sim: { cloneMs: 100 } });
    await stack.raiseLimits(admin);
    const ids: string[] = [];
    for (const name of ['a', 'b', 'c']) ids.push((await admin.create(name)).id);
    await waitFor(async () => (await admin.vm(ids[2]!)).job?.queuePosition === 2);
    expect((await admin.get('/api/options')).body).toMatchObject({ createsRunning: 1, createsQueued: 2 });
    let most = 0;
    await waitFor(async () => {
      most = Math.max(most, stack.cloneTasks().filter((t) => t.running).length);
      return (await admin.vm(ids[2]!)).state === 'running';
    });
    expect(most).toBe(1);
    expect(stack.cloneTasks()).toHaveLength(3);
  });

  it('NW1 a network card that appears after the copy: never started, cleaned up', async () => {
    const { stack, admin } = await setup();
    stack.sim.control.inject({ kind: 'add_net_after_clone' });
    const { id } = await admin.create('web');
    const vm = await admin.waitState(id, 'create_failed');
    expect(vm.job?.error?.code).toBe('NETWORK_NOT_ALLOWED');
    expect(stack.mutations().filter((r) => r.path.endsWith('/status/start'))).toEqual([]);
    expect(stack.sim.state.vms.has(stack.vmid(id))).toBe(false);
  });

  it('CR1 reply lost but the copy started: the same task is picked up, no second copy', async () => {
    const { stack, admin } = await setup({ sim: { cloneMs: 200 } });
    stack.sim.control.inject({ kind: 'clone_reply_lost_started' });
    const { id } = await admin.create('web');
    await admin.waitState(id, 'running');
    expect(stack.clones()).toHaveLength(1);
    expect(stack.cloneTasks()).toHaveLength(1);
  });

  it('CR2 reply lost and nothing started: sent once more, one VM', async () => {
    const { stack, admin } = await setup();
    stack.sim.control.inject({ kind: 'clone_reply_lost_not_started' });
    const { id } = await admin.create('web');
    await admin.waitState(id, 'running');
    expect(stack.clones().map((r) => r.values['newid'])).toEqual(['5000', '5000']);
    expect(stack.cloneTasks()).toHaveLength(1);
  });

  it('a second lost request ends the job without a third try', async () => {
    const { stack, admin } = await setup();
    stack.sim.control.inject({ kind: 'clone_reply_lost_not_started', times: 2 });
    const { id } = await admin.create('web');
    await admin.waitState(id, 'create_failed');
    expect(stack.clones()).toHaveLength(2);
    expect(stack.cloneTasks()).toHaveLength(0);
  });

  it('CR3 a number used by a VM the console cannot see is skipped', async () => {
    const { stack, admin } = await setup();
    stack.sim.control.patch(5000, {});
    const vm = await admin.running('web');
    expect(stack.vmid(vm.id)).toBe(5001);
    expect(stack.mutations().filter((r) => r.vmids.includes(5000))).toEqual([]);
  });

  it('CR4 a node going offline during the copy does not fail the job', async () => {
    const { stack, admin } = await setup({ sim: { cloneMs: 300 } });
    const { id } = await admin.create('web');
    await waitFor(() => stack.step(id)?.step === 'clone_wait');
    stack.sim.control.inject({ kind: 'node_offline', ms: 600 });
    await admin.waitState(id, 'running');
    expect(stack.cloneTasks()).toHaveLength(1);
  });

  it('a copy that takes too long is stopped and cleaned up', async () => {
    let offset = 0;
    const { stack, admin } = await setup({ sim: { cloneMs: 60_000 }, now: () => Date.now() + offset });
    const { id } = await admin.create('web');
    await waitFor(() => stack.step(id)?.step === 'clone_wait');
    offset = 181 * 60_000;
    await waitFor(() => stack.step(id)?.status === 'failed');
    expect(stack.step(id)).toMatchObject({ error_code: 'CLONE_TIMEOUT' });
    expect(stack.sim.state.vms.has(stack.vmid(id))).toBe(false);
  });

  it.each([
    ['clone_fail_clean', 'CLONE_FAILED', 'I/O error'],
    ['storage_lock_timeout', 'CLONE_FAILED', "'storage-vmpool'-locked command timed out"],
    ['configure_fail', 'CONFIGURE_FAILED', 'no quorum'],
    ['resize_fail', 'RESIZE_FAILED', 'No space left'],
  ] as const)("%s: the step, its meaning and Proxmox's words are shown, and nothing is left", async (kind, code, words) => {
    const { stack, admin } = await setup();
    stack.sim.control.inject({ kind });
    const { id } = await admin.create('web', { size: 'medium' });
    const vm = await admin.waitState(id, 'create_failed');
    expect(vm.job).toMatchObject({ status: 'failed', error: { code } });
    expect(vm.job?.error?.detail).toContain(words);
    expect(vm.error?.message).toBeTruthy();
    expect(stack.sim.state.vms.has(stack.vmid(id))).toBe(false);
    expect(stack.jobs(id)[0]).toMatchObject({ secret: null });
  });

  it('a VM that will not start is kept, stopped, and can be started again', async () => {
    const { stack, admin } = await setup();
    stack.sim.control.inject({ kind: 'start_fail' });
    const { id } = await admin.create('web');
    const vm = await admin.waitState(id, 'stopped');
    expect(vm.job).toMatchObject({ failedStep: 'start', error: { code: 'START_FAILED' } });
    expect(stack.simVm(id)).toBeDefined();
    expect((await admin.post(`/api/vms/${id}/start`)).status).toBe(202);
    expect((await admin.waitState(id, 'running')).error).toBeNull();
  });

  it('works with linked clones', async () => {
    const { stack, admin } = await setup({ env: { CLONE_MODE: 'linked' } });
    await admin.running('web');
    expect(stack.clones()[0]?.values['full']).toBe('0');
  });
});
