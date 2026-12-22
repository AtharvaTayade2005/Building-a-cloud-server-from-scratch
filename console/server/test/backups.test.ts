// Backups and restoring. Only archives the console made are ever listed or removed, and a half restored VM is
// never left looking usable.
import { describe, expect, it } from 'vitest';
import type { Backup } from '../src/api-types.js';
import { PveUnreachable } from '../src/proxmox/client.js';
import { assertVm101Untouched, ended, run, sent, Stack, waitFor, withVm, type Client, type StackOptions } from './helpers.js';

const OPTIONS: StackOptions = { env: { PVE_BACKUP_STORAGE: 'cephfs' }, sim: { backups: true } };

const list = async (c: Client, id: string) => (await c.get<{ items: Backup[] }>(`/api/vms/${id}/backups`)).body.items;
const take = (stack: Stack, c: Client, id: string, label = 'nightly') => run(stack, c, id, 'backups', { label });
const item = async (c: Client, id: string) => (await list(c, id))[0]!.id;
const restore = (stack: Stack, c: Client, id: string, backup: string) =>
  run(stack, c, id, `backups/${backup}/restore`, { confirmName: 'web' });
/** The archives in the simulated storage, as VM numbers. */
const stateOf = (stack: Stack, id: string) => (stack.db.prepare('SELECT state FROM vms WHERE public_id = ?').get(id) as { state: string }).state;
const archives = (stack: Stack) => stack.sim.state.backups.map((b) => b.vmid).sort((a, b) => a - b);

