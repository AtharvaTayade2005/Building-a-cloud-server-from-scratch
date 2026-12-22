// The further things that can be done with one VM. Every route gets the VM from loadVmFor, which checks ownership.
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { UserRow } from '../db/users.js';
import { getVm, type VmRow } from '../db/vms.js';
import { loadVmFor, type Need } from '../services/access.js';
import { liveOf, metricsOf, tasksOf } from '../services/vm-live.js';
import { empty, parse, route, type RouteDeps } from './route.js';

const metricsQuery = z.strictObject({ range: z.enum(['hour', 'day', 'week', 'month']).default('hour') });
const sizeBody = z.strictObject({ size: z.enum(['small', 'medium', 'large']) });
const bootBody = z.strictObject({ enabled: z.boolean() });
const notesBody = z
  .strictObject({
    notes: z.string().max(2000).regex(/^(?:[^\p{C}]|[\n\r\t])*$/u).optional(),
    tags: z.array(z.string().regex(/^[a-z0-9][a-z0-9_-]{0,23}$/)).max(10).optional(),
  })
  .refine((v) => v.notes !== undefined || v.tags !== undefined, { path: ['notes'] });

export function vmFeatureRoutes(deps: RouteDeps): void {
  const { ctx, vms, actions } = deps;
  const load = (req: FastifyRequest, user: UserRow, need: Need): VmRow => loadVmFor(ctx.db, user, (req.params as { id: string }).id, need);
  const dto = (vm: VmRow, user: UserRow) => vms.dto(getVm(ctx.db, vm.id) as VmRow, user);

  /** A POST that records a job and answers 202 with the VM. */
  const job = <T extends z.ZodType>(name: string, body: T, submit: (user: UserRow, vm: VmRow, input: z.infer<T>, address: string) => unknown) =>
    route(deps, { method: 'POST', url: `/api/vms/:id/${name}`, access: 'user' }, async (req, reply, { user }) => {
      const vm = load(req, user, 'control');
      await submit(user, vm, parse(body, req.body), req.ip);
      reply.code(202);
      return dto(vm, user);
    });

  for (const kind of ['reboot', 'reset', 'pause', 'resume'] as const) {
    job(kind, empty, (user, vm, _input, address) => actions.power(user, vm, kind, address));
  }
  job('size', sizeBody, (user, vm, input, address) => actions.changeSize(user, vm, input.size, address));
  job('start-at-boot', bootBody, (user, vm, input, address) => actions.setStartAtBoot(user, vm, input.enabled, address));

  /** A GET that asks Proxmox about the VM as it is now. */
  const read = (name: string, answer: (vm: VmRow, req: FastifyRequest) => Promise<unknown>) =>
    route(deps, { method: 'GET', url: `/api/vms/:id/${name}`, access: 'user' }, (req, _reply, { user }) => answer(load(req, user, 'view'), req));

  read('live', (vm) => liveOf(ctx, vm));
  read('metrics', async (vm, req) => ({ items: await metricsOf(ctx, vm, parse(metricsQuery, req.query).range) }));
  read('tasks', async (vm) => ({ items: await tasksOf(ctx, vm) }));

  route(deps, { method: 'PATCH', url: '/api/vms/:id', access: 'user' }, (req, _reply, { user }) => {
    const vm = load(req, user, 'control');
    return vms.dto(actions.setNotes(user, vm, parse(notesBody, req.body), req.ip), user);
  });
}
