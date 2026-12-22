import { describe, expect, it } from 'vitest';
import { ORIGIN, Stack, waitFor, type Client, type StackOptions } from './helpers.js';

async function setup(options: StackOptions = {}) {
  const stack = await Stack.start(options);
  const admin = await stack.admin();
  const vm = await admin.running('web');
  return { stack, admin, id: vm.id };
}

const act = (c: Client, id: string, action: string, body: unknown = {}) => c.post(`/api/vms/${id}/${action}`, body);
/** Waits for the newest job to end. */
const ended = async (stack: Stack, c: Client, id: string) => {
  await waitFor(() => ['succeeded', 'failed'].includes(stack.step(id)!.status));
  return c.vm(id);
};
const run = async (stack: Stack, c: Client, id: string, action: string, body: unknown = {}) => {
  const res = await act(c, id, action, body);
  expect(res.status, res.text).toBe(202);
  return ended(stack, c, id);
};
const stopped = async (stack: Stack, c: Client, id: string) => run(stack, c, id, 'stop', { mode: 'force' });
/** Changing requests sent to one address below the VM. */
const sent = (stack: Stack, tail: string) => stack.mutations().filter((r) => r.path.endsWith(tail)).length;

describe('power actions', () => {
  it('reboots and resets, and sends each once', async () => {
    const { stack, admin, id } = await setup();
    for (const action of ['reboot', 'reset']) {
      const vm = await run(stack, admin, id, action);
      expect(vm).toMatchObject({ state: 'running', paused: false, job: null, error: null });
      expect(sent(stack, `/status/${action}`)).toBe(1);
    }
  });

  it('PW2 a paused VM cannot be shut down or restarted, and resumes', async () => {
    const { stack, admin, id } = await setup();
    expect(await run(stack, admin, id, 'pause')).toMatchObject({ state: 'running', paused: true, job: null });
    for (const [action, body] of [['stop', { mode: 'shutdown' }], ['reboot', {}], ['reset', {}], ['pause', {}], ['start-at-boot', { enabled: true }]] as const) {
      expect((await act(admin, id, action, body)).body.error.code, action).toBe('WRONG_STATE');
    }
    expect(await run(stack, admin, id, 'resume')).toMatchObject({ state: 'running', paused: false });
    expect((await act(admin, id, 'resume')).body.error.code).toBe('WRONG_STATE');
  });

  it('a paused VM can be force-stopped or deleted', async () => {
    const { stack, admin, id } = await setup();
    await run(stack, admin, id, 'pause');
    expect(await stopped(stack, admin, id)).toMatchObject({ state: 'stopped', paused: false });
    await run(stack, admin, id, 'start');
    await run(stack, admin, id, 'pause');
    expect((await admin.delete(`/api/vms/${id}`, { confirmName: 'web' })).status).toBe(202);
    await waitFor(async () => (await admin.get(`/api/vms/${id}`)).status === 404);
  });

  it('notices a pause and a resume made outside the console', async () => {
    const { stack, admin, id } = await setup();
    stack.sim.control.patch(stack.vmid(id), { paused: true });
    await waitFor(async () => (await admin.vm(id)).paused);
    stack.sim.control.patch(stack.vmid(id), { paused: false });
    await waitFor(async () => !(await admin.vm(id)).paused);
  });

  it('PW3 a reboot whose reply is lost is not sent again', async () => {
    const { stack, admin, id } = await setup();
    stack.sim.control.inject({ kind: 'reply_lost', match: '/status/reboot' });
    const vm = await run(stack, admin, id, 'reboot');
    expect(vm).toMatchObject({ state: 'running', job: { status: 'failed', error: { code: 'ACTION_UNKNOWN' } } });
    expect(sent(stack, '/status/reboot')).toBe(1);
  });

  it('a console killed after sending a reset does not send it again', async () => {
    const { stack, admin, id } = await setup();
    stack.sim.control.inject({ kind: 'slow', match: '/status/reset', ms: 300 });
    await act(admin, id, 'reset');
    await waitFor(() => sent(stack, '/status/reset') === 1);
    await stack.restart();
    expect((await ended(stack, admin, id)).job?.error?.code).toBe('ACTION_UNKNOWN');
    expect(sent(stack, '/status/reset')).toBe(1);
  });

  it('a console killed while a reboot task runs waits for that task', async () => {
    const { stack, admin, id } = await setup({ sim: { otherMs: 200 } });
    await act(admin, id, 'reboot');
    await waitFor(() => stack.step(id)?.upid);
    await stack.restart();
    expect(await ended(stack, admin, id)).toMatchObject({ state: 'running', job: null });
    expect(sent(stack, '/status/reboot')).toBe(1);
  });

  it('a pause whose reply is lost is recognised from the VM itself', async () => {
    const { stack, admin, id } = await setup();
    stack.sim.control.inject({ kind: 'reply_lost', match: '/status/suspend' });
    expect(await run(stack, admin, id, 'pause')).toMatchObject({ paused: true, job: null });
    expect(sent(stack, '/status/suspend')).toBe(1);
  });

  it('a guest that ignores the reboot, and a failed task, say so', async () => {
    const { stack, admin, id } = await setup();
    stack.sim.control.inject({ kind: 'shutdown_timeout' });
    expect((await run(stack, admin, id, 'reboot')).job?.error?.code).toBe('SHUTDOWN_TIMEOUT');
    stack.sim.control.inject({ kind: 'task_fail', match: 'qmreset' });
    const vm = await run(stack, admin, id, 'reset');
    expect(vm).toMatchObject({ state: 'running', job: { error: { code: 'POWER_FAILED' } }, error: { code: 'POWER_FAILED' } });
  });

  it('PW4 a pending network card on vmbr0 stops a reboot before it is sent', async () => {
    const { stack, admin, id } = await setup();
    stack.sim.control.patch(stack.vmid(id), { pending: { net0: 'virtio=BC:24:11:00:00:09,bridge=vmbr0' } });
    expect((await run(stack, admin, id, 'reboot')).job?.error?.code).toBe('NETWORK_NOT_ALLOWED');
    expect(sent(stack, '/status/reboot')).toBe(0);
  });
});

