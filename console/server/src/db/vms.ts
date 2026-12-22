import type { Limits, SizeId, VmState } from '../api-types.js';
import type { Database } from './open.js';

export interface VmRow {
  id: number;
  public_id: string;
  owner_id: number;
  vmid: number;
  name: string;
  template_id: number;
  size: SizeId;
  cores: number;
  memory_mb: number;
  disk_gb: number;
  state: VmState;
  error_code: string | null;
  error_detail: string | null;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
}

/** A VM in one of these states no longer exists, so it uses none of its owner's limit. */
export const GONE = "('deleted','create_failed')";

export const getVm = (db: Database, id: number) => db.prepare<[number], VmRow>('SELECT * FROM vms WHERE id = ?').get(id);
export const findVm = (db: Database, publicId: string) => db.prepare<[string], VmRow>('SELECT * FROM vms WHERE public_id = ?').get(publicId);

/** VMs to show: everything that has not been deleted. */
export const listVisibleVms = (db: Database, ownerId?: number) =>
  ownerId === undefined
    ? db.prepare<[], VmRow>("SELECT * FROM vms WHERE state != 'deleted' ORDER BY created_at DESC, id DESC").all()
    : db.prepare<[number], VmRow>("SELECT * FROM vms WHERE state != 'deleted' AND owner_id = ? ORDER BY created_at DESC, id DESC").all(ownerId);

export function usageOf(db: Database, ownerId: number): Limits {
  return db
    .prepare<[number], Limits>(
      `SELECT count(*) AS vms, coalesce(sum(cores), 0) AS cores, coalesce(sum(memory_mb), 0) AS memoryMb,
              coalesce(sum(disk_gb), 0) AS diskGb FROM vms WHERE owner_id = ? AND state NOT IN ${GONE}`,
    )
    .get(ownerId) as Limits;
}

export const vmidInUse = (db: Database, vmid: number) =>
  db.prepare(`SELECT 1 FROM vms WHERE vmid = ? AND state NOT IN ${GONE}`).get(vmid) !== undefined;

export function insertVm(db: Database, v: Omit<VmRow, 'id' | 'state' | 'error_code' | 'error_detail' | 'updated_at' | 'deleted_at'>): number {
  const r = db
    .prepare(
      `INSERT INTO vms (public_id, owner_id, vmid, name, template_id, size, cores, memory_mb, disk_gb, state, created_at, updated_at)
       VALUES (@public_id, @owner_id, @vmid, @name, @template_id, @size, @cores, @memory_mb, @disk_gb, 'queued', @created_at, @created_at)`,
    )
    .run(v);
  return Number(r.lastInsertRowid);
}

export function setVmState(db: Database, id: number, state: VmState, now: number, error: { code: string; detail?: string } | null = null): void {
  db.prepare('UPDATE vms SET state = ?, error_code = ?, error_detail = ?, updated_at = ?, deleted_at = ? WHERE id = ?').run(
    state, error?.code ?? null, error?.detail ?? null, now, state === 'deleted' ? now : null, id,
  );
}
