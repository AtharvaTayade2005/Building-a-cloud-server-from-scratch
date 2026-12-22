// Logging in and out, and checking the session cookie on every request.
import { randomBytes } from 'node:crypto';
import type { Context } from '../context.js';
import { addAudit } from '../db/audit.js';
import { deleteSession, deleteUserSessions, findSession, insertSession, touchSession, deleteExpiredSessions, getSession, type SessionRow } from '../db/sessions.js';
import { deleteUserTickets } from '../db/tickets.js';
import { findUser, getUser, type UserRow } from '../db/users.js';
import { AppError } from '../errors.js';
import { addressKey } from '../security/http-guards.js';
import { checkNewPassword, hashPassword, verifyPassword } from '../security/passwords.js';
import { RateLimiter } from '../security/rate-limit.js';

const WINDOW = 15 * 60_000;
const TOUCH_EVERY = 60_000;

export class AuthService {
  /** Few tries per name *from one address*, so a stranger cannot lock the real user out. */
  private readonly byNameAndAddress: RateLimiter;
  /** A much higher limit per name, against guessing spread over many addresses. */
  private readonly byName: RateLimiter;
  private readonly byAddress: RateLimiter;
  private readonly passwordChanges: RateLimiter;

  constructor(private readonly ctx: Context) {
    this.byNameAndAddress = new RateLimiter(10, WINDOW, ctx.now);
    this.byName = new RateLimiter(100, WINDOW, ctx.now);
    this.byAddress = new RateLimiter(30, WINDOW, ctx.now);
    this.passwordChanges = new RateLimiter(10, WINDOW, ctx.now);
  }

  private newSession(userId: number): string {
    const { db, config, now } = this.ctx;
    const token = randomBytes(32).toString('base64url');
    deleteExpiredSessions(db, now());
    insertSession(db, token, userId, now(), now() + config.sessionMaxMs);
    return token;
  }

  async login(input: { username: string; password: string; address: string }): Promise<{ cookie: string; user: UserRow }> {
    const { db, now } = this.ctx;
    const name = input.username.toLowerCase();
    const from = addressKey(input.address);
    const pair = `${name}|${from}`;
    if (this.byNameAndAddress.isBlocked(pair) || this.byName.isBlocked(name) || this.byAddress.isBlocked(from)) {
      throw new AppError(429, 'TOO_MANY_ATTEMPTS');
    }
    // Counted before the slow password check, so parallel guesses cannot slip past the limit.
    this.byNameAndAddress.hit(pair);
    this.byName.hit(name);
    this.byAddress.hit(from);

    const found = findUser(db, input.username);
    const ok = await verifyPassword(input.password, found?.password_hash ?? null);
    const result = db
      .transaction(() => {
        // Read again: the account may have been disabled or reset while the password was being checked.
        const user = found && getUser(db, found.id);
        if (!ok || !user || user.disabled || user.password_hash !== found.password_hash) return null;
        const cookie = this.newSession(user.id);
        addAudit(db, { at: now(), actorId: user.id, actorName: user.username, action: 'login', result: 'ok', address: input.address });
        return { cookie, user };
      })
      .immediate();
    if (!result) {
      // Recorded as about the account, not by it: its owner sees the attempt but not the other person's address.
      addAudit(db, {
        // An unknown name is not recorded: people sometimes type their password into the name field, and
        // this log can never be edited.
        at: now(), actorName: found?.username, action: 'login', targetType: 'user', targetId: found?.username,
        targetOwnerId: found?.id, result: 'denied', address: input.address,
        detail: found ? null : 'unknown user name',
      });
      throw new AppError(401, 'BAD_LOGIN');
    }
    this.byNameAndAddress.reset(pair);
    this.byName.undo(name);
    this.byAddress.undo(from);
    return result;
  }

  resolveSession(cookie: string | undefined): { user: UserRow; session: SessionRow } | null {
    const { db, config, now } = this.ctx;
    if (!cookie) return null;
    const session = findSession(db, cookie);
    if (!session) return null;
    return this.checkSession(session, config.sessionIdleMs, now());
  }

  private checkSession(session: SessionRow, idleMs: number, at: number): { user: UserRow; session: SessionRow } | null {
    const { db } = this.ctx;
    const user = getUser(db, session.user_id);
    if (!user || user.disabled || session.expires_at <= at || at - session.last_seen_at > idleMs) {
      deleteSession(db, session.id);
      return null;
    }
    if (at - session.last_seen_at >= TOUCH_EVERY) touchSession(db, session.id, at);
    return { user, session };
  }

  /** For an open VM screen: is the session still good? Does not count as activity. */
  stillValid(sessionId: number, userId: number): boolean {
    const { db, config, now } = this.ctx;
    const session = getSession(db, sessionId);
    if (!session || session.user_id !== userId) return false;
    const user = getUser(db, session.user_id);
    return !!user && !user.disabled && session.expires_at > now() && now() - session.last_seen_at <= config.sessionIdleMs;
  }

  /** Typing on a VM screen counts as using the session. */
  keepAlive(sessionId: number, userId: number): void {
    const session = getSession(this.ctx.db, sessionId);
    if (session?.user_id === userId && this.ctx.now() - session.last_seen_at >= TOUCH_EVERY) touchSession(this.ctx.db, sessionId, this.ctx.now());
  }

  logout(sessionId: number): void {
    deleteSession(this.ctx.db, sessionId);
    this.ctx.hub.closeBySession(sessionId);
  }

  /** Ends every session and open screen of a user. */
  revokeUserAccess(userId: number, reason: string): void {
    const { db, hub, log } = this.ctx;
    db.transaction(() => {
      deleteUserSessions(db, userId);
      deleteUserTickets(db, userId);
    }).immediate();
    hub.closeByUser(userId);
    log(`access of user ${userId} withdrawn: ${reason}`);
  }

  async changePassword(
    user: UserRow,
    session: SessionRow,
    current: string,
    next: string,
    address: string,
  ): Promise<string> {
    const { db, now, hub } = this.ctx;
    const key = String(user.id);
    if (this.passwordChanges.isBlocked(key)) throw new AppError(429, 'TOO_MANY_ATTEMPTS');
    this.passwordChanges.hit(key);
    if (!(await verifyPassword(current, user.password_hash))) throw new AppError(403, 'WRONG_PASSWORD');
    checkNewPassword(next, user.username);
    // Otherwise a temporary password could be "changed" to itself.
    if (next === current) throw new AppError(400, 'WEAK_PASSWORD', 'The new password must differ from the current one.');
    const hash = await hashPassword(next);
    const cookie = db
      .transaction(() => {
        const fresh = getUser(db, user.id);
        if (!fresh || fresh.disabled || !getSession(db, session.id) || fresh.password_hash !== user.password_hash) {
          throw new AppError(401, 'NOT_LOGGED_IN');
        }
        db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(hash, user.id);
        deleteUserSessions(db, user.id);
        deleteUserTickets(db, user.id);
        addAudit(db, { at: now(), actorId: user.id, actorName: user.username, action: 'password.change', result: 'ok', address });
        return this.newSession(user.id);
      })
      .immediate();
    hub.closeByUser(user.id);
    return cookie;
  }
}
