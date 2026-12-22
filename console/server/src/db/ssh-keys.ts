import type { Database } from './open.js';

export interface SshKeyRow {
  id: number;
  user_id: number;
  name: string;
  public_key: string;
  fingerprint: string;
  created_at: number;
}

export const listKeys = (db: Database, userId: number) =>
  db.prepare<[number], SshKeyRow>('SELECT * FROM ssh_keys WHERE user_id = ? ORDER BY name').all(userId);
/** Always with the owner: someone else's key looks like one that does not exist. */
export const findKey = (db: Database, userId: number, id: number) =>
  db.prepare<[number, number], SshKeyRow>('SELECT * FROM ssh_keys WHERE user_id = ? AND id = ?').get(userId, id);
export const keyNameTaken = (db: Database, userId: number, name: string) =>
  db.prepare('SELECT 1 FROM ssh_keys WHERE user_id = ? AND name = ?').get(userId, name) !== undefined;

export function insertKey(db: Database, k: Omit<SshKeyRow, 'id'>): number {
  const r = db
    .prepare(
      `INSERT INTO ssh_keys (user_id, name, public_key, fingerprint, created_at)
       VALUES (@user_id, @name, @public_key, @fingerprint, @created_at)`,
    )
    .run(k);
  return Number(r.lastInsertRowid);
}

export const deleteKey = (db: Database, id: number) => void db.prepare('DELETE FROM ssh_keys WHERE id = ?').run(id);
