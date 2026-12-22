import type { Audit, AuditResult } from '../api-types.js';
import type { Database } from './open.js';

export interface AuditEntry {
  at: number;
  actorId?: number | null;
  actorName?: string | null;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  targetOwnerId?: number | null;
  result: AuditResult;
  address?: string | null;
  detail?: string | null;
}

export function addAudit(db: Database, e: AuditEntry): void {
  db.prepare(
    `INSERT INTO audit_log (at, actor_id, actor_name, action, target_type, target_id, target_owner_id, result, address, detail)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    e.at, e.actorId ?? null, e.actorName ?? null, e.action, e.targetType ?? null, e.targetId ?? null,
    e.targetOwnerId ?? null, e.result, e.address ?? null, e.detail ?? null,
  );
}

export interface AuditFilter {
  before?: number;
  limit: number;
  actor?: string;
  action?: string;
  target?: string;
  result?: AuditResult;
  from?: number;
  to?: number;
  /** Only entries this user made, or about this user's things. Hides other people's addresses. */
  visibleTo?: number;
  targetVm?: string;
}

interface Row {
  id: number;
  at: number;
  actor_id: number | null;
  actor_name: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  result: AuditResult;
  address: string | null;
  detail: string | null;
}

export function queryAudit(db: Database, f: AuditFilter): Audit[] {
  const where: string[] = [];
  const args: (string | number)[] = [];
  const add = (sql: string, ...values: (string | number)[]) => {
    where.push(sql);
    args.push(...values);
  };
  if (f.before !== undefined) add('id < ?', f.before);
  if (f.actor) add('actor_name = ? COLLATE NOCASE', f.actor);
  if (f.action) add('action = ?', f.action);
  if (f.target) add('target_id = ?', f.target);
  if (f.result) add('result = ?', f.result);
  if (f.from !== undefined) add('at >= ?', f.from);
  if (f.to !== undefined) add('at <= ?', f.to);
  if (f.visibleTo !== undefined) add('(actor_id = ? OR target_owner_id = ?)', f.visibleTo, f.visibleTo);
  if (f.targetVm) add("target_type = 'vm' AND target_id = ?", f.targetVm);
  const sql = `SELECT * FROM audit_log ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`;
  const rows = db.prepare<(string | number)[], Row>(sql).all(...args, f.limit);
  return rows.map((r) => ({
    id: r.id,
    at: r.at,
    actor: r.actor_name,
    action: r.action,
    targetType: r.target_type,
    target: r.target_id,
    result: r.result,
    address: f.visibleTo === undefined || r.actor_id === f.visibleTo ? r.address : null,
    detail: r.detail,
  }));
}
