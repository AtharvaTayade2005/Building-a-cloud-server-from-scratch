// The console's own list of backups. The archive is found in Proxmox by a random ID in its notes, never by the VM
// number alone, because numbers are reused. A row counts towards the owner's limit in every state.
import type { Backup } from '../api-types.js';
import type { Database } from './open.js';

export interface BackupRow {
  id: number;
  public_id: string;
  vm_id: number;
  storage: string;
  volid: string | null;
  label: string;
  /** What the VM's disks added up to when it was made. */
  disk_gb: number;
  /** JSON array of disk names. */
  disks: string;
  size_bytes: number | null;
  state: Backup['state'];
  created_at: number;
}

export const listBackupRows = (db: Database, vmId: number) =>
  db.prepare<[number], BackupRow>('SELECT * FROM backups WHERE vm_id = ? ORDER BY created_at DESC, id DESC').all(vmId);

/** Always by both IDs, so another VM's backup can never be named. */
export const findBackup = (db: Database, publicId: string, vmId: number) =>
  db.prepare<[string, number], BackupRow>('SELECT * FROM backups WHERE public_id = ? AND vm_id = ?').get(publicId, vmId);

export const countBackups = (db: Database, vmId: number) =>
  (db.prepare('SELECT count(*) AS n FROM backups WHERE vm_id = ?').get(vmId) as { n: number }).n;

export function insertBackup(db: Database, b: Omit<BackupRow, 'id' | 'state' | 'volid' | 'size_bytes'>): void {
  db.prepare(
    `INSERT INTO backups (public_id, vm_id, storage, label, disk_gb, disks, state, created_at)
     VALUES (@public_id, @vm_id, @storage, @label, @disk_gb, @disks, 'working', @created_at)`,
  ).run(b);
}

export const setBackupState = (db: Database, id: number, state: Backup['state']) =>
  void db.prepare('UPDATE backups SET state = ? WHERE id = ?').run(state, id);

export const setBackupReady = (db: Database, id: number, volid: string, sizeBytes: number) =>
  void db.prepare("UPDATE backups SET state = 'ready', volid = ?, size_bytes = ? WHERE id = ?").run(volid, sizeBytes, id);

export const deleteBackupRow = (db: Database, id: number) => void db.prepare('DELETE FROM backups WHERE id = ?').run(id);

export const backupDto = (b: BackupRow, missing: boolean): Backup => ({
  id: b.public_id, label: b.label, createdAt: b.created_at, diskGb: b.disk_gb, state: b.state, sizeBytes: b.size_bytes, missing,
});
