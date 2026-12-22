import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import type { Me } from '../api-types.js';
import { addAudit } from '../db/audit.js';
import { getUser, limitsOf, type UserRow } from '../db/users.js';
import { usageOf } from '../db/vms.js';
import { empty, parse, route, type RouteDeps } from './route.js';

const loginBody = z.strictObject({ username: z.string().min(1).max(64), password: z.string().min(1).max(256) });
const passwordBody = z.strictObject({ currentPassword: z.string().min(1).max(256), newPassword: z.string().min(1).max(256) });

export function authRoutes(deps: RouteDeps): void {
  const { ctx, auth, cookie } = deps;
  const me = (u: UserRow): Me => ({
    username: u.username,
    role: u.role,
    mustChangePassword: u.must_change_password === 1,
    limits: limitsOf(u),
    usage: usageOf(ctx.db, u.id),
  });
  const cookieOptions = { path: '/', httpOnly: true, sameSite: 'strict' as const, secure: cookie.secure };
  const setCookie = (reply: FastifyReply, value: string) =>
    reply.setCookie(cookie.name, value, { ...cookieOptions, maxAge: Math.floor(ctx.config.sessionMaxMs / 1000) });

  route(deps, { method: 'POST', url: '/api/login', access: 'public' }, async (req, reply) => {
    const body = parse(loginBody, req.body);
    const result = await auth.login({ ...body, address: req.ip });
    setCookie(reply, result.cookie);
    return me(getUser(ctx.db, result.user.id) as UserRow);
  });

  route(deps, { method: 'POST', url: '/api/logout', access: 'user', temporaryPasswordOk: true }, (req, reply, { user, session }) => {
    parse(empty, req.body);
    auth.logout(session.id);
    addAudit(ctx.db, { at: ctx.now(), actorId: user.id, actorName: user.username, action: 'logout', result: 'ok', address: req.ip });
    reply.clearCookie(cookie.name, cookieOptions).code(204).send();
  });

  route(deps, { method: 'GET', url: '/api/me', access: 'user', temporaryPasswordOk: true }, (_req, _reply, { user }) => me(user));

  route(deps, { method: 'POST', url: '/api/me/password', access: 'user', temporaryPasswordOk: true }, async (req, reply, { user, session }) => {
    const body = parse(passwordBody, req.body);
    setCookie(reply, await auth.changePassword(user, session, body.currentPassword, body.newPassword, req.ip));
    return reply.code(204).send();
  });
}
