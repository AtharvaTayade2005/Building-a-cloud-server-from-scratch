import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { run, Stack } from './helpers.js';
import { runPreflight } from '../src/services/preflight.js';
import { openScreen } from './screen.js';

describe('secrets', () => {
  it('never appear in answers, logs or the database file', async () => {
    const stack = await Stack.start({ env: { PVE_BACKUP_STORAGE: 'cephfs' }, sim: { backups: true, audit: true } });
    const admin = await stack.admin();
    const password = `vm-secret-${Math.random().toString(36).slice(2)}`;
    const databaseBytes = () =>
      Buffer.concat(readdirSync(stack.dir).filter((f) => f.startsWith('console.db')).map((f) => readFileSync(join(stack.dir, f))));

    stack.sim.control.inject({ kind: 'slow', match: '/clone', ms: 100 });
    const queued = await admin.create('web', { password });
    // While the password waits to be used it is only stored encrypted.
    expect(databaseBytes().includes(password)).toBe(false);
    await admin.waitState(queued.id, 'running');
    stack.sim.control.inject({ kind: 'configure_fail' });
    const failed = await admin.create('broken', { password });
    await admin.waitState(failed.id, 'create_failed');

    await run(stack, admin, queued.id, 'backups', { label: 'b' });
    await run(stack, admin, queued.id, 'firewall', { enabled: true, rules: [] });
    await admin.get(`/api/vms/${queued.id}/backups`);
    await admin.get(`/api/vms/${queued.id}/firewall`);
    await runPreflight(stack.app.ctx.config, stack.app.ctx.client, (f) => stack.logs.push(f.message));

    const screen = await (await openScreen(stack, admin, queued.id)).handshake();
    screen.ws.close();
    await admin.get('/api/admin/audit');
    await admin.get('/api/admin/templates');

    const everywhere = [...stack.seen, ...stack.logs].join('\n');
    const database = databaseBytes();
    const sessionToken = admin.cookie.split('=')[1] as string;
    for (const secret of [stack.sim.tokenSecret, password, 'PVEVNC', 'PVEAPIToken', stack.env['APP_SECRET'] as string, admin.password]) {
      expect(everywhere.includes(secret), `found in answers or logs: ${secret.slice(0, 6)}`).toBe(false);
      expect(database.includes(secret), `found in the database: ${secret.slice(0, 6)}`).toBe(false);
    }
    expect(database.includes(sessionToken)).toBe(false);
    expect(stack.logs.join('\n')).not.toContain(sessionToken);
    // The one-time VNC password is in the "ready" message and nowhere else.
    expect(screen.texts.join('')).toContain(screen.password);
    expect(everywhere.includes(screen.password)).toBe(false);
    expect(database.includes(screen.password)).toBe(false);
  });
});
