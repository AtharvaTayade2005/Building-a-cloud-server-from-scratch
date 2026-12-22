import type { JobKind, JobStatus, SizeId, VmState } from '../api-types.js';
import type { JobStep } from '../errors.js';
import type { Database } from './open.js';

export interface JobOptions {
  ciUser?: string;
  sshKeys?: string;
  stopMode?: 'shutdown' | 'force';
  /** The clone request has already been sent a second time. */
  resent?: boolean;
  /** Delete, administrators only: do not remove the backups; they stay in the storage. */
  leaveBackups?: boolean;
  /** Delete only: what the VM was before, in case it has to be given back. */
  previousState?: VmState;
  /** change_size */
  size?: SizeId;
  /** start_at_boot */
  onboot?: boolean;
  /** disk_add, disk_grow, disk_remove: the slot, for example "scsi1". */
  disk?: string;
  /** disk_add: the size; disk_grow: the new total. */
  sizeGb?: number;
  /** The volume being removed or restored from, as Proxmox names it. */
  volid?: string;
  /** The console's ID of the snapshot or backup. */
  itemId?: string;
  /** restore: the disks the VM had before, to tell afterwards whether it is still whole. */
  disks?: string[];
  /** backup_create: the rights were there, so a request may have been sent since. */
  checked?: boolean;
  /** How often runTask has sent the request. */
  sends?: number;
}

export interface JobRow {
  id: number;
  vm_id: number;
  requested_by: number;
  kind: JobKind;
  status: JobStatus;
  step: JobStep;
  percent: number | null;
  submitted_at: number | null;
  upid: string | null;
  node: string | null;
  baseline_upids: string | null;
  secret: Buffer | null;
  options: string;
  failed_step: string | null;
  error_code: string | null;
  error_detail: string | null;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
}

/** The columns a running job may change between steps. */
export type JobPatch = Partial<
  Pick<JobRow, 'step' | 'percent' | 'submitted_at' | 'upid' | 'node' | 'baseline_upids' | 'options' | 'failed_step' | 'error_code' | 'error_detail'>
>;

export const getJob = (db: Database, id: number) => db.prepare<[number], JobRow>('SELECT * FROM jobs WHERE id = ?').get(id);
export const activeJob = (db: Database, vmId: number) =>
  db.prepare<[number], JobRow>("SELECT * FROM jobs WHERE vm_id = ? AND status IN ('queued','running')").get(vmId);
export const latestJob = (db: Database, vmId: number) =>
  db.prepare<[number], JobRow>('SELECT * FROM jobs WHERE vm_id = ? ORDER BY id DESC LIMIT 1').get(vmId);
export const runningJobs = (db: Database) => db.prepare<[], JobRow>("SELECT * FROM jobs WHERE status = 'running' ORDER BY id").all();
export const queuedJobs = (db: Database) => db.prepare<[], JobRow>("SELECT * FROM jobs WHERE status = 'queued' ORDER BY id").all();

export function insertJob(
  db: Database,
  j: { vmId: number; requestedBy: number; kind: JobKind; step: JobStep; secret?: Buffer | null; options?: JobOptions; now: number },
): number {
  const r = db
    .prepare("INSERT INTO jobs (vm_id, requested_by, kind, status, step, secret, options, created_at) VALUES (?, ?, ?, 'queued', ?, ?, ?, ?)")
    .run(j.vmId, j.requestedBy, j.kind, j.step, j.secret ?? null, JSON.stringify(j.options ?? {}), j.now);
  return Number(r.lastInsertRowid);
}

export const claimJob = (db: Database, id: number, now: number) =>
  db.prepare("UPDATE jobs SET status = 'running', started_at = ? WHERE id = ? AND status = 'queued'").run(now, id).changes === 1;

/** Saves progress, but only if the job is still running at the step we think it is. */
export function updateJob(db: Database, job: JobRow, patch: JobPatch): boolean {
  const keys = Object.keys(patch) as (keyof JobPatch)[];
  if (keys.length === 0) return true;
  const sql = `UPDATE jobs SET ${keys.map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id AND step = @currentStep AND status = 'running'`;
  const changed = db.prepare(sql).run({ ...patch, id: job.id, currentStep: job.step }).changes === 1;
  if (changed) Object.assign(job, patch);
  return changed;
}

/** Ends a job. The stored password is always erased here. */
export function finishJob(db: Database, id: number, status: 'succeeded' | 'failed' | 'cancelled', now: number): void {
  db.prepare('UPDATE jobs SET status = ?, finished_at = ?, secret = NULL, upid = NULL, percent = NULL WHERE id = ?').run(status, now, id);
}

/** 1 for the create job that will be taken next. */
export const queuePosition = (db: Database, id: number) =>
  (db.prepare("SELECT count(*) AS n FROM jobs WHERE kind = 'create' AND status = 'queued' AND id <= ?").get(id) as { n: number }).n;

export function createCounts(db: Database): { running: number; queued: number } {
  return db
    .prepare<[], { running: number; queued: number }>(
      `SELECT count(*) FILTER (WHERE status = 'running') AS running, count(*) FILTER (WHERE status = 'queued') AS queued
       FROM jobs WHERE kind = 'create'`,
    )
    .get() as { running: number; queued: number };
}

export const getSetting = (db: Database, key: string) =>
  (db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value;
export const setSetting = (db: Database, key: string, value: string) =>
  void db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, value);
