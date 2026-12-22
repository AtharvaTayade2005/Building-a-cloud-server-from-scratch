import { describe, expect, it } from 'vitest';
import { ORIGIN, run, Stack, type Client } from './helpers.js';

async function setup() {
  const stack = await Stack.start({ env: { PVE_BACKUP_STORAGE: 'cephfs' }, sim: { backups: true } });
  const admin = await stack.admin();
  const vm = await admin.running('web');
  const other = await stack.user(admin, 'bob');
  const id = vm.id;
  await run(stack, admin, id, 'snapshots', { label: 'before' });
  const snapshotId = (await admin.get(`/api/vms/${id}/snapshots`)).body.items[0].id as string;
  await run(stack, admin, id, 'backups', { label: 'before' });
  const backupId = (await admin.get(`/api/vms/${id}/backups`)).body.items[0].id as string;
  /** For every state-changing route: an address and a body that would be accepted. */
  const table: Record<string, { path: string; body: Record<string, unknown> }> = {
    'POST /api/login': { path: '/api/login', body: { username: 'admin', password: admin.password } },
    'POST /api/logout': { path: '/api/logout', body: {} },
    'POST /api/me/password': { path: '/api/me/password', body: { currentPassword: admin.password, newPassword: 'another-long-password' } },
    'POST /api/vms': { path: '/api/vms', body: { name: 'web2', templateId: stack.templateId, size: 'small', ciUser: 'student', password: 'vm-password-1' } },
    'POST /api/vms/:id/start': { path: `/api/vms/${id}/start`, body: {} },
    'POST /api/vms/:id/stop': { path: `/api/vms/${id}/stop`, body: { mode: 'force' } },
    'DELETE /api/vms/:id': { path: `/api/vms/${id}`, body: { confirmName: 'web' } },
    'POST /api/vms/:id/console-ticket': { path: `/api/vms/${id}/console-ticket`, body: {} },
    'POST /api/vms/:id/reboot': { path: `/api/vms/${id}/reboot`, body: {} },
    'POST /api/vms/:id/reset': { path: `/api/vms/${id}/reset`, body: {} },
    'POST /api/vms/:id/pause': { path: `/api/vms/${id}/pause`, body: {} },
    'POST /api/vms/:id/resume': { path: `/api/vms/${id}/resume`, body: {} },
    'POST /api/vms/:id/size': { path: `/api/vms/${id}/size`, body: { size: 'medium' } },
    'POST /api/vms/:id/start-at-boot': { path: `/api/vms/${id}/start-at-boot`, body: { enabled: true } },
    'PATCH /api/vms/:id': { path: `/api/vms/${id}`, body: { notes: 'a note' } },
    'POST /api/vms/:id/disks': { path: `/api/vms/${id}/disks`, body: { sizeGb: 1 } },
    'POST /api/vms/:id/disks/:disk/grow': { path: `/api/vms/${id}/disks/scsi1/grow`, body: { sizeGb: 100 } },
    'DELETE /api/vms/:id/disks/:disk': { path: `/api/vms/${id}/disks/scsi1`, body: {} },
    'POST /api/vms/:id/snapshots': { path: `/api/vms/${id}/snapshots`, body: { label: 'x' } },
    'DELETE /api/vms/:id/snapshots/:item': { path: `/api/vms/${id}/snapshots/${snapshotId}`, body: {} },
    'POST /api/vms/:id/snapshots/:item/rollback': { path: `/api/vms/${id}/snapshots/${snapshotId}/rollback`, body: { confirmName: 'web' } },
    'POST /api/vms/:id/firewall': { path: `/api/vms/${id}/firewall`, body: { enabled: true, rules: [] } },
    'POST /api/vms/:id/backups': { path: `/api/vms/${id}/backups`, body: { label: 'x' } },
    'DELETE /api/vms/:id/backups/:item': { path: `/api/vms/${id}/backups/${backupId}`, body: {} },
    'POST /api/vms/:id/backups/:item/restore': { path: `/api/vms/${id}/backups/${backupId}/restore`, body: { confirmName: 'web' } },
    'POST /api/ssh-keys': { path: '/api/ssh-keys', body: { name: 'laptop', publicKey: 'ssh-ed25519 AAAA' } },
    'DELETE /api/ssh-keys/:id': { path: '/api/ssh-keys/1', body: {} },
    'POST /api/admin/users': { path: '/api/admin/users', body: { username: 'carol', role: 'user' } },
    'PATCH /api/admin/users/:id': { path: `/api/admin/users/${other.userId}`, body: { disabled: true } },
    'POST /api/admin/users/:id/reset-password': { path: `/api/admin/users/${other.userId}/reset-password`, body: {} },
    'POST /api/admin/templates/:vmid/approve': { path: '/api/admin/templates/9000/approve', body: { name: 'Renamed' } },
    'POST /api/admin/templates/:vmid/withdraw': { path: '/api/admin/templates/9000/withdraw', body: {} },
  };
  const snapshot = () =>
    JSON.stringify({
      users: stack.db.prepare('SELECT * FROM users').all(),
      vms: stack.db.prepare('SELECT * FROM vms').all(),
      jobs: stack.db.prepare('SELECT * FROM jobs').all(),
      templates: stack.db.prepare('SELECT * FROM templates').all(),
      tickets: stack.db.prepare('SELECT * FROM console_tickets').all(),
      snapshots: stack.db.prepare('SELECT * FROM snapshots').all(),
      backups: stack.db.prepare('SELECT * FROM backups').all(),
      keys: stack.db.prepare('SELECT * FROM ssh_keys').all(),
      mutations: stack.mutations().length,
    });
  return { stack, admin, table, snapshot };
}

