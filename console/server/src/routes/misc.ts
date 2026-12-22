import { z } from 'zod';
import { queryAudit } from '../db/audit.js';
import { pageQuery, parse, route, type RouteDeps } from './route.js';

const activityQuery = z.strictObject(pageQuery);

export function miscRoutes(deps: RouteDeps): void {
  const { ctx } = deps;

  // Says only whether the console itself works. Proxmox being away must not restart the container.
  route(deps, { method: 'GET', url: '/healthz', access: 'public' }, (_req, reply) => {
    try {
      ctx.db.prepare('SELECT 1').get();
      return { ok: true };
    } catch {
      reply.code(503);
      return { ok: false };
    }
  });

  route(deps, { method: 'GET', url: '/api/activity', access: 'user' }, (req, _reply, { user }) => ({
    items: queryAudit(ctx.db, { ...parse(activityQuery, req.query), visibleTo: user.id }),
  }));
}
