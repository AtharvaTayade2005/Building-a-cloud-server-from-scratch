import { describe, expect, it } from 'vitest';
import { Stack, waitFor, type Client, type StackOptions } from './helpers.js';
import { connect, openScreen, ticket, type Screen } from './screen.js';

async function setup(options: StackOptions = {}) {
  const stack = await Stack.start(options);
  const admin = await stack.admin();
  const bob = await stack.user(admin, 'bob');
  const vm = await bob.running('web');
  return { stack, admin, bob, id: vm.id };
}

const proxied = (stack: Stack) => stack.sim.requests.filter((r) => r.path.endsWith('/vncproxy')).length;
const refused = async (screen: Screen) => waitFor(() => screen.refused, () => 'a refusal');

describe('VM screen', () => {
  it('WS1 logs in to VNC through the console and typing changes the picture', async () => {
    const { stack, bob, id } = await setup();
    const screen = await openScreen(stack, bob, id);
    await screen.handshake();
    expect(screen.ws.protocol).toBe('console.v1');
    screen.requestUpdate(0);
    const first = await screen.frame();
    screen.requestUpdate(1);
    screen.send([4, 1, 0, 0, 0, 0, 0, 'h'.charCodeAt(0)]);
    const next = await screen.frame();
    const same = first.pixels.subarray(next.y * 2560, next.y * 2560 + next.pixels.length);
    expect(next.pixels.equals(same)).toBe(false);
    expect(screen.texts).toEqual([JSON.stringify({ type: 'ready', password: screen.password })]);
  });

  it('TK1-TK4 a used, expired, foreign-session or other-VM ticket is refused before Proxmox is asked', async () => {
    let now = Date.now();
    const { stack, bob, id } = await setup({ now: () => now });
    const second = await bob.running('other');

    const used = await ticket(bob, id);
    const first = await connect(stack, id, used, bob.cookie).ready();
    first.ws.close();
    const after = proxied(stack);
    expect(await refused(connect(stack, id, used, bob.cookie))).toBe(403);

    const old = await ticket(bob, id);
    now += 30_001;
    expect(await refused(connect(stack, id, old, bob.cookie))).toBe(403);

    const elsewhere = stack.client();
    await elsewhere.login('bob', bob.password);
    expect(await refused(connect(stack, id, await ticket(bob, id), elsewhere.cookie))).toBe(403);

    expect(await refused(connect(stack, second.id, await ticket(bob, id), bob.cookie))).toBe(403);
    expect(proxied(stack)).toBe(after);
  });

  it('WS2 refuses a wrong or missing Origin, a missing cookie and other people', async () => {
    const { stack, admin, bob, id } = await setup();
    const t = await ticket(bob, id);
    expect(await refused(connect(stack, id, t, bob.cookie, 'http://evil.test'))).toBe(403);
    expect(await refused(connect(stack, id, t, bob.cookie, null))).toBe(403);
    expect(await refused(connect(stack, id, t, ''))).toBe(401);
    expect(await refused(connect(stack, id, t, admin.cookie))).toBe(404);
    // None of those used up the ticket.
    await connect(stack, id, t, bob.cookie).ready();
  });

  it('allows two open screens per user, and none for a stopped VM', async () => {
    const { stack, bob, id } = await setup();
    const spare = await ticket(bob, id); // obtained while there was still room
    await (await openScreen(stack, bob, id)).ready();
    await (await openScreen(stack, bob, id)).ready();
    const third = await bob.post(`/api/vms/${id}/console-ticket`);
    expect([third.status, third.body.error.code]).toEqual([429, 'TOO_MANY_SCREENS']);
    // The connection itself is refused too, for a ticket from before.
    expect(await refused(connect(stack, id, spare, bob.cookie))).toBe(429);
    await bob.post(`/api/vms/${id}/stop`, { mode: 'force' });
    await bob.waitState(id, 'stopped');
    const res = await bob.post(`/api/vms/${id}/console-ticket`);
    expect([res.status, res.body.error.code]).toEqual([409, 'WRONG_STATE']);
  });

  it('limits screen tickets to 20 a minute', async () => {
    const { bob, id } = await setup();
    for (let i = 0; i < 20; i++) await ticket(bob, id);
    expect((await bob.post(`/api/vms/${id}/console-ticket`)).status).toBe(429);
  });

  it('closes when the VM is stopped', async () => {
    const { stack, bob, id } = await setup();
    const screen = await (await openScreen(stack, bob, id)).handshake();
    await bob.post(`/api/vms/${id}/stop`, { mode: 'force' });
    expect(await screen.closeCode()).toBe(4410);
  });

  it('WS3 an account disabled while the screen is opening gets nothing', async () => {
    const { stack, admin, bob, id } = await setup();
    stack.sim.control.inject({ kind: 'slow', match: '/vncproxy', ms: 300 });
    const screen = await openScreen(stack, bob, id);
    await waitFor(() => proxied(stack) === 1);
    await admin.patch(`/api/admin/users/${bob.userId}`, { disabled: true });
    expect(await screen.closeCode()).toBe(4401);
    await new Promise((r) => setTimeout(r, 400));
    expect(screen.texts).toEqual([]);
    expect(stack.sim.requests.filter((r) => r.path.endsWith('/vncwebsocket'))).toEqual([]);
  });

  const endings: [string, number, boolean, (admin: Client, bob: Client, id: string) => Promise<unknown>][] = [
    ['disable', 4401, true, (a, b) => a.patch(`/api/admin/users/${b.userId}`, { disabled: true })],
    ['password reset', 4401, true, (a, b) => a.post(`/api/admin/users/${b.userId}/reset-password`)],
    ['logout', 4401, true, (_a, b) => b.post('/api/logout')],
    ['delete', 4410, false, (a, _b, id) => a.delete(`/api/vms/${id}`, { confirmName: 'web' })],
  ];
  it.each(endings)('WS4 closes within a second on %s', async (_name, code, loggedOut, act) => {
    const { stack, admin, bob, id } = await setup();
    const screen = await (await openScreen(stack, bob, id)).handshake();
    const cookie = bob.cookie;
    await act(admin, bob, id);
    expect(await screen.closeCode()).toBe(code);
    bob.cookie = cookie;
    expect((await bob.get('/api/me')).status).toBe(loggedOut ? 401 : 200);
  });

  it('WS4 changes to other accounts leave the screen open', async () => {
    const { stack, admin, bob, id } = await setup();
    const screen = await (await openScreen(stack, bob, id)).handshake();
    const carol = await stack.user(admin, 'carol');
    await admin.patch(`/api/admin/users/${carol.userId}`, { role: 'admin' });
    await admin.patch(`/api/admin/users/${carol.userId}`, { disabled: true });
    await admin.post('/api/logout');
    screen.requestUpdate(0);
    await screen.frame();
    expect(screen.closed).toBeUndefined();
  });

  it('the regular re-check closes a screen whose session vanished', async () => {
    const { stack, bob, id } = await setup({ timing: { consoleRecheckMs: 50 } });
    const screen = await (await openScreen(stack, bob, id)).handshake();
    stack.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(bob.userId);
    expect(await screen.closeCode()).toBe(4401);
  });

  it("a session that now belongs to someone else does not keep a screen open", async () => {
    const { stack, admin, bob, id } = await setup({ timing: { consoleRecheckMs: 50 } });
    const screen = await (await openScreen(stack, bob, id)).handshake();
    stack.db.prepare('UPDATE sessions SET user_id = ? WHERE user_id = ?').run(admin.userId, bob.userId);
    expect(await screen.closeCode()).toBe(4401);
  });

  it('never reuses the number of an ended session', async () => {
    const { stack, bob } = await setup();
    const newest = () => (stack.db.prepare('SELECT max(id) AS id FROM sessions').get() as { id: number }).id;
    const before = newest();
    stack.db.prepare('DELETE FROM sessions WHERE id = ?').run(before);
    await stack.client().login('bob', bob.password);
    expect(newest()).toBeGreaterThan(before);
  });

  it('WS5 a browser that stops reading does not make the console buffer without limit', async () => {
    const { stack, bob, id } = await setup();
    const screen = await (await openScreen(stack, bob, id)).handshake();
    screen.ws.pause();
    for (let i = 0; i < 40; i++) screen.requestUpdate(0); // 40 full screens are about 40 MB
    // Wait for data to pile up, however busy this computer is; then give it time to grow too far.
    await waitFor(() => stack.app.stats.maxBuffered > 256 * 1024);
    await new Promise((r) => setTimeout(r, 500));
    expect(stack.app.stats.maxBuffered).toBeLessThan(2 * 1024 * 1024);
    screen.ws.resume();
    for (let i = 0; i < 40; i++) await screen.frame();
    expect(screen.closed).toBeUndefined();
  });

  it('WS6 ends an idle screen and limits how long one stays open', async () => {
    const idle = await setup({ config: { consoleIdleMs: 200 } });
    const first = await (await openScreen(idle.stack, idle.bob, idle.id)).ready();
    expect(await first.closeCode()).toBe(4408);

    const long = await setup({ config: { consoleMaxMs: 300, consoleIdleMs: 250 } });
    const second = await (await openScreen(long.stack, long.bob, long.id)).handshake();
    const typing = setInterval(() => second.ws.readyState === 1 && second.send([5, 0, 0, 1, 0, 1]), 50);
    try {
      expect(await second.closeCode()).toBe(4409);
    } finally {
      clearInterval(typing);
    }
  });

  it('a failure on the Proxmox side closes the screen with a reason', async () => {
    const { stack, bob, id } = await setup();
    stack.sim.control.inject({ kind: 'api_down', ms: 60_000 });
    const screen = await openScreen(stack, bob, id);
    expect(await screen.closeCode().catch(() => waitFor(() => screen.closed?.code))).toBe(4500);
  });

  it('closes all screens when the console stops', async () => {
    const { stack, bob, id } = await setup();
    const screen = await (await openScreen(stack, bob, id)).handshake();
    await stack.app.close();
    expect(await screen.closeCode()).toBe(1001);
  });
});
