// Snapshots and rollback. A rollback must never leave a VM that could start on another network or above its
// owner's limits.
import { describe, expect, it } from 'vitest';
import type { Snapshot } from '../src/api-types.js';
import { ended, run, sent, waitFor, withVm, type Client, type Stack } from './helpers.js';

const list = async (c: Client, id: string) => (await c.get<{ items: Snapshot[] }>(`/api/vms/${id}/snapshots`)).body.items;
const take = (stack: Stack, c: Client, id: string, label = 'before') => run(stack, c, id, 'snapshots', { label });
const rollback = (stack: Stack, c: Client, id: string, item: string, name = 'web') =>
  run(stack, c, id, `snapshots/${item}/rollback`, { confirmName: name });
const item = async (c: Client, id: string, label = 'before') => (await list(c, id)).find((s) => s.label === label)!.id;

describe('snapshots', () => {
  it('takes a snapshot of a running VM and removes it', async () => {
    const { stack, bob, id, usage } = await withVm();
    expect(await take(stack, bob, id)).toMatchObject({ state: 'running', job: null });
    expect(await list(bob, id)).toEqual([expect.objectContaining({ label: 'before', diskGb: 32, state: 'ready' })]);
    expect(stack.simVm(id)!.snapshots).toHaveLength(1);
    expect(await usage()).toMatchObject({ snapshots: 1 });
    await run(stack, bob, id, `snapshots/${await item(bob, id)}`, {}, 'DELETE');
    expect(await list(bob, id)).toEqual([]);
    expect(stack.simVm(id)!.snapshots).toEqual([]);
    expect(await usage()).toMatchObject({ snapshots: 0 });
  });

  it('MK1 keeps the label here only', async () => {
    const { stack, bob, id } = await withVm();
    const label = 'cloud-console:other "quoted" <b>';
    const description = stack.simVm(id)!.config['description'];
    await take(stack, bob, id, label);
    expect((await list(bob, id))[0]!.label).toBe(label);
    expect(stack.mutations().some((r) => JSON.stringify(r.values).includes('quoted'))).toBe(false);
    expect(stack.simVm(id)!.config['description']).toBe(description);
    expect((await bob.post(`/api/vms/${id}/snapshots`, { label: 'two\nlines' })).status).toBe(400);
  });

  it('SN1 rolling back keeps the current size', async () => {
    const { stack, bob, id, stop, usage } = await withVm();
    await stop();
    await run(stack, bob, id, 'size', { size: 'large' });
    await take(stack, bob, id);
    await run(stack, bob, id, 'size', { size: 'small' });
    const before = await usage();
    const vm = await rollback(stack, bob, id, await item(bob, id));
    expect(vm).toMatchObject({ state: 'stopped', size: 'small', cores: 1, memoryMb: 2048, job: null });
    expect(stack.simVm(id)!.config).toMatchObject({ cores: 1, memory: 2048 });
    expect(await usage()).toEqual(before);
  });

  it('SN2 going back to a bigger disk is refused when the space is used elsewhere', async () => {
    const { stack, bob, id, stop, usage } = await withVm({}, { diskGb: 64 });
    await stop();
    await take(stack, bob, id, 'small');
    await run(stack, bob, id, 'disks/scsi0/grow', { sizeGb: 64 });
    await take(stack, bob, id, 'big');
    expect(await rollback(stack, bob, id, await item(bob, id, 'small'))).toMatchObject({ diskGb: 32, job: null });
    expect(await usage()).toMatchObject({ diskGb: 32 });
    await bob.running('second');
    const res = await bob.post(`/api/vms/${id}/snapshots/${await item(bob, id, 'big')}/rollback`, { confirmName: 'web' });
    expect([res.status, res.body.error.code]).toEqual([409, 'QUOTA_EXCEEDED']);
  });

  it('SN3 a snapshot with a card on vmbr0 is never started', async () => {
    const { stack, bob, id, stop } = await withVm();
    await take(stack, bob, id);
    await stop();
    stack.simVm(id)!.snapshots![0]!.config['net0'] = 'virtio=BC:24:11:00:00:09,bridge=vmbr0';
    const starts = sent(stack, '/status/start');
    expect((await rollback(stack, bob, id, await item(bob, id))).job?.error?.code).toBe('NETWORK_NOT_ALLOWED');
    expect((await run(stack, bob, id, 'start')).job?.error?.code).toBe('NETWORK_NOT_ALLOWED');
    expect(sent(stack, '/status/start')).toBe(starts);
    expect(stack.simVm(id)!.status).toBe('stopped');
  });

  it('SN4 the marker, start at boot and settings are as now, not as then', async () => {
    const { stack, bob, id, stop } = await withVm();
    await take(stack, bob, id);
    const description = stack.simVm(id)!.config['description'];
    await run(stack, bob, id, 'start-at-boot', { enabled: true });
    await stop();
    expect(await rollback(stack, bob, id, await item(bob, id))).toMatchObject({ startAtBoot: true, job: null });
    expect(stack.simVm(id)!.config).toMatchObject({ onboot: 1, description });
    expect(await run(stack, bob, id, 'start')).toMatchObject({ state: 'running' });
  });

  it('a rollback needs a stopped VM and the typed name', async () => {
    const { stack, bob, id, stop } = await withVm();
    await take(stack, bob, id);
    const path = `/api/vms/${id}/snapshots/${await item(bob, id)}/rollback`;
    expect((await bob.post(path, { confirmName: 'web' })).body.error.code).toBe('WRONG_STATE');
    await stop();
    expect((await bob.post(path, { confirmName: 'wen' })).body.error.code).toBe('NAME_MISMATCH');
    expect(sent(stack, '/rollback')).toBe(0);
  });

  it.each(['rollback', 'normalise'])('SN5 a console killed during "%s" finishes the rollback', async (step) => {
    const { stack, bob, id, stop } = await withVm({ sim: { otherMs: 200 } });
    await take(stack, bob, id);
    await stop();
    if (step === 'normalise') {
      stack.simVm(id)!.snapshots![0]!.config['cores'] = 8;
      stack.sim.control.inject({ kind: 'hold', method: 'PUT', match: '/config', ms: 300 });
    }
    await bob.post(`/api/vms/${id}/snapshots/${await item(bob, id)}/rollback`, { confirmName: 'web' });
    await waitFor(() => stack.step(id)?.step === step && (step === 'normalise' || stack.step(id)?.upid));
    await stack.restart();
    expect(await ended(stack, bob, id)).toMatchObject({ state: 'stopped', cores: 1, job: null });
    expect(stack.simVm(id)!.config['cores']).toBe(1);
    expect(stack.simVm(id)!.snapshots).toHaveLength(1);
  });

  it('SN5 a console killed while the snapshot is taken ends with one snapshot', async () => {
    const { stack, bob, id } = await withVm({ sim: { otherMs: 200 } });
    await bob.post(`/api/vms/${id}/snapshots`, { label: 'before' });
    await waitFor(() => stack.step(id)?.upid);
    await stack.restart();
    expect(await ended(stack, bob, id)).toMatchObject({ job: null });
    expect(stack.simVm(id)!.snapshots).toHaveLength(1);
    expect((await list(bob, id))[0]!.state).toBe('ready');
  });

  it('a lost reply to taking a snapshot gives one snapshot', async () => {
    const { stack, bob, id } = await withVm();
    stack.sim.control.inject({ kind: 'reply_lost', match: '/snapshot' });
    expect(await take(stack, bob, id)).toMatchObject({ job: null });
    expect(stack.simVm(id)!.snapshots).toHaveLength(1);
    expect(sent(stack, '/snapshot')).toBe(1);
  });

  it('SN6 a snapshot that failed frees its place', async () => {
    const { stack, bob, id, usage } = await withVm();
    stack.sim.control.inject({ kind: 'task_fail', match: 'qmsnapshot' });
    expect((await take(stack, bob, id)).job?.error?.code).toBe('SNAPSHOT_FAILED');
    expect(await list(bob, id)).toEqual([]);
    expect(await usage()).toMatchObject({ snapshots: 0 });
  });

  it('a removal that failed can be tried again', async () => {
    const { stack, bob, id } = await withVm();
    await take(stack, bob, id);
    const snap = await item(bob, id);
    stack.sim.control.inject({ kind: 'task_fail', match: 'qmdelsnapshot' });
    await run(stack, bob, id, `snapshots/${snap}`, {}, 'DELETE');
    expect((await list(bob, id))[0]!.state).toBe('unknown');
    await run(stack, bob, id, `snapshots/${snap}`, {}, 'DELETE');
    expect(await list(bob, id)).toEqual([]);
  });

  it('ER1 without VM.Snapshot the VM is unchanged and nothing is counted', async () => {
    const { stack, bob, id, usage } = await withVm();
    const rights = stack.sim.state.acl.get('/pool/console')!.privs.filter((p) => p !== 'VM.Snapshot');
    stack.sim.control.setAcl('/pool/console', rights);
    const vm = await take(stack, bob, id);
    expect(vm).toMatchObject({ state: 'running', job: { error: { code: 'MISSING_PERMISSION' } } });
    expect(await usage()).toMatchObject({ snapshots: 0 });
  });

  it('allows thirty snapshots or rollbacks an hour', async () => {
    const { stack, bob, id } = await withVm();
    for (let i = 0; i < 30; i++) await take(stack, bob, id, `s${i}`);
    expect((await bob.post(`/api/vms/${id}/snapshots`, { label: 'more' })).status).toBe(429);
  });
});
