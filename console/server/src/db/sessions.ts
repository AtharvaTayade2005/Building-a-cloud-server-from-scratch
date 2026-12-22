import { createHash } from 'node:crypto';
import type { Database } from './open.js';

export interface SessionRow {
  id: number;
  token_hash: Buffer;
  user_id: number;
  created_at: number;
  last_seen_at: number;
  expires_at: number;
}

/** Only hashes of cookies and tickets are stored, so a stolen database file holds nothing usable. */
export const tokenHash = (token: string) => createHash('sha256').update(token).digest();

export const findSession = (db: Database, token: string) =>
  db.prepare<[Buffer], SessionRow>('SELECT * FROM sessions WHERE token_hash = ?').get(tokenHash(token));
export const getSession = (db: Database, id: number) => db.prepare<[number], SessionRow>('SELECT * FROM sessions WHERE id = ?').get(id);

export function insertSession(db: Database, token: string, userId: number, now: number, expiresAt: number): void {
  db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?)').run(
    tokenHash(token), userId, now, now, expiresAt,
  );
}

export const touchSession = (db: Database, id: number, now: number) =>
  void db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?').run(now, id);
export const deleteSession = (db: Database, id: number) => void db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
export const deleteUserSessions = (db: Database, userId: number) => void db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
export const deleteExpiredSessions = (db: Database, now: number) => void db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
