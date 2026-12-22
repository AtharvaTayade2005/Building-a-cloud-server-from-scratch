import type { Database } from './open.js';
import { tokenHash } from './sessions.js';

export interface TicketOwner {
  userId: number;
  sessionId: number;
  vmId: number;
}

export function insertTicket(db: Database, ticket: string, t: TicketOwner, expiresAt: number, now: number): void {
  db.prepare('DELETE FROM console_tickets WHERE expires_at <= ?').run(now);
  db.prepare('INSERT INTO console_tickets (token_hash, user_id, session_id, vm_id, expires_at) VALUES (?, ?, ?, ?, ?)').run(
    tokenHash(ticket), t.userId, t.sessionId, t.vmId, expiresAt,
  );
}

/** Uses up a ticket. One statement, so two connections cannot both succeed with the same ticket. */
export function consumeTicket(db: Database, ticket: string, t: TicketOwner, now: number): boolean {
  return (
    db
      .prepare(
        `UPDATE console_tickets SET used_at = ? WHERE token_hash = ? AND user_id = ? AND session_id = ? AND vm_id = ?
         AND used_at IS NULL AND expires_at > ?`,
      )
      .run(now, tokenHash(ticket), t.userId, t.sessionId, t.vmId, now).changes === 1
  );
}

export const deleteUserTickets = (db: Database, userId: number) =>
  void db.prepare('DELETE FROM console_tickets WHERE user_id = ?').run(userId);
