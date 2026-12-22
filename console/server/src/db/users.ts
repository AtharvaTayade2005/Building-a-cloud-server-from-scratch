import type { Limits, Role } from '../api-types.js';
import type { Database } from './open.js';

export interface UserRow {
  id: number;
  username: string;
  password_hash: string;
  role: Role;
  disabled: number;
  must_change_password: number;
  max_vms: number;
  max_cores: number;
  max_memory_mb: number;
  max_disk_gb: number;
  max_snapshots: number;
  max_backups: number;
  created_at: number;
}

export const getUser = (db: Database, id: number) => db.prepare<[number], UserRow>('SELECT * FROM users WHERE id = ?').get(id);
export const findUser = (db: Database, username: string) =>
  db.prepare<[string], UserRow>('SELECT * FROM users WHERE username = ?').get(username);
export const listUsers = (db: Database) => db.prepare<[], UserRow>('SELECT * FROM users ORDER BY username').all();
export const countUsers = (db: Database) => (db.prepare('SELECT count(*) AS n FROM users').get() as { n: number }).n;

export function insertUser(db: Database, u: { username: string; passwordHash: string; role: Role; limits: Limits; now: number }): number {
  const r = db
    .prepare(
      `INSERT INTO users (username, password_hash, role, max_vms, max_cores, max_memory_mb, max_disk_gb, max_snapshots,
         max_backups, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(u.username, u.passwordHash, u.role, u.limits.vms, u.limits.cores, u.limits.memoryMb, u.limits.diskGb, u.limits.snapshots, u.limits.backups, u.now);
  return Number(r.lastInsertRowid);
}

export const limitsOf = (u: UserRow): Limits => ({
  vms: u.max_vms, cores: u.max_cores, memoryMb: u.max_memory_mb, diskGb: u.max_disk_gb, snapshots: u.max_snapshots, backups: u.max_backups,
});
