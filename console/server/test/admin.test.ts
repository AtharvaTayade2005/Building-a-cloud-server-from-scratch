import { describe, expect, it } from 'vitest';
import { Stack, waitFor } from './helpers.js';

describe('administration', () => {
  it('keeps normal users and visitors out of every admin route', async () => {
    const stack = await Stack.start();
    const admin = await stack.admin();
    const bob = await stack.user(admin, 'bob');
    const routes = stack.app.routes.filter((r) => r.url.startsWith('/api/admin') && r.method !== 'HEAD');
    expect(routes.length).toBeGreaterThanOrEqual(9);
    for (const { method, url } of routes) {
      const path = url.replace(':id', String(admin.userId)).replace(':vmid', '9000');
      const asUser = await bob.request(method, path, {});
      expect([path, asUser.status, asUser.body.error.code]).toEqual([path, 403, 'ADMIN_ONLY']);
      const anonymous = await stack.client().request(method, path, {});
      expect([path, anonymous.status]).toEqual([path, 401]);
    }
    expect((await bob.get('/api/vms?scope=all')).status).toBe(403);
    expect((await admin.get('/api/vms?scope=all')).status).toBe(200);
  });

  it('creates users with a one-time password and refuses a duplicate name', async () => {
    const stack = await Stack.start();
    const admin = await stack.admin();
    const first = await admin.post('/api/admin/users', { username: 'dana', role: 'user' });
    expect(first.body.temporaryPassword.length).toBeGreaterThanOrEqual(12);
    expect(first.body.user).toMatchObject({ mustChangePassword: true, limits: { vms: 2, cores: 4, memoryMb: 8192, diskGb: 100, snapshots: 4, backups: 2 } });
    expect((await admin.post('/api/admin/users', { username: 'DANA', role: 'user' })).body.error.code).toBe('NAME_TAKEN');
    expect((await admin.patch('/api/admin/users/999', { disabled: true })).status).toBe(404);
    expect((await admin.patch(`/api/admin/users/${admin.userId}`, { disabled: false, role: 'user' })).status).toBe(400);
  });

  it('US1 keeps at least one active administrator', async () => {
    const stack = await Stack.start();
    const admin = await stack.admin();
    for (const change of [{ disabled: true }, { role: 'user' }]) {
      const res = await admin.patch(`/api/admin/users/${admin.userId}`, change);
      expect([res.status, res.body.error.code]).toEqual([409, 'LAST_ADMIN']);
    }
  });

  it('US1 two admins demoting each other at once: exactly one succeeds', async () => {
    const stack = await Stack.start();
    const admin = await stack.admin();
    const second = await stack.user(admin, 'second', {}, 'admin');
    const replies = await Promise.all([
      admin.patch(`/api/admin/users/${second.userId}`, { role: 'user' }),
      second.patch(`/api/admin/users/${admin.userId}`, { role: 'user' }),
    ]);
    expect(replies.filter((r) => r.status === 200)).toHaveLength(1);
    expect(stack.db.prepare("SELECT count(*) AS n FROM users WHERE role = 'admin' AND disabled = 0").get()).toEqual({ n: 1 });
  });

  it('disabling and resetting end the sessions; the VMs are kept', async () => {
    const stack = await Stack.start();
    const admin = await stack.admin();
    const bob = await stack.user(admin, 'bob');
    const vm = await bob.running('web');
    expect((await admin.patch(`/api/admin/users/${bob.userId}`, { disabled: true })).body.disabled).toBe(true);
    expect((await bob.get('/api/me')).status).toBe(401);
    expect((await stack.client().login('bob', bob.password)).body.error.code).toBe('BAD_LOGIN');
    expect((await admin.vm(vm.id)).state).toBe('running');

    await admin.patch(`/api/admin/users/${bob.userId}`, { disabled: false });
    await bob.login('bob', bob.password);
    const reset = await admin.post(`/api/admin/users/${bob.userId}/reset-password`);
    expect((await bob.get('/api/me')).status).toBe(401);
    expect((await bob.login('bob', reset.body.temporaryPassword)).body.mustChangePassword).toBe(true);
    expect((await admin.post(`/api/admin/users/${admin.userId}/reset-password`)).body.error.code).toBe('USE_CHANGE_PASSWORD');
  });

  it('US2 disabling a user cancels a queued creation before anything is copied', async () => {
    const stack = await Stack.start({ sim: { cloneMs: 300 } });
    const admin = await stack.admin();
    const bob = await stack.user(admin, 'bob');
    const first = await admin.create('first');
    const waiting = await bob.create('waiting');
    await admin.patch(`/api/admin/users/${bob.userId}`, { disabled: true });
    await admin.waitState(first.id, 'running');
    expect((await admin.get(`/api/vms/${waiting.id}`)).status).toBe(404);
    expect(stack.jobs(waiting.id)).toMatchObject([{ status: 'cancelled', secret: null }]);
    expect(stack.clones()).toHaveLength(1);
  });

  it('A1 a VM whose owner is disabled during creation is kept but never started', async () => {
    const stack = await Stack.start({ sim: { cloneMs: 300 } });
    const admin = await stack.admin();
    const bob = await stack.user(admin, 'bob');
    const vm = await bob.create('web');
    await waitFor(() => stack.clones().length === 1);
    await admin.patch(`/api/admin/users/${bob.userId}`, { disabled: true });
    const done = await admin.waitState(vm.id, 'stopped');
    expect(done.job).toMatchObject({ status: 'failed', failedStep: 'start', error: { code: 'OWNER_DISABLED' } });
    expect(stack.mutations().filter((r) => r.path.endsWith('/status/start'))).toEqual([]);
    // The same rule applies to an explicit start.
    await admin.post(`/api/vms/${vm.id}/start`);
    const again = await admin.waitState(vm.id, 'stopped');
    expect(again.job?.error?.code).toBe('OWNER_DISABLED');
  });

  it('the activity log records events, can be filtered and cannot be changed', async () => {
    const stack = await Stack.start();
    const admin = await stack.admin();
    const bob = await stack.user(admin, 'bob');
    await stack.client().login('bob', 'wrong-password');
    const denied = (await admin.get('/api/admin/audit?actor=bob&action=login&result=denied')).body.items;
    expect(denied).toHaveLength(1);
    expect(denied[0].address).toBeTruthy();
    const all = (await admin.get('/api/admin/audit?limit=2')).body.items;
    expect(all).toHaveLength(2);
    expect((await admin.get(`/api/admin/audit?before=${all[1].id}&limit=1`)).body.items[0].id).toBeLessThan(all[1].id);

    // A user sees entries about themselves, but not other people's addresses.
    const mine = (await bob.get('/api/activity')).body.items;
    const byAdmin = mine.find((e: { action: string }) => e.action === 'user.create');
    expect(byAdmin).toMatchObject({ actor: 'admin', address: null });
    expect(mine.every((e: { actor: string; target: string }) => e.actor === 'bob' || e.target === 'bob')).toBe(true);

    for (const sql of ["UPDATE audit_log SET result = 'ok'", 'DELETE FROM audit_log']) {
      expect(() => stack.db.exec(sql)).toThrow('append-only');
    }
  });

  it('status shows whether Proxmox answers', async () => {
    const stack = await Stack.start();
    const admin = await stack.admin();
    await waitFor(async () => (await admin.get('/api/admin/status')).body.proxmoxReachable);
    stack.sim.control.inject({ kind: 'api_down', ms: 60_000 });
    await waitFor(async () => !(await admin.get('/api/admin/status')).body.proxmoxReachable);
    const templates = await admin.get('/api/admin/templates');
    expect([templates.status, templates.body.error.code]).toEqual([502, 'PROXMOX_UNREACHABLE']);
  });
});