describe('backups', () => {
  it('makes a protected backup, lists it and removes it', async () => {
    const { stack, bob, id, usage } = await withVm(OPTIONS);
    expect((await bob.get('/api/options')).body.backupsEnabled).toBe(true);
    expect(await take(stack, bob, id)).toMatchObject({ state: 'running', job: null });
    expect(await list(bob, id)).toEqual([
      expect.objectContaining({ label: 'nightly', state: 'ready', diskGb: 32, sizeBytes: 3 * 1024 ** 3, missing: false }),
    ]);
    expect(await usage()).toMatchObject({ backups: 1 });
    expect(stack.sim.state.backups.at(-1)).toMatchObject({ protected: true, vmid: stack.vmid(id) });
    // The label stays here: Proxmox only gets the console's own ID.
    expect(stack.mutations().some((r) => JSON.stringify(r.values).includes('nightly'))).toBe(false);

    await run(stack, bob, id, `backups/${await item(bob, id)}`, {}, 'DELETE');
    expect(await list(bob, id)).toEqual([]);
    expect(archives(stack)).toEqual([101, 5000]);
    expect(await usage()).toMatchObject({ backups: 0 });
    assertVm101Untouched(stack);
  });

  it('BK1 without a backup storage there are no backups', async () => {
    const { stack, bob, id } = await withVm();
    expect((await bob.get('/api/options')).body.backupsEnabled).toBe(false);
    const res = await bob.post(`/api/vms/${id}/backups`, { label: 'x' });
    expect([res.status, res.body.error.code]).toEqual([409, 'BACKUPS_OFF']);
    expect(await list(bob, id)).toEqual([]);
    expect(sent(stack, '/vzdump')).toBe(0);
  });

  it('BK2 restoring brings back the old disk and keeps the current size', async () => {
    const { stack, bob, id, stop, usage } = await withVm(OPTIONS);
    await stop();
    await run(stack, bob, id, 'size', { size: 'large' });
    await take(stack, bob, id);
    await run(stack, bob, id, 'size', { size: 'small' });
    const marker = stack.simVm(id)!.config['description'];
    const starts = sent(stack, '/start');
    stack.sim.control.patch(stack.vmid(id), { config: { scsi0: 'vmpool:vm-changed,size=32G' } });

    const vm = await restore(stack, bob, id, await item(bob, id));
    expect(vm).toMatchObject({ state: 'stopped', size: 'small', cores: 1, memoryMb: 2048, diskGb: 32, job: null });
    expect(stack.simVm(id)!.config).toMatchObject({ cores: 1, memory: 2048, description: marker });
    expect(stack.simVm(id)!.config['scsi0']).not.toContain('vm-changed');
    expect(await usage()).toMatchObject({ diskGb: 32 });
    expect(sent(stack, '/start')).toBe(starts);
  });

  it('puts the security group back as it is now', async () => {
    const { stack, bob, id, stop } = await withVm(OPTIONS);
    await stop();
    await take(stack, bob, id);
    await run(stack, bob, id, 'firewall', { enabled: true, rules: [{ protocol: 'tcp', ports: '22', source: null }] });
    expect(await restore(stack, bob, id, await item(bob, id))).toMatchObject({ job: null });
    expect(stack.simVm(id)!.firewall!.rules.map((r) => r['dport'])).toEqual(['22']);
    expect(String(stack.simVm(id)!.config['net0'])).toContain('firewall=1');
  });

  it('refuses to restore a running VM, with a snapshot, or over a disk the backup lacks', async () => {
    const { stack, bob, id, stop } = await withVm(OPTIONS);
    await take(stack, bob, id);
    const backup = await item(bob, id);
    const post = async () => {
      const res = await bob.post(`/api/vms/${id}/backups/${backup}/restore`, { confirmName: 'web' });
      return [res.status, res.body.error.code];
    };
    expect(await post()).toEqual([409, 'WRONG_STATE']);
    await stop();
    await run(stack, bob, id, 'snapshots', { label: 's' });
    expect(await post()).toEqual([409, 'HAS_SNAPSHOTS']);
    await run(stack, bob, id, `snapshots/${(await bob.get(`/api/vms/${id}/snapshots`)).body.items[0].id}`, {}, 'DELETE');
    await run(stack, bob, id, 'disks', { sizeGb: 1 });
    expect(await post()).toEqual([409, 'DISKS_CHANGED']);
    expect((await bob.post(`/api/vms/${id}/backups/${backup}/restore`, { confirmName: 'nope' })).body.error.code).toBe('NAME_MISMATCH');
    expect(stack.mutations().some((r) => r.values['archive'])).toBe(false);
  });

  it('BK3 a restore that breaks the VM leaves it for an admin', async () => {
    const { stack, bob, id, stop } = await withVm(OPTIONS);
    await stop();
    await take(stack, bob, id);
    stack.sim.control.inject({ kind: 'restore_breaks_vm' });
    const vm = await restore(stack, bob, id, await item(bob, id));
    expect(vm).toMatchObject({ state: 'cleanup_failed', error: { code: 'RESTORE_FAILED' } });
    const before = stack.mutations().length;
    expect((await bob.post(`/api/vms/${id}/start`)).status).toBe(409);
    expect((await bob.post(`/api/vms/${id}/backups/${await item(bob, id)}/restore`, { confirmName: 'web' })).status).toBe(409);
    expect(stack.mutations()).toHaveLength(before);
  });

  it('N3 a restore that brings back a card on another network leaves start at boot off', async () => {
    const { stack, bob, id, stop } = await withVm(OPTIONS);
    await run(stack, bob, id, 'start-at-boot', { enabled: true });
    await stop();
    await take(stack, bob, id);
    stack.sim.state.backups.at(-1)!.config['net0'] = 'virtio=BC:24:11:00:00:09,bridge=vmbr0';
    const vm = await restore(stack, bob, id, await item(bob, id));
    expect(vm).toMatchObject({ startAtBoot: false, job: { error: { code: 'NETWORK_NOT_ALLOWED' } } });
    expect(stack.simVm(id)!.config['onboot']).toBe(0);
  });

  it('a restore that Proxmox refuses leaves the VM usable', async () => {
    const { stack, bob, id, stop } = await withVm(OPTIONS);
    await stop();
    await take(stack, bob, id);
    stack.sim.control.setAcl('/storage/vmpool', ['Datastore.Audit']);
    const vm = await restore(stack, bob, id, await item(bob, id));
    expect(vm).toMatchObject({ state: 'stopped', job: { error: { code: 'MISSING_PERMISSION' } } });
  });

  it('R19 a restore whose task failed is not trusted, even if the disk names look right', async () => {
    const { stack, bob, id, stop } = await withVm(OPTIONS);
    await stop();
    await take(stack, bob, id);
    // Proxmox frees the old volumes early. What it leaves can name disks that are no longer there.
    stack.sim.control.inject({ kind: 'task_fail', match: 'qmrestore' });
    const vm = await restore(stack, bob, id, await item(bob, id));
    expect(vm).toMatchObject({ state: 'cleanup_failed', error: { code: 'RESTORE_FAILED' } });
    expect((await bob.post(`/api/vms/${id}/start`)).status).toBe(409);
  });

  it('a restore that found the VM locked leaves it usable', async () => {
    const { stack, bob, id, stop } = await withVm(OPTIONS);
    await stop();
    await take(stack, bob, id);
    const backup = await item(bob, id);
    stack.sim.control.inject({ kind: 'hold', method: 'POST', match: '/qemu', ms: 200 });
    await bob.post(`/api/vms/${id}/backups/${backup}/restore`, { confirmName: 'web' });
    await waitFor(() => stack.mutations().some((r) => r.values['archive']));
    stack.sim.control.patch(stack.vmid(id), { lock: 'backup' });
    expect(await ended(stack, bob, id)).toMatchObject({ state: 'stopped', job: { error: { code: 'VM_LOCKED' } } });
  });

  it('R6 a restore is never stopped for taking long', async () => {
    const { stack, bob, id, stop } = await withVm({ ...OPTIONS, sim: { backups: true, otherMs: 400 } });
    await stop();
    await take(stack, bob, id);
    stack.app.ctx.config.cloneTimeoutMs = 100;
    expect(await restore(stack, bob, id, await item(bob, id))).toMatchObject({ state: 'stopped', job: null });
    expect(stack.mutations().some((r) => r.method === 'DELETE' && r.path.includes('/tasks/'))).toBe(false);
  });

  it('R6 backups have their own time limit', async () => {
    const { stack, bob, id } = await withVm({ ...OPTIONS, sim: { backups: true, otherMs: 300 } });
    stack.app.ctx.config.cloneTimeoutMs = 50;
    expect(await take(stack, bob, id)).toMatchObject({ job: null });
  });

  it('R17 a backup task that could not be stopped keeps its place', async () => {
    const { stack, bob, id, usage } = await withVm(OPTIONS);
    stack.app.ctx.config.cloneTimeoutMs = stack.app.ctx.config.backupTimeoutMs = 100;
    stack.sim.control.inject({ kind: 'backup_queued', ms: 3000 });
    stack.sim.control.inject({ kind: 'hold', method: 'DELETE', match: '/tasks/', ms: 700 });
    expect((await take(stack, bob, id)).job?.error?.code).toBe('BACKUP_FAILED');
    expect(await list(bob, id)).toEqual([expect.objectContaining({ state: 'unknown' })]);
    expect(await usage()).toMatchObject({ backups: 1 });
  });

  it('R20 an archive that is not protected is not called ready', async () => {
    const { stack, bob, id } = await withVm(OPTIONS);
    stack.sim.control.inject({ kind: 'protect_fail' });
    expect((await take(stack, bob, id)).job?.error?.code).toBe('BACKUP_FAILED');
    expect(await list(bob, id)).toEqual([expect.objectContaining({ state: 'unknown' })]);
    await run(stack, bob, id, `backups/${await item(bob, id)}`, {}, 'DELETE');
    expect(await list(bob, id)).toEqual([]);
  });

  it('R12 a running VM is not shown as stopped when Proxmox stops answering at the end', async () => {
    const { stack, bob, id } = await withVm(OPTIONS);
    const client = stack.app.ctx.client;
    const [taskStatus, listBackups, getStatus] = [
      client.taskStatus.bind(client), client.listBackups.bind(client), client.getStatus.bind(client),
    ];
    let over = false;
    let gone = false;
    client.taskStatus = async (upid) => {
      const status = await taskStatus(upid);
      over ||= !status.running;
      return status;
    };
    // The last thing the job reads is the list after the task; from then on Proxmox is silent.
    client.listBackups = async (vm, storage) => {
      const answer = await listBackups(vm, storage);
      gone ||= over;
      return answer;
    };
    client.getStatus = async (node, vmid) => (gone ? Promise.reject(new PveUnreachable('gone', false)) : getStatus(node, vmid));
    await bob.post(`/api/vms/${id}/backups`, { label: 'x' });
    await waitFor(() => stack.step(id)!.status === 'succeeded' || stack.step(id)!.status === 'failed');
    expect(stateOf(stack, id)).toBe('running');
  });

  it('a restore whose reply is lost still finishes', async () => {
    const { stack, bob, id, stop } = await withVm(OPTIONS);
    await stop();
    await take(stack, bob, id);
    stack.sim.control.inject({ kind: 'reply_lost', method: 'POST', match: '/qemu' });
    expect(await restore(stack, bob, id, await item(bob, id))).toMatchObject({ state: 'stopped', job: null });
  });

  it('BK4 deleting a VM removes its backups first and no other ones', async () => {
    const { stack, bob, id, usage } = await withVm(OPTIONS);
    await take(stack, bob, id);
    await take(stack, bob, id, 'second');
    const vmid = stack.vmid(id);
    expect((await bob.delete(`/api/vms/${id}`, { confirmName: 'web' })).status).toBe(202);
    await waitFor(() => stateOf(stack, id) === 'deleted');
    expect(archives(stack)).toEqual([101, 5000]);
    const order = stack.mutations().map((r) => `${r.method} ${r.path}`);
    expect(order.findLastIndex((r) => r.includes('/content/'))).toBeLessThan(order.findIndex((r) => r.startsWith('DELETE') && r.endsWith(`/qemu/${vmid}`)));
    expect(await usage()).toMatchObject({ backups: 0 });
    assertVm101Untouched(stack);
  });

  it('keeps the VM when its backups cannot be removed', async () => {
    const { stack, bob, id } = await withVm(OPTIONS);
    await take(stack, bob, id);
    stack.sim.control.setAcl('/storage/cephfs', ['Datastore.Audit']);
    await bob.delete(`/api/vms/${id}`, { confirmName: 'web' });
    const vm = await ended(stack, bob, id);
    expect(vm).toMatchObject({ state: 'running', job: { error: { code: 'MISSING_PERMISSION' } } });
    expect(await list(bob, id)).toHaveLength(1);
    expect(stack.simVm(id)).toBeDefined();
  });

  it.each(['right', 'storage'])('R11 an admin can delete a VM although the backup %s is gone', async (gone) => {
    const { stack, admin, bob, id } = await withVm(OPTIONS);
    await take(stack, bob, id);
    if (gone === 'right') stack.sim.control.setAcl('/storage/cephfs', []);
    else stack.sim.state.storages.delete('cephfs');
    await bob.delete(`/api/vms/${id}`, { confirmName: 'web' });
    expect((await ended(stack, bob, id)).job?.status).toBe('failed');
    const refused = await bob.delete(`/api/vms/${id}`, { confirmName: 'web', leaveBackups: true });
    expect([refused.status, refused.body.error.code]).toEqual([403, 'ADMIN_ONLY']);

    expect((await admin.delete(`/api/vms/${id}`, { confirmName: 'web', leaveBackups: true })).status).toBe(202);
    await waitFor(() => stateOf(stack, id) === 'deleted');
    expect(archives(stack)).toHaveLength(3);
    const entries = (await admin.get('/api/admin/audit')).body.items as { action: string; detail: string }[];
    expect(entries.find((e) => e.action === 'backup.left_behind')?.detail).toContain('vzdump-qemu-');
  });

  it('writes down what is left when the VM is already gone', async () => {
    const { stack, admin, bob, id, stop } = await withVm(OPTIONS);
    await take(stack, bob, id);
    await stop();
    stack.sim.control.patch(stack.vmid(id), { remove: true });
    await bob.delete(`/api/vms/${id}`, { confirmName: 'web' });
    await waitFor(() => stateOf(stack, id) === 'deleted');
    const entries = (await admin.get('/api/admin/audit')).body.items as { action: string; detail: string }[];
    expect(entries.find((e) => e.action === 'backup.left_behind')?.detail).toContain('vzdump-qemu-');
    expect(((await bob.get('/api/audit')).text)).not.toContain('left_behind');
  });

  it('BK5 a running backup does not hold up another VM', async () => {
    const { stack, bob, id } = await withVm(OPTIONS, { vms: 2, diskGb: 100, cores: 4, memoryMb: 8192 });
    const other = await bob.running('other');
    await run(stack, bob, other.id, 'stop', { mode: 'force' });
    stack.sim.control.inject({ kind: 'slow', match: '/vzdump', ms: 1500 });
    await bob.post(`/api/vms/${id}/backups`, { label: 'slow' });
    await bob.post(`/api/vms/${other.id}/start`);
    await bob.waitState(other.id, 'running');
    expect((await bob.vm(id)).job).toMatchObject({ kind: 'backup_create' });
    expect(await ended(stack, bob, id)).toMatchObject({ job: null });
  });

  it('BK6 a lost reply to vzdump gives one backup, found by its note', async () => {
    const { stack, bob, id } = await withVm(OPTIONS);
    stack.sim.control.inject({ kind: 'reply_lost', match: '/vzdump' });
    expect(await take(stack, bob, id)).toMatchObject({ job: null });
    expect(await list(bob, id)).toEqual([expect.objectContaining({ state: 'ready', missing: false })]);
    expect(archives(stack)).toEqual([101, stack.vmid(id), 5000].sort((a, b) => a - b));
  });

  it('R7 a lost reply while vzdump still waits for its turn does not send it again', async () => {
    const { stack, bob, id } = await withVm(OPTIONS);
    stack.sim.control.inject({ kind: 'backup_queued', ms: 1200 });
    stack.sim.control.inject({ kind: 'reply_lost', match: '/vzdump' });
    expect(await take(stack, bob, id)).toMatchObject({ job: null });
    expect(sent(stack, '/vzdump')).toBe(1);
    expect(archives(stack)).toEqual([101, stack.vmid(id), 5000].sort((a, b) => a - b));
    expect(await list(bob, id)).toEqual([expect.objectContaining({ state: 'ready' })]);
  });

  it('R7 a console killed before it saved the task ID follows that task', async () => {
    const { stack, bob, id } = await withVm(OPTIONS);
    stack.sim.control.inject({ kind: 'backup_queued', ms: 1200 });
    stack.sim.control.inject({ kind: 'slow', match: '/vzdump', ms: 300 });
    await bob.post(`/api/vms/${id}/backups`, { label: 'x' });
    await waitFor(() => sent(stack, '/vzdump') === 1);
    await stack.restart();
    expect(await ended(stack, bob, id)).toMatchObject({ job: null });
    expect(sent(stack, '/vzdump')).toBe(1);
  });

  it('R7 a restore that finished although its reply was lost is not run again', async () => {
    const { stack, bob, id, stop } = await withVm(OPTIONS);
    await stop();
    await take(stack, bob, id);
    stack.sim.control.inject({ kind: 'reply_lost', match: '/qemu' });
    expect(await restore(stack, bob, id, await item(bob, id))).toMatchObject({ state: 'stopped', job: null });
    expect(stack.mutations().filter((r) => r.values['archive'])).toHaveLength(1);
  });

  it('a backup that fails frees its place', async () => {
    const { stack, bob, id, usage } = await withVm(OPTIONS);
    stack.sim.control.inject({ kind: 'task_fail', match: 'vzdump' });
    expect((await take(stack, bob, id)).job?.error?.code).toBe('BACKUP_FAILED');
    expect(await list(bob, id)).toEqual([]);
    expect(await usage()).toMatchObject({ backups: 0 });
  });

  it('a console killed during a backup ends with one', async () => {
    const { stack, bob, id } = await withVm(OPTIONS);
    stack.sim.control.inject({ kind: 'slow', match: '/vzdump', ms: 200 });
    await bob.post(`/api/vms/${id}/backups`, { label: 'x' });
    await waitFor(() => sent(stack, '/vzdump') === 1);
    await stack.restart();
    expect(await ended(stack, bob, id)).toMatchObject({ job: null });
    expect(await list(bob, id)).toEqual([expect.objectContaining({ state: 'ready' })]);
    expect(sent(stack, '/vzdump')).toBe(1);
  });

  it('says when a backup is gone from the storage, and not when it cannot tell', async () => {
    const { stack, bob, id } = await withVm(OPTIONS);
    await take(stack, bob, id);
    stack.sim.state.backups = stack.sim.state.backups.filter((b) => b.vmid !== stack.vmid(id));
    expect((await list(bob, id))[0]!.missing).toBe(true);
    stack.sim.control.setAcl('/storage/cephfs', []);
    expect((await list(bob, id))[0]!.missing).toBe(false);
  });

  it('holds the limit and names a missing right', async () => {
    const { stack, bob, id } = await withVm(OPTIONS, { backups: 1 });
    stack.sim.control.setAcl('/storage/cephfs', ['Datastore.Audit']);
    expect((await take(stack, bob, id)).job?.error?.code).toBe('MISSING_PERMISSION');
    expect(await list(bob, id)).toEqual([]);
    stack.sim.control.setAcl('/storage/cephfs', ['Datastore.Audit', 'Datastore.AllocateSpace']);
    await take(stack, bob, id);
    const res = await bob.post(`/api/vms/${id}/backups`, { label: 'again' });
    expect([res.status, res.body.error.code]).toEqual([409, 'QUOTA_EXCEEDED']);
  });

  it('N4 a console clock ten minutes ahead still finds its own task', async () => {
    const { stack, bob, id } = await withVm({ ...OPTIONS, now: () => Date.now() + 600_000 });
    stack.sim.control.inject({ kind: 'backup_queued', ms: 1200 });
    stack.sim.control.inject({ kind: 'reply_lost', match: '/vzdump' });
    expect(await take(stack, bob, id)).toMatchObject({ job: null });
    expect(sent(stack, '/vzdump')).toBe(1);
  });
});

