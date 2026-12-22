// The VM screen: GET /api/vms/:id/console upgraded to a WebSocket. Everything is checked again here, and
// the console opens the Proxmox side itself, so the browser never holds a token or a Proxmox ticket.
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import WebSocket, { WebSocketServer } from 'ws';
import type { Context } from '../context.js';
import { addAudit } from '../db/audit.js';
import type { SessionRow } from '../db/sessions.js';
import { consumeTicket } from '../db/tickets.js';
import { getUser, type UserRow } from '../db/users.js';
import { getVm, type VmRow } from '../db/vms.js';
import { AppError } from '../errors.js';
import { assertManaged } from '../proxmox/guard.js';
import { originAllowed } from '../security/http-guards.js';
import { loadVmFor } from '../services/access.js';
import type { AuthService } from '../services/auth.js';
import { CLOSE, MAX_SCREENS } from './hub.js';
import { relay } from './relay.js';

const STATUS_TEXT: Record<number, string> = { 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 409: 'Conflict', 429: 'Too Many Requests' };

export interface UpgradeDeps {
  ctx: Context;
  auth: AuthService;
  cookieOf(req: IncomingMessage): string | undefined;
  /** For tests: the most screen data ever waiting to be sent to a browser. */
  stats: { maxBuffered: number };
}

export function attachUpgrade(server: Server, deps: UpgradeDeps): { destroyAll(): void } {
  const { ctx, auth, stats } = deps;
  const sockets = new Set<Duplex>();
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 64 * 1024,
    perMessageDeflate: false,
    handleProtocols: () => 'console.v1',
  });

  /** The same rule as for web requests: trust the proxy's header only when told there is a proxy. */
  const addressOf = (req: IncomingMessage) => {
    const forwarded = ctx.config.trustProxy ? String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1)?.trim() : '';
    return forwarded || req.socket.remoteAddress;
  };

  /** All checks, in order, with no await between them and the registration of the screen. */
  function admit(req: IncomingMessage): { user: UserRow; session: SessionRow; vm: VmRow } {
    const path = /^\/api\/vms\/([A-Za-z0-9_-]{1,64})\/console$/.exec(req.url ?? '');
    if (!path) throw new AppError(403, 'NOT_FOUND');
    if (!originAllowed(req.headers.origin, ctx.config.publicUrl)) throw new AppError(403, 'BAD_ORIGIN');
    const found = auth.resolveSession(deps.cookieOf(req));
    if (!found) throw new AppError(401, 'NOT_LOGGED_IN');
    const { user, session } = found;
    if (user.must_change_password) throw new AppError(403, 'PASSWORD_CHANGE_REQUIRED');
    const vm = loadVmFor(ctx.db, user, path[1] as string, 'screen');
    // The ticket travels as a "subprotocol", not in the address, so it does not end up in proxy logs.
    const offered = (req.headers['sec-websocket-protocol'] ?? '').split(',').map((p) => p.trim());
    const ticket = offered.find((p) => p.startsWith('ticket.'))?.slice('ticket.'.length);
    const owner = { userId: user.id, sessionId: session.id, vmId: vm.id };
    if (!offered.includes('console.v1') || !ticket || !consumeTicket(ctx.db, ticket, owner, ctx.now())) {
      throw new AppError(403, 'NOT_LOGGED_IN');
    }
    if (ctx.hub.countFor(user.id) >= MAX_SCREENS) throw new AppError(429, 'TOO_MANY_SCREENS');
    if (vm.state !== 'running') throw new AppError(409, 'WRONG_STATE');
    return { user, session, vm };
  }

  function open(browser: WebSocket, req: IncomingMessage, user: UserRow, session: SessionRow, vm: VmRow): void {
    let upstream: WebSocket | undefined;
    let stopTimers: (() => void) | undefined;
    let closed = false;

    const end = (code: number, reason: string) => {
      if (closed) return;
      closed = true;
      unregister();
      stopTimers?.();
      // A paused socket would never see the other side's reply to "close".
      browser.resume();
      browser.close(code, reason);
      if (upstream?.readyState === WebSocket.OPEN) {
        upstream.resume();
        upstream.close();
      } else upstream?.terminate();
    };
    const unregister = ctx.hub.register({ userId: user.id, sessionId: session.id, vmId: vm.id, close: end });
    browser.on('close', () => end(1000, ''));
    browser.on('error', () => browser.terminate());

    const allowed = () => {
      const u = getUser(ctx.db, user.id);
      const v = getVm(ctx.db, vm.id);
      return auth.stillValid(session.id, user.id) && !!u && !u.disabled && v?.owner_id === user.id && v.state === 'running';
    };

    const connect = async () => {
      // Proxmox drops the screen port after 10 s, so it is only asked for now, not when the ticket was made.
      const managed = await assertManaged(ctx, vm.id);
      if (closed) return;
      if (managed.status !== 'running') return end(...CLOSE.vmStopped);
      const proxy = await ctx.client.vncProxy(managed);
      if (closed) return;
      // The guard runs again because time has passed since the last check.
      const again = await assertManaged(ctx, vm.id);
      if (closed) return;
      upstream = ctx.client.openVncSocket(again, proxy);
      upstream.on('error', (err) => {
        ctx.log(`screen: ${err.message}`);
        end(...CLOSE.proxmox);
      });
      upstream.on('close', () => end(...CLOSE.vmStopped));
      upstream.on('open', () => {
        if (closed || !allowed()) return end(...CLOSE.accessWithdrawn);
        // The one-time VNC password is all the browser needs to know.
        browser.send(JSON.stringify({ type: 'ready', password: proxy.password }));
        stopTimers = relay(browser, upstream as WebSocket, {
          idleMs: ctx.config.consoleIdleMs,
          maxMs: ctx.config.consoleMaxMs,
          pingMs: 30_000,
          recheckMs: ctx.config.timing.consoleRecheckMs,
          stillAllowed: allowed,
          onActivity: () => auth.keepAlive(session.id, user.id),
          end,
          onBuffered: (n) => (stats.maxBuffered = Math.max(stats.maxBuffered, n)),
        });
        addAudit(ctx.db, {
          at: ctx.now(), actorId: user.id, actorName: user.username, action: 'vm.screen', targetType: 'vm',
          targetId: vm.public_id, targetOwnerId: vm.owner_id, result: 'ok', address: addressOf(req), detail: vm.name,
        });
      });
    };
    connect().catch((err: unknown) => {
      if (closed) return;
      ctx.log(`screen: ${err instanceof Error ? err.message : 'failed'}`);
      end(...CLOSE.proxmox);
    });
  }

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    const refuse = (status: number) => {
      ctx.log(`GET ${(req.url ?? '').split('?')[0]} ${status} (screen refused)`);
      socket.end(`HTTP/1.1 ${status} ${STATUS_TEXT[status] ?? 'Error'}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`, () => socket.destroy());
    };
    let admitted: ReturnType<typeof admit>;
    try {
      admitted = admit(req);
    } catch (err) {
      if (!(err instanceof AppError)) ctx.log(`screen: ${err instanceof Error ? err.message : 'failed'}`);
      return refuse(err instanceof AppError ? err.status : 500);
    }
    wss.handleUpgrade(req, socket, head, (ws) => open(ws, req, admitted.user, admitted.session, admitted.vm));
  });

  return {
    destroyAll: () => {
      for (const s of sockets) s.destroy();
    },
  };
}