describe('a restart, which Proxmox finishes after its task', () => {
  it('R3 waits for the guest to be started again, also across a restart of the console', async () => {
    const { stack, admin, id } = await setup({ sim: { rebootStartMs: 600 } });
    await act(admin, id, 'reboot');
    await waitFor(() => [...stack.sim.tasks.tasks.values()].some((t) => t.type === 'qmreboot' && !t.running));
    await stack.restart();
    expect(await ended(stack, admin, id)).toMatchObject({ state: 'running', job: null });
    expect(sent(stack, '/status/reboot')).toBe(1);
  });

  it('R3 a VM that in fact runs gets no new size', async () => {
    // The monitor is slowed down, so the console still believes the VM is off.
    const { stack, admin, id } = await setup({ timing: { monitorMs: 60_000 } });
    await stopped(stack, admin, id);
    await run(stack, admin, id, 'size', { size: 'large' });
    stack.sim.control.patch(stack.vmid(id), { status: 'running' });
    const before = stack.mutations().length;
    const vm = await run(stack, admin, id, 'size', { size: 'small' });
    expect(vm).toMatchObject({ cores: 4, memoryMb: 8192, job: { error: { code: 'CONFIGURE_FAILED' } } });
    expect(stack.mutations()).toHaveLength(before);
  });

  it('R3 counts the larger of the settings in force and the waiting ones', async () => {
    const { stack, admin, id } = await setup();
    await stopped(stack, admin, id);
    await run(stack, admin, id, 'size', { size: 'large' });
    stack.sim.control.patch(stack.vmid(id), { pending: { cores: 1, memory: 2048 } });
    stack.sim.control.inject({ kind: 'configure_fail' });
    const vm = await run(stack, admin, id, 'size', { size: 'medium' });
    expect(vm).toMatchObject({ cores: 4, memoryMb: 8192, job: { error: { code: 'CONFIGURE_FAILED' } } });
  });
});

