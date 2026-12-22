import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { newPassword, Stack } from './helpers.js';

describe('login and sessions', () => {
  it('AU1 gives the same answer for an unknown user and a wrong password', async () => {
    const stack = await Stack.start();
    const unknown = await stack.client().login('nobody', 'whatever-password');
    const wrong = await stack.client().login('admin', 'whatever-password');
    expect(unknown.status).toBe(401);
    expect(unknown.text).toBe(wrong.text);
    expect(unknown.body.error.code).toBe('BAD_LOGIN');
  });

  it('AU2 blocks after 10 failures, even with the correct password', async () => {
    let now = Date.now();
    const stack = await Stack.start({ now: () => now });
    for (let i = 0; i < 10; i++) expect((await stack.client().login('admin', 'wrong-password')).status).toBe(401);
    const blocked = await stack.client().login('admin', stack.adminPassword);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('TOO_MANY_ATTEMPTS');
    now += 15 * 60_000 + 1;
    expect((await stack.client().login('admin', stack.adminPassword)).status).toBe(200);
  });

  it("failures from one address do not lock the user out from another", async () => {
    const stack = await Stack.start({ env: { TRUST_PROXY: 'true' } });
    const login = (from: string, password: string) =>
      stack.client().request('POST', '/api/login', { username: 'admin', password }, { 'x-forwarded-for': from });
    for (let i = 0; i < 10; i++) expect((await login('203.0.113.1', 'wrong-password')).status).toBe(401);
    expect((await login('203.0.113.1', stack.adminPassword)).status).toBe(429);
    expect((await login('203.0.113.2', stack.adminPassword)).status).toBe(200);
  });

  it('limits guessing one name from many addresses to 100 failures', async () => {
    const stack = await Stack.start({ env: { TRUST_PROXY: 'true' } });
    const login = (from: number, password: string) =>
      stack.client().request('POST', '/api/login', { username: 'admin', password }, { 'x-forwarded-for': `203.0.113.${from}` });
    // A successful login must not count towards the 100.
    expect((await login(200, stack.adminPassword)).status).toBe(200);
    for (let i = 0; i < 100; i++) expect((await login(Math.floor(i / 9), 'wrong-password')).status).toBe(401);
    expect((await login(100, stack.adminPassword)).status).toBe(429);
  });

  it('never stores an unknown user name, which may be a mistyped password', async () => {
    const stack = await Stack.start();
    const admin = await stack.admin();
    await stack.client().login('my-secret-passphrase', 'x');
    const items = (await admin.get('/api/admin/audit?action=login&result=denied')).body.items;
    expect(items).toMatchObject([{ actor: null, target: null, detail: 'unknown user name' }]);
    expect(items[0].address).toBeTruthy();
    expect(JSON.stringify(stack.db.prepare('SELECT * FROM audit_log').all())).not.toContain('my-secret-passphrase');
    expect(stack.logs.join('\n')).not.toContain('my-secret-passphrase');
  });

  it('starts again after the first-password file was deleted, but not without any user', async () => {
    const stack = await Stack.start();
    const admin = await stack.admin();
    delete stack.env['BOOTSTRAP_ADMIN_PASSWORD'];
    await stack.restart({ BOOTSTRAP_ADMIN_PASSWORD_FILE: join(stack.dir, 'deleted-file') });
    expect((await admin.get('/api/me')).status).toBe(200);

    const empty = mkdtempSync(join(tmpdir(), 'console-empty-'));
    try {
      const config = loadConfig({ ...stack.env, DATA_DIR: empty });
      await expect(buildApp(config, { log: () => {} })).rejects.toThrow('BOOTSTRAP_ADMIN_PASSWORD_FILE: the file cannot be read');
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  it('serves the page for its own addresses, but 404 for a missing asset', async () => {
    const web = mkdtempSync(join(tmpdir(), 'console-web-'));
    try {
      mkdirSync(join(web, 'assets'));
      writeFileSync(join(web, 'index.html'), '<!doctype html><title>page</title>');
      writeFileSync(join(web, 'assets', 'app-1.js'), 'export {};');
      const stack = await Stack.start({ env: { WEB_DIR: web } });
      const get = (path: string) => stack.client().get(path);
      for (const path of ['/', '/vms', '/vms/abc/screen']) expect((await get(path)).text).toContain('<title>page');
      expect((await get('/assets/app-1.js')).text).toBe('export {};');
      const gone = await get('/assets/Screen-old.js');
      expect([gone.status, gone.body.error.code]).toEqual([404, 'NOT_FOUND']);
    } finally {
      rmSync(web, { recursive: true, force: true });
    }
  });

  it('blocks an address after 30 failures on different names', async () => {
    const stack = await Stack.start();
    for (let i = 0; i < 30; i++) expect((await stack.client().login(`guess${i}`, 'wrong-password')).status).toBe(401);
    expect((await stack.client().login('admin', stack.adminPassword)).status).toBe(429);
  });

  it('parallel guesses cannot get past the limit', async () => {
    const stack = await Stack.start();
    const replies = await Promise.all(Array.from({ length: 15 }, () => stack.client().login('admin', 'wrong-password')));
    expect(replies.filter((r) => r.status === 401)).toHaveLength(10);
    expect(replies.filter((r) => r.status === 429)).toHaveLength(5);
  });

  it('AU3 allows nothing else while the password is temporary', async () => {
    const stack = await Stack.start();
    const admin = stack.client();
    expect((await admin.login('admin', stack.adminPassword)).body.mustChangePassword).toBe(true);
    for (const path of ['/api/vms', '/api/options', '/api/activity', '/api/admin/users']) {
      const res = await admin.get(path);
      expect([res.status, res.body.error.code]).toEqual([403, 'PASSWORD_CHANGE_REQUIRED']);
    }
    expect((await admin.get('/api/me')).status).toBe(200);
  });

  it('AU4 ends a session after 60 idle minutes or 12 hours', async () => {
    let now = Date.now();
    const stack = await Stack.start({ now: () => now });
    const admin = await stack.admin();
    now += 59 * 60_000;
    expect((await admin.get('/api/me')).status).toBe(200);
    now += 61 * 60_000;
    expect((await admin.get('/api/me')).status).toBe(401);

    await admin.login('admin', admin.password);
    for (let i = 0; i < 14; i++) {
      now += 50 * 60_000;
      expect((await admin.get('/api/me')).status).toBe(200);
    }
    now += 30 * 60_000; // 12 h 10 min after login, although never idle for long
    expect((await admin.get('/api/me')).status).toBe(401);
  });

  it('sets safe cookie flags, with __Host- and Secure over https', async () => {
    const plain = await Stack.start();
    const a = await plain.client().login('admin', plain.adminPassword);
    const cookie = a.headers.get('set-cookie') as string;
    expect(cookie).toMatch(/^console_session=[A-Za-z0-9_-]{43};/);
    for (const flag of ['HttpOnly', 'SameSite=Strict', 'Path=/']) expect(cookie).toContain(flag);
    expect(cookie).not.toContain('Secure');
    expect(a.headers.get('strict-transport-security')).toBeNull();

    const secure = await Stack.start({ env: { PUBLIC_URL: 'https://console.test' } });
    const b = await secure.client().login('admin', secure.adminPassword);
    expect(b.headers.get('set-cookie')).toMatch(/^__Host-console_session=.*Secure/);
    expect(b.headers.get('strict-transport-security')).toContain('max-age');
    expect(b.headers.get('content-security-policy')).toContain("connect-src 'self' wss://console.test");
    expect(b.headers.get('cache-control')).toBe('no-store');
  });

  it('logout ends the session', async () => {
    const stack = await Stack.start();
    const admin = await stack.admin();
    const old = admin.cookie;
    expect((await admin.post('/api/logout')).status).toBe(204);
    admin.cookie = old;
    expect((await admin.get('/api/me')).status).toBe(401);
  });

  it('changing the password ends the other sessions and keeps this one', async () => {
    const stack = await Stack.start();
    const admin = await stack.admin();
    const other = stack.client();
    await other.login('admin', admin.password);
    const before = admin.cookie;
    await admin.changePassword();
    expect(admin.cookie).not.toBe(before);
    expect((await admin.get('/api/me')).status).toBe(200);
    expect((await other.get('/api/me')).status).toBe(401);
  });

  it('checks the current password and the strength of the new one', async () => {
    const stack = await Stack.start();
    const admin = await stack.admin();
    const change = (currentPassword: string, next: string) => admin.post('/api/me/password', { currentPassword, newPassword: next });
    expect((await change('not-my-password', newPassword())).body.error.code).toBe('WRONG_PASSWORD');
    expect((await change(admin.password, 'short')).body.error.code).toBe('WEAK_PASSWORD');
    expect((await change(admin.password, admin.password)).body.error.code).toBe('WEAK_PASSWORD');
  });

  it('takes the address from X-Forwarded-For only when a proxy is configured', async () => {
    for (const [TRUST_PROXY, expected] of [['false', '127.0.0.1'], ['true', '203.0.113.9']] as const) {
      const stack = await Stack.start({ env: { TRUST_PROXY } });
      const admin = await stack.admin();
      // The first entry could have been made up by the browser; the proxy adds the last one.
      await admin.request('POST', '/api/login', { username: 'nobody', password: 'wrong-password' }, { 'x-forwarded-for': '198.51.100.1, 203.0.113.9' });
      const [entry] = (await admin.get('/api/admin/audit?action=login&result=denied')).body.items;
      expect(entry.address).toBe(expected);
    }
  });

  it("shows a user failed logins on their account without the other person's address", async () => {
    const stack = await Stack.start();
    const admin = await stack.admin();
    const bob = await stack.user(admin, 'bob');
    await stack.client().login('bob', 'wrong-password');
    const items = (await bob.get('/api/activity')).body.items;
    expect(items.find((e: { result: string }) => e.result === 'denied')).toMatchObject({ action: 'login', address: null });
  });

  it('limits password changes to 10 in 15 minutes', async () => {
    const stack = await Stack.start();
    const admin = await stack.admin(); // one change already
    const guess = () => admin.post('/api/me/password', { currentPassword: 'not-my-password', newPassword: newPassword() });
    for (let i = 0; i < 9; i++) expect((await guess()).status).toBe(403);
    expect((await guess()).status).toBe(429);
  });

  it('health check works without a login, and unknown API paths give JSON 404', async () => {
    const stack = await Stack.start();
    expect((await stack.client().get('/healthz')).body).toEqual({ ok: true });
    const missing = await stack.client().get('/api/nothing');
    expect([missing.status, missing.body.error.code]).toEqual([404, 'NOT_FOUND']);
  });
});
