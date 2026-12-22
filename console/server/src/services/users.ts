// What administrators can do with accounts.
import { randomBytes } from 'node:crypto';
import type { AdminUser, CreatedUser, Limits, Role } from '../api-types.js';
import type { Context } from '../context.js';
import { addAudit } from '../db/audit.js';
import { finishJob } from '../db/jobs.js';
import { deleteUserSessions } from '../db/sessions.js';
import { deleteUserTickets } from '../db/tickets.js';
import { findUser, getUser, insertUser, limitsOf, listUsers, type UserRow } from '../db/users.js';
import { setVmState, usageOf } from '../db/vms.js';
import { AppError } from '../errors.js';
import { hashPassword } from '../security/passwords.js';

export interface Actor {
  user: UserRow;
  address: string;
}

const temporaryPassword = () => randomBytes(12).toString('base64url');

export class UserService {
  constructor(private readonly ctx: Context) {}

  private dto(u: UserRow): AdminUser {
    return {
      id: u.id,
      username: u.username,
      role: u.role,
      disabled: u.disabled === 1,
      mustChangePassword: u.must_change_password === 1,
      limits: limitsOf(u),
      usage: usageOf(this.ctx.db, u.id),
      createdAt: u.created_at,
    };
  }

  list(): AdminUser[] {
    return listUsers(this.ctx.db).map((u) => this.dto(u));
  }

  /** Re-checked inside each transaction: the actor may have lost their rights while we were waiting. */
  private requireAdmin(actor: Actor): void {
    const fresh = getUser(this.ctx.db, actor.user.id);
    if (!fresh || fresh.disabled || fresh.role !== 'admin') throw new AppError(403, 'ADMIN_ONLY');
  }

  private target(id: number): UserRow {
    const u = getUser(this.ctx.db, id);
    if (!u) throw new AppError(404, 'USER_NOT_FOUND');
    return u;
  }

  private requireOtherAdmin(target: UserRow): void {
    if (target.role !== 'admin' || target.disabled) return;
    const others = this.ctx.db.prepare("SELECT count(*) AS n FROM users WHERE role = 'admin' AND disabled = 0 AND id != ?").get(target.id) as {
      n: number;
    };
    if (others.n === 0) throw new AppError(409, 'LAST_ADMIN');
  }

  private audit(actor: Actor, action: string, target: UserRow, detail?: string): void {
    addAudit(this.ctx.db, {
      at: this.ctx.now(), actorId: actor.user.id, actorName: actor.user.username, action, targetType: 'user',
      targetId: target.username, targetOwnerId: target.id, result: 'ok', address: actor.address, detail,
    });
  }

  async create(actor: Actor, input: { username: string; role: Role; limits?: Limits }): Promise<CreatedUser> {
    const { db, config, now } = this.ctx;
    const password = temporaryPassword();
    const passwordHash = await hashPassword(password);
    const id = db
      .transaction(() => {
        this.requireAdmin(actor);
        if (findUser(db, input.username)) throw new AppError(409, 'NAME_TAKEN');
        const newId = insertUser(db, {
          username: input.username, passwordHash, role: input.role, limits: input.limits ?? config.defaultLimits, now: now(),
        });
        this.audit(actor, 'user.create', getUser(db, newId) as UserRow, input.role);
        return newId;
      })
      .immediate();
    return { user: this.dto(this.target(id)), temporaryPassword: password };
  }

  setDisabled(actor: Actor, id: number, disabled: boolean): AdminUser {
    const { db, hub, now } = this.ctx;
    db.transaction(() => {
      this.requireAdmin(actor);
      const target = this.target(id);
      if (disabled) this.requireOtherAdmin(target);
      db.prepare('UPDATE users SET disabled = ? WHERE id = ?').run(disabled ? 1 : 0, id);
      if (disabled) {
        deleteUserSessions(db, id);
        deleteUserTickets(db, id);
        // Creations still waiting in the queue are cancelled; nothing exists for them yet.
        const queued = db
          .prepare<[number], { id: number; vm_id: number }>(
            `SELECT j.id, j.vm_id FROM jobs j JOIN vms v ON v.id = j.vm_id
             WHERE v.owner_id = ? AND j.kind = 'create' AND j.status = 'queued'`,
          )
          .all(id);
        for (const job of queued) {
          finishJob(db, job.id, 'cancelled', now());
          setVmState(db, job.vm_id, 'deleted', now());
        }
      }
      this.audit(actor, disabled ? 'user.disable' : 'user.enable', target);
    }).immediate();
    if (disabled) hub.closeByUser(id);
    return this.dto(this.target(id));
  }

  setRole(actor: Actor, id: number, role: Role): AdminUser {
    const { db } = this.ctx;
    db.transaction(() => {
      this.requireAdmin(actor);
      const target = this.target(id);
      if (role !== 'admin') this.requireOtherAdmin(target);
      db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, id);
      this.audit(actor, 'user.role', target, role);
    }).immediate();
    return this.dto(this.target(id));
  }

  setLimits(actor: Actor, id: number, limits: Limits): AdminUser {
    const { db } = this.ctx;
    db.transaction(() => {
      this.requireAdmin(actor);
      const target = this.target(id);
      db.prepare(
        'UPDATE users SET max_vms = ?, max_cores = ?, max_memory_mb = ?, max_disk_gb = ?, max_snapshots = ?, max_backups = ? WHERE id = ?',
      ).run(limits.vms, limits.cores, limits.memoryMb, limits.diskGb, limits.snapshots, limits.backups, id);
      this.audit(actor, 'user.limits', target, `vms=${limits.vms} cores=${limits.cores} memoryMb=${limits.memoryMb} diskGb=${limits.diskGb} snapshots=${limits.snapshots} backups=${limits.backups}`);
    }).immediate();
    return this.dto(this.target(id));
  }

  /** Returns a one-time password that is shown to the admin once and never stored in readable form. */
  async resetPassword(actor: Actor, id: number): Promise<{ temporaryPassword: string }> {
    const { db, hub } = this.ctx;
    if (id === actor.user.id) throw new AppError(409, 'USE_CHANGE_PASSWORD');
    this.target(id);
    const password = temporaryPassword();
    const hash = await hashPassword(password);
    db.transaction(() => {
      this.requireAdmin(actor);
      const target = this.target(id);
      db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?').run(hash, id);
      deleteUserSessions(db, id);
      deleteUserTickets(db, id);
      this.audit(actor, 'user.reset_password', target);
    }).immediate();
    hub.closeByUser(id);
    return { temporaryPassword: password };
  }
}