describe('size and start at boot', () => {
  it('changes the size of a stopped VM and counts what it really has', async () => {
    const { stack, admin, id } = await setup();
    await stopped(stack, admin, id);
    const vm = await run(stack, admin, id, 'size', { size: 'medium' });
    expect(vm).toMatchObject({ state: 'stopped', size: 'medium', cores: 2, memoryMb: 4096, diskGb: 32, job: null });
    expect((await admin.get('/api/me')).body.usage).toMatchObject({ cores: 2, memoryMb: 4096, diskGb: 32 });
    expect(await run(stack, admin, id, 'size', { size: 'small' })).toMatchObject({ size: 'small', cores: 1, memoryMb: 2048 });
    expect((await admin.get('/api/me')).body.usage).toMatchObject({ cores: 1, memoryMb: 2048 });
    expect(await run(stack, admin, id, 'start')).toMatchObject({ state: 'running' });
  });

  it('SZ1 refuses a size change while the VM runs', async () => {
    const { stack, admin, id } = await setup();
    const before = stack.mutations().length;
    expect((await act(admin, id, 'size', { size: 'medium' })).body.error.code).toBe('WRONG_STATE');
    expect(stack.mutations()).toHaveLength(before);
  });

  it('SZ2 more processors set in Proxmox block the start until the size is set again', async () => {
    const { stack, admin, id } = await setup();
    await stopped(stack, admin, id);
    stack.sim.control.patch(stack.vmid(id), { config: { cores: 16 } });
    const vm = await run(stack, admin, id, 'start');
    expect(vm).toMatchObject({ state: 'stopped', job: { error: { code: 'SIZE_MISMATCH' } } });
    expect(sent(stack, '/status/start')).toBe(1); // only the one at creation
    expect(await run(stack, admin, id, 'size', { size: 'small' })).toMatchObject({ cores: 1, job: null });
    expect(await run(stack, admin, id, 'start')).toMatchObject({ state: 'running' });
  });

  it('a failed change records what the VM really has', async () => {
    const { stack, admin, id } = await setup();
    await stopped(stack, admin, id);
    stack.sim.control.inject({ kind: 'configure_fail' });
    const vm = await run(stack, admin, id, 'size', { size: 'large' });
    expect(vm).toMatchObject({ state: 'stopped', size: 'small', cores: 1, memoryMb: 2048, job: { error: { code: 'CONFIGURE_FAILED' } } });
  });

  it('R2 a failed change never raises what the VM may start with', async () => {
    const { stack, admin, id } = await setup();
    await stopped(stack, admin, id);
    stack.sim.control.patch(stack.vmid(id), { config: { cores: 16, memory: 65536 } });
    stack.sim.control.inject({ kind: 'configure_fail' });
    const failed = await run(stack, admin, id, 'size', { size: 'small' });
    expect(failed).toMatchObject({ size: 'small', cores: 1, memoryMb: 2048, job: { error: { code: 'CONFIGURE_FAILED' } } });
    expect((await run(stack, admin, id, 'start')).job?.error?.code).toBe('SIZE_MISMATCH');
    expect(sent(stack, '/status/start')).toBe(1); // only the one at creation
  });

  it('a change whose reply is lost is not needed twice', async () => {
    const { stack, admin, id } = await setup();
    await stopped(stack, admin, id);
    const before = sent(stack, '/config');
    stack.sim.control.inject({ kind: 'reply_lost', match: '/config' });
    expect(await run(stack, admin, id, 'size', { size: 'medium' })).toMatchObject({ cores: 2, job: null });
    expect(sent(stack, '/config')).toBe(before + 1);
  });

  it('a change that never arrived is sent again', async () => {
    const { stack, admin, id } = await setup();
    await stopped(stack, admin, id);
    const before = sent(stack, '/config');
    stack.sim.control.inject({ kind: 'hold', method: 'PUT', match: '/config', ms: 700 }); // the console gives up after 500 ms
    expect(await run(stack, admin, id, 'size', { size: 'medium' })).toMatchObject({ cores: 2, job: null });
    expect(sent(stack, '/config')).toBe(before + 2);
  });

  it('switches start at boot on and off', async () => {
    const { stack, admin, id } = await setup();
    expect(await run(stack, admin, id, 'start-at-boot', { enabled: true })).toMatchObject({ startAtBoot: true, state: 'running' });
    expect(stack.simVm(id)?.config['onboot']).toBe(1);
    expect(await run(stack, admin, id, 'start-at-boot', { enabled: false })).toMatchObject({ startAtBoot: false });
    expect(stack.simVm(id)?.config['onboot']).toBe(0);
  });
});

describe('notes and tags', () => {
  it('MK1 are kept here only: nothing is sent to Proxmox and the VM is still recognised', async () => {
    const { stack, admin, id } = await setup();
    const before = stack.sim.requests.filter((r) => r.method !== 'GET').length;
    const description = stack.simVm(id)?.config['description'];
    const notes = 'cloud-console:other\n\n<b>"quoted"</b>';
    const res = await admin.patch(`/api/vms/${id}`, { notes, tags: ['web', 'web', 'lab-1'] });
    expect([res.status, res.body.notes, res.body.tags]).toEqual([200, notes, ['web', 'lab-1']]);
    expect((await admin.patch(`/api/vms/${id}`, { tags: [] })).body).toMatchObject({ notes, tags: [] });
    expect(stack.mutations()).toHaveLength(before);
    expect(stack.simVm(id)?.config['description']).toBe(description);
    expect(await run(stack, admin, id, 'reboot')).toMatchObject({ job: null });
    const activity = JSON.stringify((await admin.get('/api/activity')).body);
    expect(activity).toContain('vm.notes');
    expect(activity).not.toContain('quoted');
  });

  it('refuses bad tags, long notes and an empty change', async () => {
    const { admin, id } = await setup();
    for (const body of [{}, { tags: ['A'] }, { tags: ['-x'] }, { tags: Array(11).fill('a') }, { notes: 'x'.repeat(2001) }, { notes: 'a\u0000b' }]) {
      expect((await admin.patch(`/api/vms/${id}`, body)).status, JSON.stringify(body).slice(0, 40)).toBe(400);
    }
  });
});

describe('missing rights', () => {
  it('ER1 a right taken away is named, and the VM is left as it was', async () => {
    const { stack, admin, id } = await setup();
    stack.sim.control.setAcl('/pool/console', ['VM.Audit', 'VM.Config.CPU', 'Pool.Audit']);
    for (const action of ['reboot', 'pause']) {
      const vm = await run(stack, admin, id, action);
      expect(vm, action).toMatchObject({ state: 'running', paused: false, job: { error: { code: 'MISSING_PERMISSION' } } });
      expect(vm.job?.error?.message).not.toContain(ORIGIN);
    }
    expect(stack.simVm(id)?.status).toBe('running');
  });
});
