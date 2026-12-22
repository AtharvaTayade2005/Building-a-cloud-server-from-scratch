import { describe, expect, it } from 'vitest';
import { Stack, waitFor } from './helpers.js';

describe('limits', () => {
  it.each([
    ['vms', { vms: 1 }, 'VMs'],
    ['cores', { cores: 1 }, 'vCPUs'],
    ['memory', { memoryMb: 2048 }, 'memory'],
    ['disk', { diskGb: 32 }, 'disk'],
  ])('QU1 five parallel launches with room for one (%s): one is accepted', async (_name, limit, word) => {
    const stack = await Stack.start();
    const admin = await stack.admin();
    const bob = await stack.user(admin, 'bob', limit);
    const replies = await Promise.all([1, 2, 3, 4, 5].map((i) => bob.launch(`vm${i}`)));
    expect(replies.map((r) => r.status).sort()).toEqual([202, 409, 409, 409, 409]);
    const refused = replies.find((r) => r.status === 409)!.body as unknown as { error: { code: string; detail: string } };
    expect(refused.error.code).toBe('QUOTA_EXCEEDED');
    expect(refused.error.detail).toContain(word);
  });

  it('QU2 a VM that could not be cleaned up still counts', async () => {
    const stack = await Stack.start();
    const admin = await stack.admin();
    const bob = await stack.user(admin, 'bob', { vms: 1 });
    stack.sim.control.inject({ kind: 'clone_partial' });
    const vm = await bob.create('web');
    await bob.waitState(vm.id, 'cleanup_failed');
    expect((await bob.get('/api/me')).body.usage).toMatchObject({ vms: 1, diskGb: 32 });
    expect((await bob.launch('web2')).body).toMatchObject({ error: { code: 'QUOTA_EXCEEDED' } });
  });

  it('a failed creation that was cleaned up frees the limit and the name', async () => {
    const stack = await Stack.start();
    const admin = await stack.admin();
    const bob = await stack.user(admin, 'bob', { vms: 1 });
    stack.sim.control.inject({ kind: 'clone_fail_clean' });
    const failed = await bob.create('web');
    await bob.waitState(failed.id, 'create_failed');
    expect((await bob.get('/api/me')).body.usage.vms).toBe(0);
    const again = await bob.running('web');
    // Removing the failed entry only hides it: Proxmox is not called.
    const before = stack.mutations().length;
    expect((await bob.delete(`/api/vms/${failed.id}`, { confirmName: 'web' })).status).toBe(200);
    expect(stack.mutations()).toHaveLength(before);
    expect((await bob.get('/api/vms')).body.items.map((v: { id: string }) => v.id)).toEqual([again.id]);
  });

  it('is released only after Proxmox confirms the deletion', async () => {
    const stack = await Stack.start({ sim: { otherMs: 100 } });
    const admin = await stack.admin();
    const bob = await stack.user(admin, 'bob', { vms: 1 });
    const vm = await bob.running('web');
    await bob.delete(`/api/vms/${vm.id}`, { confirmName: 'web' });
    expect((await bob.get('/api/me')).body.usage.vms).toBe(1);
    expect((await bob.launch('web2')).status).toBe(409);
    await waitFor(async () => (await bob.get('/api/me')).body.usage.vms === 0);
    expect((await bob.launch('web2')).status).toBe(202);
  });

  it('refuses a second VM with the same name, and limits launches per hour', async () => {
    const stack = await Stack.start();
    const admin = await stack.admin();
    const bob = await stack.user(admin, 'bob', { vms: 1 });
    await bob.create('web');
    expect((await bob.launch('web')).body).toMatchObject({ error: { code: 'NAME_TAKEN' } });
    for (let i = 0; i < 8; i++) expect((await bob.launch(`x${i}`)).status).toBe(409);
    expect((await bob.launch('one-too-many')).status).toBe(429);
  });

  it('says when no VM number is left', async () => {
    const stack = await Stack.start({ env: { VMID_MIN: '5000', VMID_MAX: '5001' } });
    const admin = await stack.admin();
    const bob = await stack.user(admin, 'bob');
    await bob.create('a');
    await bob.create('b');
    expect((await bob.launch('c')).body).toMatchObject({ error: { code: 'NO_VMID_LEFT' } });
  });
});
