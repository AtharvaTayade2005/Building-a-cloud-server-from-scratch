// Every route that names a VM gets it from loadVmFor, which checks ownership.
import { randomBytes } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { ConsoleTicket, Options } from '../api-types.js';
import { MAX_SCREENS } from '../console/hub.js';
import { queryAudit } from '../db/audit.js';
import { createCounts } from '../db/jobs.js';
import { listTemplates } from '../db/templates.js';
import { insertTicket } from '../db/tickets.js';
import type { UserRow } from '../db/users.js';
import { getVm, listVisibleVms, type VmRow } from '../db/vms.js';
import { AppError } from '../errors.js';
import { RateLimiter } from '../security/rate-limit.js';
import { isSshPublicKey } from '../security/ssh-keys.js';
import { loadVmFor, type Need } from '../services/access.js';
import { SIZES } from '../sizes.js';
import { empty, pageQuery, parse, route, type RouteDeps } from './route.js';

const sshKeys = z
  .string()
  .max(8192)
  .transform((text) => text.split('\n').map((l) => l.trim()).filter(Boolean))
  .refine((lines) => lines.length >= 1 && lines.length <= 5 && lines.every(isSshPublicKey))
  .transform((lines) => lines.join('\n'));

const launchBody = z
  .strictObject({
    name: z.string().regex(/^[a-z]([a-z0-9-]{0,38}[a-z0-9])?$/),
    templateId: z.number().int().positive(),
    size: z.enum(['small', 'medium', 'large']),
    ciUser: z.string().regex(/^[a-z_][a-z0-9_-]{0,31}$/).refine((u) => u !== 'root'),
    password: z.string().regex(/^[^\p{C}]{8,128}$/u).optional(),
    sshKeys: sshKeys.optional(),
    sshKeyIds: z.array(z.number().int().positive()).max(5).optional(),
  })
  .refine((v) => v.password !== undefined || v.sshKeys !== undefined || (v.sshKeyIds?.length ?? 0) > 0, { path: ['password'] });

const listQuery = z.strictObject({ scope: z.enum(['mine', 'all']).default('mine') });
const stopBody = z.strictObject({ mode: z.enum(['shutdown', 'force']) });
const deleteBody = z.strictObject({ confirmName: z.string().max(64), leaveBackups: z.boolean().optional() });
const activityQuery = z.strictObject(pageQuery);

export function vmRoutes(deps: RouteDeps): void {
  const { ctx, vms, monitor } = deps;
  const tickets = new RateLimiter(20, 60_000, ctx.now);
  const load = (req: FastifyRequest, user: UserRow, need: Need): VmRow => loadVmFor(ctx.db, user, (req.params as { id: string }).id, need);
  const fresh = (vm: VmRow, user: UserRow) => vms.dto(getVm(ctx.db, vm.id) as VmRow, user);

  route(deps, { method: 'GET', url: '/api/options', access: 'user' }, (): Options => {
    const counts = createCounts(ctx.db);
    return {
      sizes: Object.values(SIZES),
      templates: listTemplates(ctx.db)
        .filter((t) => t.approved)
        .map((t) => ({ id: t.id, name: t.name, minDiskGb: t.min_disk_gb })),
      createsRunning: counts.running,
      createsQueued: counts.queued,
      proxmoxReachable: monitor.reachable,
      backupsEnabled: ctx.config.pveBackupStorage !== undefined,
    };
  });

  route(deps, { method: 'GET', url: '/api/vms', access: 'user' }, (req, _reply, { user }) => {
    const { scope } = parse(listQuery, req.query);
    if (scope === 'all' && user.role !== 'admin') throw new AppError(403, 'ADMIN_ONLY');
    return { items: listVisibleVms(ctx.db, scope === 'all' ? undefined : user.id).map((v) => vms.dto(v, user)) };
  });

  route(deps, { method: 'POST', url: '/api/vms', access: 'user' }, (req, reply, { user }) => {
    const vm = vms.launch(user, parse(launchBody, req.body), req.ip);
    reply.code(202);
    return vms.dto(vm, user);
  });

  route(deps, { method: 'GET', url: '/api/vms/:id', access: 'user' }, (req, _reply, { user }) => vms.dto(load(req, user, 'view'), user));

  route(deps, { method: 'GET', url: '/api/vms/:id/activity', access: 'user' }, (req, _reply, { user }) => {
    const vm = load(req, user, 'view');
    const q = parse(activityQuery, req.query);
    // An admin sees everything about the VM; the owner sees it without other people's addresses.
    return { items: queryAudit(ctx.db, { ...q, targetVm: vm.public_id, visibleTo: user.role === 'admin' ? undefined : user.id }) };
  });

  route(deps, { method: 'POST', url: '/api/vms/:id/start', access: 'user' }, (req, reply, { user }) => {
    const vm = load(req, user, 'control');
    parse(empty, req.body);
    vms.requestStart(user, vm, req.ip);
    reply.code(202);
    return fresh(vm, user);
  });

  route(deps, { method: 'POST', url: '/api/vms/:id/stop', access: 'user' }, (req, reply, { user }) => {
    const vm = load(req, user, 'control');
    vms.requestStop(user, vm, parse(stopBody, req.body).mode, req.ip);
    reply.code(202);
    return fresh(vm, user);
  });

  route(deps, { method: 'DELETE', url: '/api/vms/:id', access: 'user' }, (req, reply, { user }) => {
    const vm = load(req, user, 'control');
    const { confirmName, leaveBackups = false } = parse(deleteBody, req.body);
    if (confirmName !== vm.name) throw new AppError(400, 'NAME_MISMATCH');
    if (leaveBackups && user.role !== 'admin') throw new AppError(403, 'ADMIN_ONLY');
    reply.code(vms.requestDelete(user, vm, req.ip, leaveBackups) ? 202 : 200);
    return fresh(vm, user);
  });

  route(deps, { method: 'POST', url: '/api/vms/:id/console-ticket', access: 'user' }, (req, reply, { user, session }): ConsoleTicket => {
    const vm = load(req, user, 'screen');
    parse(empty, req.body);
    if (vm.state !== 'running') throw new AppError(409, 'WRONG_STATE');
    // Said here, because a browser cannot read why a WebSocket was refused.
    if (ctx.hub.countFor(user.id) >= MAX_SCREENS) throw new AppError(429, 'TOO_MANY_SCREENS');
    const key = String(user.id);
    if (tickets.isBlocked(key)) throw new AppError(429, 'TOO_MANY_ATTEMPTS');
    tickets.hit(key);
    const ticket = randomBytes(32).toString('base64url');
    const life = ctx.config.timing.consoleTicketMs;
    insertTicket(ctx.db, ticket, { userId: user.id, sessionId: session.id, vmId: vm.id }, ctx.now() + life, ctx.now());
    reply.code(201);
    return { ticket, expiresInSeconds: Math.floor(life / 1000) };
  });
}
