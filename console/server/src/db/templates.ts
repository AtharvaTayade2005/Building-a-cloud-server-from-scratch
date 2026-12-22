import type { Database } from './open.js';

export interface TemplateRow {
  id: number;
  vmid: number;
  name: string;
  approved: number;
  min_disk_gb: number;
  boot_disk: string;
  approved_by: number | null;
  updated_at: number;
}

export const getTemplate = (db: Database, id: number) => db.prepare<[number], TemplateRow>('SELECT * FROM templates WHERE id = ?').get(id);
export const findTemplateByVmid = (db: Database, vmid: number) =>
  db.prepare<[number], TemplateRow>('SELECT * FROM templates WHERE vmid = ?').get(vmid);
export const listTemplates = (db: Database) => db.prepare<[], TemplateRow>('SELECT * FROM templates ORDER BY name').all();

export function approveTemplate(
  db: Database,
  t: { vmid: number; name: string; minDiskGb: number; bootDisk: string; approvedBy: number; now: number },
): void {
  db.prepare(
    `INSERT INTO templates (vmid, name, approved, min_disk_gb, boot_disk, approved_by, updated_at) VALUES (?, ?, 1, ?, ?, ?, ?)
     ON CONFLICT (vmid) DO UPDATE SET name = excluded.name, approved = 1, min_disk_gb = excluded.min_disk_gb,
       boot_disk = excluded.boot_disk, approved_by = excluded.approved_by, updated_at = excluded.updated_at`,
  ).run(t.vmid, t.name, t.minDiskGb, t.bootDisk, t.approvedBy, t.now);
}

export const withdrawTemplate = (db: Database, vmid: number, now: number) =>
  db.prepare('UPDATE templates SET approved = 0, updated_at = ? WHERE vmid = ?').run(now, vmid).changes;
