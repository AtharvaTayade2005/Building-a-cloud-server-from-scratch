// Proxmox's cluster-wide list shows running/stopped several seconds late. Nothing may act on that old value.
import { describe, expect, it } from 'vitest';
import { Stack, waitFor, type Client } from './helpers.js';
import { openScreen } from './screen.js';

const LAG = 600; // many job polls (10 ms) and monitor ticks (30 ms)
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function setup() {
  const stack = await Stack.start({ sim: { statusLagMs: LAG } });
  const admin = await stack.admin();
  const { id } = await admin.running('web');
  return { stack, admin, id };
}

/** Waits for the newest job to end, whatever the outcome. */
const jobDone = (stack: Stack, id: string) => waitFor(() => ['succeeded', 'failed'].includes(stack.step(id)!.status));
const act = async (stack: Stack, admin: Client, id: string, path: string, body: unknown = {}) => {
  expect((await admin.post(`/api/vms/${id}/${path}`, body)).status).toBe(202);
  await jobDone(stack, id);
};
const starts = (stack: Stack) => stack.mutations().filter((r) => r.path.endsWith('/status/start')).length;

describe('status lag', () => {
  it('delete while running: stopped once, then destroyed', async () => {
    const { stack, admin, id } = await setup();
    await pause(LAG + 100);
    const before = stack.mutations().length;
    expect((await admin.delete(`/api/vms/${id}`, { confirmName: 'web' })).status).toBe(202);
    await jobDone(stack, id);
    expect(stack.step(id)).toMatchObject({ status: 'succeeded' });
    expect(stack.mutations().slice(before).map((r) => r.method + r.path.split('/qemu/')[1])).toEqual(['POST5000/status/stop', 'DELETE5000']);
  });

  it('start right after stop really starts the VM', async () => {
    const { stack, admin, id } = await setup();
    await pause(LAG + 100);
    await act(stack, admin, id, 'stop', { mode: 'force' });
    const before = starts(stack);
    await act(stack, admin, id, 'start');
    expect(starts(stack)).toBe(before + 1);
    expect(stack.simVm(id)?.status).toBe('running');
    await pause(100);
    expect((await admin.vm(id)).state).toBe('running');
  });

  it('stop right after start really stops the VM', async () => {
    const { stack, admin, id } = await setup();
    // No pause: the list still says "stopped" from before the first start.
    await act(stack, admin, id, 'stop', { mode: 'force' });
    expect(stack.simVm(id)?.status).toBe('stopped');
    await pause(LAG + 100);
    expect((await admin.vm(id)).state).toBe('stopped');
  });

  it('after a launch the VM stays "running" and its screen stays open', async () => {
    const { stack, admin, id } = await setup();
    await pause(100); // several monitor ticks while the list is still old
    expect((await admin.vm(id)).state).toBe('running');
    const screen = await (await openScreen(stack, admin, id)).handshake();
    await pause(150);
    expect((await admin.vm(id)).state).toBe('running');
    expect(screen.closed).toBeUndefined();
  });

  it('a failed stop shows the real status, not the listed one', async () => {
    const { stack, admin, id } = await setup();
    stack.sim.control.inject({ kind: 'shutdown_timeout' });
    await act(stack, admin, id, 'stop', { mode: 'shutdown' });
    expect((await admin.vm(id)).state).toBe('running');
  });
});