const send = (admin: Client, key: string, path: string, body: unknown, headers: Record<string, string> = {}) =>
  admin.request(key.split(' ')[0] as string, path, body, headers);

describe('CSRF and input checks on every state-changing route', () => {
  it('the table covers every state-changing route the app has', async () => {
    const { stack, table } = await setup();
    const routes = stack.app.routes.filter((r) => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method)).map((r) => `${r.method} ${r.url}`);
    expect(routes.sort()).toEqual(Object.keys(table).sort());
  });

  it('CS1 refuses a foreign or missing Origin and a form body, changing nothing', async () => {
    const { admin, table, snapshot } = await setup();
    const before = snapshot();
    for (const [key, { path, body }] of Object.entries(table)) {
      for (const origin of ['http://evil.test', '', `${ORIGIN}.evil.test`]) {
        const res = await send(admin, key, path, body, { origin });
        expect([key, res.status, res.body.error.code]).toEqual([key, 403, 'BAD_ORIGIN']);
      }
      for (const type of ['application/x-www-form-urlencoded', 'text/plain', 'multipart/form-data', '']) {
        const res = await send(admin, key, path, 'a=1', { 'content-type': type });
        expect([key, type, res.status]).toEqual([key, type, 415]);
      }
    }
    expect(snapshot()).toBe(before);
  });

  it('IN1 refuses extra fields such as role, vmid or network', async () => {
    const { admin, table, snapshot } = await setup();
    const before = snapshot();
    for (const [key, { path, body }] of Object.entries(table)) {
      for (const extra of [{ vmid: 101 }, { network: 'vmbr0' }, { owner: 'bob' }]) {
        const res = await send(admin, key, path, { ...body, ...extra });
        expect([key, res.status, res.body.error?.code]).toEqual([key, 400, 'INVALID_INPUT']);
      }
    }
    const role = await admin.post('/api/vms', { ...table['POST /api/vms']!.body, role: 'admin' });
    expect(role.status).toBe(400);
    expect(snapshot()).toBe(before);
  });

  it('refuses broken or oversized bodies and bad values', async () => {
    const { admin, table } = await setup();
    expect((await admin.post('/api/vms', '{"name":')).status).toBe(400);
    expect((await admin.post('/api/vms', JSON.stringify({ name: 'x'.repeat(70_000) }))).status).toBe(413);
    const launch = table['POST /api/vms']!.body;
    const bad = [
      { name: 'Web' }, { name: 'a_b' }, { ciUser: 'root' }, { size: 'huge' }, { password: 'short' }, { password: 'line\nbreak-password' },
      { password: undefined }, { password: undefined, sshKeys: 'not a key' }, { sshKeys: Array(6).fill('ssh-ed25519 AAAA').join('\n') },
      { templateId: '1' },
    ];
    for (const change of bad) {
      const res = await admin.post('/api/vms', { ...launch, ...change });
      expect([JSON.stringify(change), res.status]).toEqual([JSON.stringify(change), 400]);
    }
  });
});
