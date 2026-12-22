import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AdminStatus } from '../api-types.js';
import { queryAudit } from '../db/audit.js';
import type { VmRow } from '../db/vms.js';
import { AppError } from '../errors.js';
import { clusterInfo } from '../services/cluster.js';
import type { Actor } from '../services/users.js';
import { empty, pageQuery, parse, route, type Authed, type RouteDeps } from './route.js';

const count = z.number().int().min(0).max(10_000_000);
const limits = z.strictObject({ vms: count, cores: count, memoryMb: count, diskGb: count, snapshots: count, backups: count });
const role = z.enum(['admin', 'user']);
const createUser = z.strictObject({ username: z.string().regex(/^[a-z][a-z0-9_.-]{1,31}$/i), role, limits: limits.optional() });
const patchUser = z.union([z.strictObject({ disabled: z.boolean() }), z.strictObject({ role }), z.strictObject({ limits })]);
const approveBody = z.strictObject({ name: z.string().trim().regex(/^[^\p{C}]{1,60}$/u) });
const auditQuery = z.strictObject({
  ...pageQuery,
  actor: z.string().max(64).optional(),
  action: z.string().max(64).optional(),
  target: z.string().max(64).optional(),
  result: z.enum(['ok', 'denied', 'failed']).optional(),
  from: z.coerce.number().int().min(0).optional(),
  to: z.coerce.number().int().min(0).optional(),
});

function numberParam(req: FastifyRequest, name: string, missing: 'USER_NOT_FOUND' | 'TEMPLATE_NOT_FOUND'): number {
  const value = (req.params as Record<string, string>)[name] ?? '';
  if (!/^\d{1,9}$/.test(value)) throw new AppError(404, missing);
  return Number(value);
}

export function adminRoutes(deps: RouteDeps): void {
  const { ctx, users, templates, vms, monitor } = deps;
  const actor = (req: FastifyRequest, a: Authed): Actor => ({ user: a.user, address: req.ip });
  const userId = (req: FastifyRequest) => numberParam(req, 'id', 'USER_NOT_FOUND');
  const vmid = (req: FastifyRequest) => numberParam(req, 'vmid', 'TEMPLATE_NOT_FOUND');
  const admin = (method: 'GET' | 'POST' | 'PATCH', url: string) => ({ method, url, access: 'admin' as const });

  route(deps, admin('GET', '/api/admin/cluster'), () => clusterInfo(ctx));

  route(deps, admin('GET', '/api/admin/users'), () => ({ items: users.list() }));

  route(deps, admin('POST', '/api/admin/users'), async (req, reply, a) => {
    const created = await users.create(actor(req, a), parse(createUser, req.body));
    reply.code(201);
    return created;
  });

  route(deps, admin('PATCH', '/api/admin/users/:id'), (req, _reply, a) => {
    const body = parse(patchUser, req.body);
    const id = userId(req);
    if ('disabled' in body) return users.setDisabled(actor(req, a), id, body.disabled);
    if ('role' in body) return users.setRole(actor(req, a), id, body.role);
    return users.setLimits(actor(req, a), id, body.limits);
  });

  route(deps, admin('POST', '/api/admin/users/:id/reset-password'), (req, _reply, a) => {
    parse(empty, req.body);
    return users.resetPassword(actor(req, a), userId(req));
  });

  route(deps, admin('GET', '/api/admin/templates'), async () => ({ items: await templates.listAdmin() }));

  route(deps, admin('POST', '/api/admin/templates/:vmid/approve'), (req, _reply, a) =>
    templates.approve(actor(req, a), vmid(req), parse(approveBody, req.body).name),
  );

  route(deps, admin('POST', '/api/admin/templates/:vmid/withdraw'), (req, _reply, a) => {
    parse(empty, req.body);
    templates.withdraw(actor(req, a), vmid(req));
    return { ok: true };
  });

  route(deps, admin('GET', '/api/admin/audit'), (req) => ({ items: queryAudit(ctx.db, parse(auditQuery, req.query)) }));

  route(deps, admin('GET', '/api/admin/status'), (_req, _reply, { user }): AdminStatus => {
    const rows = ctx.db
      .prepare<[], VmRow>(
        `SELECT * FROM vms WHERE state IN ('cleanup_failed','delete_failed')
         OR (state != 'deleted' AND error_code = 'NOT_FOUND_IN_PROXMOX') ORDER BY id`,
      )
      .all();
    return { proxmoxReachable: monitor.reachable, lastContactAt: monitor.lastContactAt, needsAttention: rows.map((v) => vms.dto(v, user)) };
  });
}
