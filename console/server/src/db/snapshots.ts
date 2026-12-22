// The console's own list of snapshots. A row counts towards the owner's limit in every state, and is removed only
// when Proxmox confirms the snapshot is gone or was never made.
import type { Snapshot } from '../api-types.js';
import type { Database } from './open.js';

export interface SnapshotRow {
  id: number;
  public_id: string;
  vm_id: number;
  /** Its name in Proxmox. */
  pve_name: string;
  label: string;
  /** What the VM's disks added up to when it was taken. */
  disk_gb: number;
  state: Snapshot['state'];
  created_at: number;
}

export const listSnapshotRows = (db: Database, vmId: number) =>
  db.prepare<[number], SnapshotRow>('SELECT * FROM snapshots WHERE vm_id = ? ORDER BY created_at DESC, id DESC').all(vmId);

/** Always by both IDs, so another VM's snapshot can never be named. */
export const findSnapshot = (db: Database, publicId: string, vmId: number) =>
  db.prepare<[string, number], SnapshotRow>('SELECT * FROM snapshots WHERE public_id = ? AND vm_id = ?').get(publicId, vmId);

export const countSnapshots = (db: Database, vmId: number) =>
  (db.prepare('SELECT count(*) AS n FROM snapshots WHERE vm_id = ?').get(vmId) as { n: number }).n;

export function insertSnapshot(db: Database, s: Omit<SnapshotRow, 'id' | 'state'>): void {
  db.prepare(
    `INSERT INTO snapshots (public_id, vm_id, pve_name, label, disk_gb, state, created_at)
     VALUES (@public_id, @vm_id, @pve_name, @label, @disk_gb, 'working', @created_at)`,
  ).run(s);
}

export const setSnapshotState = (db: Database, id: number, state: Snapshot['state']) =>
  void db.prepare('UPDATE snapshots SET state = ? WHERE id = ?').run(state, id);

export const deleteSnapshotRow = (db: Database, id: number) => void db.prepare('DELETE FROM snapshots WHERE id = ?').run(id);

export const snapshotDto = (s: SnapshotRow): Snapshot => ({
  id: s.public_id, label: s.label, createdAt: s.created_at, diskGb: s.disk_gb, state: s.state,
});