// A restore has no time limit, so a server that dies under it must not keep the queue for good.
describe('a server that dies during a restore', () => {
  const restores = (stack: Stack) => stack.mutations().filter((r) => r.method === 'POST' && /\/qemu$/.test(r.path)).length;
  const stopped = (stack: Stack) => stack.mutations().some((r) => r.method === 'DELETE' && r.path.includes('/tasks/'));
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

  /** A restore of bob's VM that Proxmox is working on. */
  async function restoring(nodeLostMs: number, otherMs = 300) {
    const env = await withVm({ ...OPTIONS, timing: { nodeLostMs }, sim: { backups: true, otherMs } });
    const { stack, bob, id, stop } = env;
    await stop();
    await take(stack, bob, id);
    const backup = await item(bob, id);
    const begin = async () => {
      expect((await bob.post(`/api/vms/${id}/backups/${backup}/restore`, { confirmName: 'web' })).status).toBe(202);
      await waitFor(() => stack.step(id)?.upid);
    };
    return { ...env, begin, node: stack.simVm(id)!.node };
  }

  it('N2 is given up, frees the queue for others, and Delete works once the server is back', async () => {
    const { stack, admin, bob, id, node, begin } = await restoring(300);
    const other = await bob.running('other');
    stack.sim.control.migrate(stack.vmid(other.id), node === 'pve1' ? 'pve3' : 'pve1');
    await begin();
    stack.sim.control.inject({ kind: 'node_offline', node, ms: 2500 });
    const back = Date.now() + 2500;
    expect((await bob.post(`/api/vms/${other.id}/backups`, { label: 'x' })).status).toBe(202);

    const vm = await ended(stack, bob, id);
    expect(vm).toMatchObject({ state: 'cleanup_failed', error: { code: 'RESTORE_FAILED', detail: 'The server doing this is off.' } });
    expect(await ended(stack, bob, other.id)).toMatchObject({ job: null });
    expect(restores(stack)).toBe(1);
    expect(stopped(stack)).toBe(false);

    await pause(Math.max(0, back - Date.now()));
    expect((await admin.delete(`/api/vms/${id}`, { confirmName: 'web' })).status).toBe(202);
    await waitFor(() => stateOf(stack, id) === 'deleted');
  });

  it('N2 is given up when the server was removed from the cluster', async () => {
    const { stack, bob, id, node, begin } = await restoring(300);
    await begin();
    stack.sim.state.nodes.delete(node);
    expect(await ended(stack, bob, id)).toMatchObject({ state: 'cleanup_failed', error: { code: 'RESTORE_FAILED' } });
    expect(restores(stack)).toBe(1);
  });

  it('N2 carries on after a short outage of the server', async () => {
    const { stack, bob, id, node, begin } = await restoring(1500);
    await begin();
    stack.sim.control.inject({ kind: 'node_offline', node, ms: 500 });
    expect(await ended(stack, bob, id)).toMatchObject({ state: 'stopped', job: null });
    expect(restores(stack)).toBe(1);
  });

  it('N2 is never given up while Proxmox as a whole cannot be reached', async () => {
    const { stack, bob, id, begin } = await restoring(200);
    await begin();
    stack.sim.control.inject({ kind: 'api_down', ms: 1500 });
    await pause(1200);
    expect(stack.step(id)).toMatchObject({ status: 'running' });
    expect(await ended(stack, bob, id)).toMatchObject({ state: 'stopped', job: null });
    expect(restores(stack)).toBe(1);
  });

  it('N2 counts the wait again after a console restart, and does not send the restore again', async () => {
    const { stack, bob, id, node, begin } = await restoring(800);
    await begin();
    stack.sim.control.inject({ kind: 'node_offline', node, ms: 60_000 });
    await pause(500);
    await stack.restart();
    const started = Date.now();
    expect(await ended(stack, bob, id)).toMatchObject({ state: 'cleanup_failed' });
    expect(Date.now() - started).toBeGreaterThanOrEqual(700);
    expect(restores(stack)).toBe(1);
  });
});
