// Adding, growing and removing disks.
import { describe, expect, it } from 'vitest';
import type { VmLive } from '../src/api-types.js';
import { ended, run, sent, waitFor, withVm, type Client, type Stack } from './helpers.js';

const disks = async (c: Client, id: string) => (await c.get<VmLive>(`/api/vms/${id}/live`)).body.disks;
/** Disk lines of the VM in Proxmox, "unused" ones included. */
const lines = (stack: Stack, id: string) => Object.keys(stack.simVm(id)!.config).filter((k) => /^(scsi|unused)\d+$/.test(k)).sort();
const add = (stack: Stack, c: Client, id: string, sizeGb: number) => run(stack, c, id, 'disks', { sizeGb });
const remove = (stack: Stack, c: Client, id: string, disk: string) => run(stack, c, id, `disks/${disk}`, {}, 'DELETE');

describe('disks', () => {
  it('adds a disk to a running VM and grows it', async () => {
    const { stack, bob, id, usage } = await withVm();
    expect(await add(stack, bob, id, 10)).toMatchObject({ state: 'running', diskGb: 42, job: null });
    expect(await disks(bob, id)).toEqual([{ id: 'scsi0', sizeGb: 32, boot: true }, { id: 'scsi1', sizeGb: 10, boot: false }]);
    expect(await run(stack, bob, id, 'disks/scsi1/grow', { sizeGb: 20 })).toMatchObject({ diskGb: 52, job: null });
    expect(await usage()).toMatchObject({ diskGb: 52 });
  });

  it('refuses shrinking, a disk that is not there and odd names', async () => {
    const { stack, bob, id, stop } = await withVm();
    await add(stack, bob, id, 10);
    const before = stack.mutations().length;
    for (const sizeGb of [10, 5]) {
      expect((await bob.post(`/api/vms/${id}/disks/scsi1/grow`, { sizeGb })).body.error.code).toBe('INVALID_INPUT');
    }
    for (const disk of ['scsi9', 'sata0', 'scsi31', 'ide2', 'net0']) {
      const res = await bob.post(`/api/vms/${id}/disks/${disk}/grow`, { sizeGb: 100 });
      expect([disk, res.status, res.body.error.code]).toEqual([disk, 404, 'DISK_NOT_FOUND']);
    }
    expect((await bob.delete(`/api/vms/${id}/disks/scsi1`)).body.error.code).toBe('WRONG_STATE');
    expect(stack.mutations()).toHaveLength(before);
    await stop();
    expect((await bob.delete(`/api/vms/${id}/disks/ide2`)).status).toBe(404);
  });

  it('allows four extra disks', async () => {
    const { stack, bob, id } = await withVm();
    for (let i = 0; i < 4; i++) await add(stack, bob, id, 1);
    expect((await bob.post(`/api/vms/${id}/disks`, { sizeGb: 1 })).body.error.code).toBe('TOO_MANY_DISKS');
    expect(lines(stack, id)).toEqual(['scsi0', 'scsi1', 'scsi2', 'scsi3', 'scsi4']);
  });

  it('DK1 a lost reply to adding a disk still gives exactly one new disk', async () => {
    const { stack, bob, id } = await withVm();
    const before = sent(stack, '/config');
    stack.sim.control.inject({ kind: 'reply_lost', match: '/config' });
    expect(await add(stack, bob, id, 10)).toMatchObject({ diskGb: 42, job: null });
    expect(lines(stack, id)).toEqual(['scsi0', 'scsi1']);
    expect(sent(stack, '/config')).toBe(before + 1);
  });

  it('a console killed after asking for a disk does not add a second one', async () => {
    const { stack, bob, id } = await withVm();
    stack.sim.control.inject({ kind: 'slow', method: 'PUT', match: '/config', ms: 300 });
    const before = sent(stack, '/config');
    await bob.post(`/api/vms/${id}/disks`, { sizeGb: 10 });
    await waitFor(() => sent(stack, '/config') === before + 1);
    await stack.restart();
    expect(await ended(stack, bob, id)).toMatchObject({ diskGb: 42, job: null });
    expect(lines(stack, id)).toEqual(['scsi0', 'scsi1']);
  });

  it('DK2 removing a disk frees the volume, and the limit only afterwards', async () => {
    const { stack, bob, id, stop, usage } = await withVm();
    await add(stack, bob, id, 10);
    await stop();
    stack.sim.control.inject({ kind: 'hold', method: 'PUT', match: '/config', ms: 200 });
    await bob.delete(`/api/vms/${id}/disks/scsi1`);
    expect(await usage()).toMatchObject({ diskGb: 42 });
    expect(await ended(stack, bob, id)).toMatchObject({ state: 'stopped', diskGb: 32, job: null });
    expect(lines(stack, id)).toEqual(['scsi0']);
    expect(await usage()).toMatchObject({ diskGb: 32 });
  });

  it('R3 a VM that in fact runs keeps its disk', async () => {
    const { stack, bob, id, stop } = await withVm({ timing: { monitorMs: 60_000 } });
    await add(stack, bob, id, 10);
    await stop();
    stack.sim.control.patch(stack.vmid(id), { status: 'running' });
    const before = stack.mutations().length;
    expect(await remove(stack, bob, id, 'scsi1')).toMatchObject({ diskGb: 42, job: { error: { code: 'DISK_FAILED' } } });
    expect(stack.mutations()).toHaveLength(before);
  });

  it('R4 a volume that is slow to free counts until it is really gone', async () => {
    const { stack, bob, id, stop, usage } = await withVm();
    await add(stack, bob, id, 10);
    await stop();
    // Freeing takes longer than the console waits for a reply.
    stack.sim.control.inject({ kind: 'delete_pending', ms: 900 });
    stack.sim.control.inject({ kind: 'slow', method: 'PUT', match: '/config', ms: 900 });
    const res = await bob.delete(`/api/vms/${id}/disks/scsi1`);
    expect(res.status).toBe(202);
    expect(await ended(stack, bob, id)).toMatchObject({ diskGb: 32, job: null });
    expect(lines(stack, id)).toEqual(['scsi0']);
    expect(await usage()).toMatchObject({ diskGb: 32 });
  });

  it('R4 a volume Proxmox refuses to free stays counted and can be removed later', async () => {
    const { stack, bob, id, stop, usage } = await withVm();
    await add(stack, bob, id, 10);
    await stop();
    stack.sim.control.inject({ kind: 'delete_pending' });
    expect(await remove(stack, bob, id, 'scsi1')).toMatchObject({ diskGb: 42, job: { error: { code: 'DISK_FAILED' } } });
    expect(await usage()).toMatchObject({ diskGb: 42 });
    expect(await remove(stack, bob, id, 'scsi1')).toMatchObject({ diskGb: 32, job: null });
    expect(lines(stack, id)).toEqual(['scsi0']);
  });

  it('never touches another "unused" disk, and keeps counting it', async () => {
    const { stack, bob, id, stop } = await withVm();
    await add(stack, bob, id, 10);
    await stop();
    stack.sim.control.patch(stack.vmid(id), { config: { unused0: `vmpool:vm-${stack.vmid(id)}-disk-9` } });
    expect(await remove(stack, bob, id, 'scsi1')).toMatchObject({ diskGb: 42, job: null });
    expect(lines(stack, id)).toEqual(['scsi0', 'unused0']);
  });

  it('DK3 the system disk stays, and snapshots stop adding and removing', async () => {
    const { stack, bob, id, stop } = await withVm();
    await add(stack, bob, id, 10);
    await run(stack, bob, id, 'snapshots', { label: 'before' });
    await stop();
    const before = stack.mutations().length;
    expect((await bob.delete(`/api/vms/${id}/disks/scsi0`)).body.error.code).toBe('BOOT_DISK');
    expect((await bob.delete(`/api/vms/${id}/disks/scsi1`)).body.error.code).toBe('HAS_SNAPSHOTS');
    expect((await bob.post(`/api/vms/${id}/disks`, { sizeGb: 1 })).body.error.code).toBe('HAS_SNAPSHOTS');
    expect(stack.mutations()).toHaveLength(before);
    // Growing is still allowed.
    expect(await run(stack, bob, id, 'disks/scsi1/grow', { sizeGb: 11 })).toMatchObject({ diskGb: 43, job: null });
  });

  it('notices a snapshot made in Proxmox itself', async () => {
    const { stack, bob, id } = await withVm();
    stack.simVm(id)!.snapshots = [{ name: 'by-hand', config: {}, time: 1 }];
    const vm = await add(stack, bob, id, 10);
    expect(vm).toMatchObject({ diskGb: 32, job: { status: 'failed', error: { code: 'HAS_SNAPSHOTS' } } });
    expect(lines(stack, id)).toEqual(['scsi0']);
  });

  it('DK4 a console killed while growing ends with the right size and figure', async () => {
    const { stack, bob, id, usage } = await withVm();
    await add(stack, bob, id, 10);
    stack.sim.control.inject({ kind: 'slow', match: '/resize', ms: 300 });
    await bob.post(`/api/vms/${id}/disks/scsi1/grow`, { sizeGb: 20 });
    await waitFor(() => sent(stack, '/resize') === 1);
    await stack.restart();
    expect(await ended(stack, bob, id)).toMatchObject({ diskGb: 52, job: null });
    expect(stack.simVm(id)!.config['scsi1']).toContain('size=20G');
    expect(await usage()).toMatchObject({ diskGb: 52 });
  });

  it('a failed change says so and gives the space back', async () => {
    const { stack, bob, id, usage } = await withVm();
    await add(stack, bob, id, 10);
    stack.sim.control.inject({ kind: 'resize_fail' });
    const vm = await run(stack, bob, id, 'disks/scsi1/grow', { sizeGb: 20 });
    expect(vm).toMatchObject({ state: 'running', diskGb: 42, job: { error: { code: 'DISK_FAILED' } } });
    expect(await usage()).toMatchObject({ diskGb: 42 });
  });
});
