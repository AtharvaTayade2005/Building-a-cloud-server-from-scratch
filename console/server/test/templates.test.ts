import { describe, expect, it } from 'vitest';
import { Stack } from './helpers.js';

describe('templates', () => {
  it('TP1 refuses unsuitable templates with a reason', async () => {
    const stack = await Stack.start();
    const admin = await stack.admin();
    const approve = (vmid: number) => admin.post(`/api/admin/templates/${vmid}/approve`, { name: 'x' });
    const twoNics = await approve(9001);
    expect([twoNics.status, twoNics.body.error.code]).toEqual([409, 'TEMPLATE_UNSUITABLE']);
    expect(twoNics.body.error.detail).toContain('vmbr0');
    expect((await approve(9002)).body.error.detail).toContain('cloud-init');
    const protectedVm = await approve(101);
    expect([protectedVm.status, protectedVm.body.error.code]).toEqual([409, 'TEMPLATE_UNSUITABLE']);
    expect((await approve(4444)).status).toBe(404);

    const list = (await admin.get('/api/admin/templates')).body.items;
    expect(list.map((t: { vmid: number }) => t.vmid)).toEqual([9000, 9001, 9002]);
    expect(list[0]).toMatchObject({ approved: true, problems: [], minDiskGb: 32, seenInProxmox: true });
    expect(list[1].problems.length).toBeGreaterThan(0);
    expect((await admin.get('/api/options')).body.templates).toHaveLength(1);
  });

  it('refuses to launch a template that is not approved', async () => {
    const stack = await Stack.start();
    const admin = await stack.admin();
    const res = await admin.launch('web', { templateId: 999 });
    expect([res.status, (res.body as any).error.code]).toEqual([409, 'TEMPLATE_NOT_AVAILABLE']);
    expect((await admin.post('/api/admin/templates/9000/withdraw')).status).toBe(200);
    expect((await admin.launch('web')).status).toBe(409);
    expect((await admin.post('/api/admin/templates/9001/withdraw')).status).toBe(404);
  });

  it('refuses a size smaller than the template needs', async () => {
    const stack = await Stack.start();
    stack.sim.control.patch(9000, { config: { scsi0: 'vmpool:base-9000-disk-0,size=40G' } });
    const admin = await stack.admin();
    expect((await admin.launch('web')).body).toMatchObject({ error: { code: 'DISK_TOO_SMALL' } });
    expect((await admin.launch('web', { size: 'medium' })).status).toBe(202);
  });

  it('TP2 a template withdrawn while a job is queued is not copied', async () => {
    const stack = await Stack.start({ sim: { cloneMs: 200 } });
    const admin = await stack.admin();
    const first = await admin.create('first');
    const queued = await admin.create('queued');
    await admin.post('/api/admin/templates/9000/withdraw');
    const vm = await admin.waitState(queued.id, 'create_failed');
    expect(vm.job).toMatchObject({ failedStep: 'prepare', error: { code: 'TEMPLATE_NOT_AVAILABLE' } });
    await admin.waitState(first.id, 'running');
    expect(stack.clones()).toHaveLength(1);
  });

  it('TP3 a template changed after approval is refused before copying', async () => {
    const stack = await Stack.start();
    const admin = await stack.admin();
    stack.sim.control.patch(9000, { config: { net1: 'virtio=BC:24:11:00:00:09,bridge=vmbr0' } });
    const vm = await admin.create('web');
    const failed = await admin.waitState(vm.id, 'create_failed');
    expect(failed.job?.error?.detail).toContain('vmbr0');
    expect(stack.clones()).toEqual([]);
  });
});
