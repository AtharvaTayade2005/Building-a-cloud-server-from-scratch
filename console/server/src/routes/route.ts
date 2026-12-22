// One place that decides who may call a route. Every API route is declared through it.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Context } from '../context.js';
import type { SessionRow } from '../db/sessions.js';
import type { UserRow } from '../db/users.js';
import { AppError } from '../errors.js';
import type { AuthService } from '../services/auth.js';
import type { TemplateService } from '../services/templates.js';
import type { VmActions } from '../services/vm-actions.js';
import type { UserService } from '../services/users.js';
import type { VmService } from '../services/vms.js';

export interface RouteDeps {
  app: FastifyInstance;
  ctx: Context;
  auth: AuthService;
  users: UserService;
  templates: TemplateService;
  vms: VmService;
  actions: VmActions;
  monitor: { reachable: boolean; lastContactAt: number | null };
  cookie: { name: string; secure: boolean };
}

export interface Authed {
  user: UserRow;
  session: SessionRow;
}

export interface RouteOptions {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  url: string;
  access: 'public' | 'user' | 'admin';
  /** Usable while the user still has a temporary password. */
  temporaryPasswordOk?: boolean;
}

type Handler = (req: FastifyRequest, reply: FastifyReply, auth: Authed) => unknown;

export function route(deps: RouteDeps, o: RouteOptions, handler: Handler): void {
  const found = new WeakMap<FastifyRequest, Authed>();
  deps.app.route({
    method: o.method,
    url: o.url,
    // Callback style on purpose: the handler runs in the same tick, so what was checked here is still true.
    preHandler: (req, _reply, done) => {
      if (o.access === 'public') return done();
      const session = deps.auth.resolveSession(req.cookies[deps.cookie.name]);
      if (!session) return done(new AppError(401, 'NOT_LOGGED_IN'));
      if (session.user.must_change_password && !o.temporaryPasswordOk) return done(new AppError(403, 'PASSWORD_CHANGE_REQUIRED'));
      if (o.access === 'admin' && session.user.role !== 'admin') return done(new AppError(403, 'ADMIN_ONLY'));
      found.set(req, session);
      done();
    },
    handler: (req, reply) => handler(req, reply, found.get(req) as Authed),
  });
}

/** Unknown fields are refused, so a request cannot smuggle in extra things like a role or a VM number. */
export function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value ?? {});
  if (result.success) return result.data;
  const fields = result.error.issues.flatMap((i) => (i.code === 'unrecognized_keys' ? i.keys : [i.path.join('.') || 'body']));
  throw new AppError(400, 'INVALID_INPUT', undefined, `Check: ${[...new Set(fields)].join(', ')}`);
}

export const empty = z.strictObject({});
export const pageQuery = {
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
};
