import { describe, expect, it } from 'vitest';
import { run, Stack, type Client } from './helpers.js';

const attempts = (client: Client, id: string) => [
  client.get(`/api/vms/${id}`),
  client.get(`/api/vms/${id}/activity`),
  client.post(`/api/vms/${id}/start`),
  client.post(`/api/vms/${id}/stop`, { mode: 'force' }),
  client.delete(`/api/vms/${id}`, { confirmName: 'mine' }),
  client.post(`/api/vms/${id}/console-ticket`),
  ...['reboot', 'reset', 'pause', 'resume'].map((action) => client.post(`/api/vms/${id}/${action}`)),
  client.post(`/api/vms/${id}/size`, { size: 'medium' }),
  client.post(`/api/vms/${id}/start-at-boot`, { enabled: true }),
  client.patch(`/api/vms/${id}`, { notes: 'mine now' }),
  client.post(`/api/vms/${id}/firewall`, { enabled: true, rules: [] }),
  ...['live', 'metrics', 'tasks', 'snapshots', 'firewall'].map((path) => client.get(`/api/vms/${id}/${path}`)),
  client.post(`/api/vms/${id}/disks`, { sizeGb: 1 }),
  client.post(`/api/vms/${id}/disks/scsi1/grow`, { sizeGb: 100 }),
  client.delete(`/api/vms/${id}/disks/scsi1`),
  client.post(`/api/vms/${id}/snapshots`, { label: 'x' }),
  client.delete(`/api/vms/${id}/snapshots/AAAAAAAAAAAA`),
  client.post(`/api/vms/${id}/snapshots/AAAAAAAAAAAA/rollback`, { confirmName: 'mine' }),
];

describe('ownership', () => {
  it("OW1 IS1 another user's VM looks exactly like one that does not exist", async () => {
    const stack = await Stack.start();
    const admin = await stack.admin();
    const alice = await stack.user(admin, 'alice');
    const bob = await stack.user(admin, 'bob');
    const mine = await alice.running('mine');
    const gone = await alice.running('gone');
    expect((await alice.delete(`/api/vms/${gone.id}`, { confirmName: 'gone' })).status).toBe(202);
    await expect.poll(async () => (await alice.get(`/api/vms/${gone.id}`)).status).toBe(404);

    const before = stack.mutations().length;
    const reference = await bob.get('/api/vms/AAAAAAAAAAAA');
    expect(reference.status).toBe(404);
    const changed = mine.id.slice(0, -1) + (mine.id.endsWith('A') ? 'B' : 'A');
    for (const id of [mine.id, changed, String(stack.vmid(mine.id)), '5000', gone.id]) {
      for (const res of await Promise.all(attempts(bob, id))) expect([id, res.status, res.text]).toEqual([id, 404, reference.text]);
    }
    expect((await bob.get('/api/vms')).body.items).toEqual([]);
    expect(JSON.stringify((await bob.get('/api/activity')).body)).not.toContain(mine.id);
    expect(stack.mutations()).toHaveLength(before);
    expect(await alice.vm(mine.id)).toMatchObject({ state: 'running', notes: '', size: 'small' });
  });

  it("IS2 another VM's snapshot cannot be named through your own VM", async () => {
    const stack = await Stack.start();
    const admin = await stack.admin();
    const alice = await stack.user(admin, 'alice');
    const bob = await stack.user(admin, 'bob');
    const hers = await alice.running('mine');
    await run(stack, alice, hers.id, 'snapshots', { label: 'secret' });
    const snap = (await alice.get(`/api/vms/${hers.id}/snapshots`)).body.items[0].id;
    const his = await bob.running('mine');
    await run(stack, bob, his.id, 'stop', { mode: 'force' });
    const before = stack.mutations().length;
    for (const res of [
      await bob.delete(`/api/vms/${his.id}/snapshots/${snap}`),
      await bob.post(`/api/vms/${his.id}/snapshots/${snap}/rollback`, { confirmName: 'mine' }),
    ]) {
      expect([res.status, res.body.error.code]).toEqual([404, 'SNAPSHOT_NOT_FOUND']);
    }
    expect(stack.mutations()).toHaveLength(before);
    expect((await alice.get(`/api/vms/${hers.id}/snapshots`)).body.items).toHaveLength(1);
  });

  it('an admin may view, stop, start and delete, but not open the screen', async () => {
    const stack = await Stack.start();
    const admin = await stack.admin();
    const alice = await stack.user(admin, 'alice');
    const vm = await alice.running('mine');
    expect(vm.proxmoxId).toBeUndefined();
    expect(await admin.vm(vm.id)).toMatchObject({ owner: 'alice', isMine: false, proxmoxId: stack.vmid(vm.id) });
    expect((await admin.get('/api/vms')).body.items).toEqual([]);
    expect((await admin.get('/api/vms?scope=all')).body.items).toHaveLength(1);

    const ticket = await admin.post(`/api/vms/${vm.id}/console-ticket`);
    expect([ticket.status, ticket.body.error.code]).toEqual([404, 'VM_NOT_FOUND']);

    expect((await admin.post(`/api/vms/${vm.id}/stop`, { mode: 'shutdown' })).status).toBe(202);
    await admin.waitState(vm.id, 'stopped');
    expect((await admin.post(`/api/vms/${vm.id}/start`)).status).toBe(202);
    await admin.waitState(vm.id, 'running');
    expect((await admin.delete(`/api/vms/${vm.id}`, { confirmName: 'mine' })).status).toBe(202);
    await expect.poll(async () => (await alice.get(`/api/vms/${vm.id}`)).status).toBe(404);
    const activity = (await alice.get('/api/activity')).body.items;
    expect(activity.some((e: { actor: string; action: string }) => e.actor === 'admin' && e.action === 'vm.delete')).toBe(true);
  });
});
