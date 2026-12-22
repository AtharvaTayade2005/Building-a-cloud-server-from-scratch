// Backups and restoring. An archive is recognised only by the console's random ID in its notes.
import { addAudit } from '../db/audit.js';
import {
  deleteBackupRow, findBackup, listBackupRows, setBackupReady, setBackupState, type BackupRow,
} from '../db/backups.js';
import type { JobOptions, JobRow } from '../db/jobs.js';
import type { Database } from '../db/open.js';
import { getVm, type VmRow } from '../db/vms.js';
import type { BackupEntry } from '../proxmox/client.js';
import type { ManagedVm } from '../proxmox/guard.js';
import { attachedDisks } from '../proxmox/parse.js';
import { normalise, syncAfterFailure, syncFromConfig } from './config.js';
import { finish } from './outcome.js';
import { guard, realStatus } from './power.js';
import { runTask, TaskStillRunning } from './run-task.js';
import {
  describeError, JobFailure, MINUTE, retry, save, Stopped, Superseded, type JobCtx,
} from './wait-task.js';

export const noteFor = (publicId: string) => `cloud-console-backup:${publicId}`;

const options = (job: JobRow) => JSON.parse(job.options) as JobOptions;
const backupMinutes = (ctx: JobCtx) => ctx.config.backupTimeoutMs / MINUTE;

function backupOf(ctx: JobCtx, job: JobRow): BackupRow {
  const row = findBackup(ctx.db, options(job).itemId as string, job.vm_id);
  if (!row) throw new JobFailure('BACKUP_NOT_FOUND');
  return row;
}

/** The archives in Proxmox that carry this backup's ID. Usually one. */
async function archivesOf(ctx: JobCtx, vm: ManagedVm, row: BackupRow): Promise<BackupEntry[]> {
  return (await ctx.client.listBackups(vm, row.storage)).filter((e) => e.notes.trim() === noteFor(row.public_id));
}

async function lookFor(ctx: JobCtx, job: JobRow, row: BackupRow): Promise<BackupEntry[]> {
  const deadline = ctx.now() + 5 * MINUTE;
  const vm = await guard(ctx, job, deadline);
  return retry(ctx, deadline, () => archivesOf(ctx, vm, row));
}

/**
 * Proxmox leaves out of its list what the token may not touch. Without this check, a right that was taken away
 * would look like "the backup is gone".
 */
async function requireBackupRights(ctx: JobCtx, job: JobRow, storage: string): Promise<void> {
  const deadline = ctx.now() + 5 * MINUTE;
  const { vmid } = await guard(ctx, job, deadline);
  const rights = await retry(ctx, deadline, () => ctx.client.permissions());
  const onVm = rights[`/vms/${vmid}`] ?? rights[`/pool/${ctx.config.pvePool}`] ?? rights['/vms'] ?? {};
  const onStorage = rights[`/storage/${storage}`] ?? rights['/storage'] ?? {};
  // Asked first, because listing a storage that was removed would be retried for minutes.
  const present = (await retry(ctx, deadline, () => ctx.client.listStorages())).some((s) => s.storage === storage);
  if (!present && 'Datastore.AllocateSpace' in onStorage) {
    throw new JobFailure('BACKUP_FAILED', `The storage ${storage} is not there.`);
  }
  if (!('VM.Backup' in onVm) || !('Datastore.AllocateSpace' in onStorage)) {
    throw new JobFailure('MISSING_PERMISSION', `VM.Backup on the VM or Datastore.AllocateSpace on ${storage} is missing.`);
  }
}

/** Removes every archive of one backup. Returns once Proxmox lists none. */
async function removeArchives(ctx: JobCtx, job: JobRow, row: BackupRow): Promise<void> {
  await requireBackupRights(ctx, job, row.storage);
  for (let round = 0; round < 5; round++) {
    await runTask(ctx, job, {
      failure: 'BACKUP_FAILED',
      minutes: 30,
      repeatable: true,
      done: async (vm) => (await archivesOf(ctx, vm, row)).length === 0,
      send: async (vm) => {
        const [entry] = await archivesOf(ctx, vm, row);
        if (!entry) return null;
        await ctx.client.unprotectBackup(vm, entry.volid);
        return ctx.client.deleteBackup(vm, entry.volid);
      },
    });
    if ((await lookFor(ctx, job, row)).length === 0) return;
  }
  throw new JobFailure('BACKUP_FAILED', 'The backup is still there after several attempts.');
}

/** For the administrators: archives that stay in the storage although the console no longer knows them. */
export function noteLeftBehind(ctx: JobCtx, db: Database, vm: VmRow, rows: BackupRow[]): void {
  if (rows.length === 0) return;
  // No owner and no user: only administrators see it.
  addAudit(db, {
    at: ctx.now(), action: 'backup.left_behind', targetType: 'backup', targetId: vm.public_id, result: 'failed',
    detail: `${vm.name}: ${rows.map((r) => r.volid ?? noteFor(r.public_id)).join(', ')}`,
  });
}

/**
 * Before a VM is deleted: the right to remove its backups goes away with it. If the VM is already gone from
 * Proxmox, the console cannot remove them any more, so it writes down what is left for an admin.
 */
export async function removeBackupsOf(ctx: JobCtx, job: JobRow): Promise<void> {
  const vm = getVm(ctx.db, job.vm_id) as VmRow;
  const rows = listBackupRows(ctx.db, vm.id);
  if (rows.length === 0) return;
  if (await retry(ctx, ctx.now() + 5 * MINUTE, () => ctx.client.isVmidFree(vm.vmid))) {
    ctx.db.transaction(() => {
      noteLeftBehind(ctx, ctx.db, vm, rows);
      for (const row of rows) deleteBackupRow(ctx.db, row.id);
    }).immediate();
    return;
  }
  for (const row of rows) {
    await removeArchives(ctx, job, row);
    deleteBackupRow(ctx.db, row.id);
  }
}

async function makeBackup(ctx: JobCtx, job: JobRow, row: BackupRow): Promise<BackupEntry> {
  if (!options(job).checked) {
    await requireBackupRights(ctx, job, row.storage);
    save(ctx, job, { options: JSON.stringify({ ...options(job), checked: true }) });
  }
  await runTask(ctx, job, {
    failure: 'BACKUP_FAILED',
    minutes: backupMinutes(ctx),
    repeatable: true,
    // vzdump can wait hours for the node's lock, with no lock on the VM and no archive to see.
    taskType: 'vzdump',
    done: async (vm) => (await archivesOf(ctx, vm, row)).length > 0,
    send: (vm) => ctx.client.backup(vm, row.storage, noteFor(row.public_id)),
  });
  const found = await lookFor(ctx, job, row);
  if (found.length === 0) throw new JobFailure('BACKUP_FAILED', 'Proxmox finished, but the backup is not in its list.');
  // vzdump writes the note first and protects the archive afterwards. Unprotected, the nightly job may remove it.
  const entry = found.find((e) => e.protected);
  if (!entry) throw new JobFailure('BACKUP_FAILED', 'The copy was made but could not be protected from pruning. Delete it and try again.');
  return entry;
}

/** null if Proxmox cannot be asked. */
async function isStored(ctx: JobCtx, job: JobRow, row: BackupRow): Promise<boolean | null> {
  try {
    return (await lookFor(ctx, job, row)).length > 0;
  } catch (err) {
    if (err instanceof Stopped || err instanceof Superseded || ctx.signal.aborted) throw err;
    return null;
  }
}

export async function advanceBackup(ctx: JobCtx, job: JobRow): Promise<void> {
  const making = job.kind === 'backup_create';
  // What to show if Proxmox cannot be asked at the end.
  const before = (getVm(ctx.db, job.vm_id) as VmRow).state as 'running' | 'stopped';
  let row: BackupRow | undefined;
  let entry: BackupEntry | undefined;
  try {
    row = backupOf(ctx, job);
    if (making) entry = await makeBackup(ctx, job, row);
    else await removeArchives(ctx, job, row);
  } catch (err) {
    if (err instanceof Stopped || err instanceof Superseded || ctx.signal.aborted) throw err;
    const error = describeError(ctx, err, 'BACKUP_FAILED');
    // A backup that was certainly not made frees its place. In any doubt the row stays and counts.
    // Without the rights checked nothing has been sent yet.
    const gone = making && row !== undefined && !(err instanceof TaskStillRunning)
      && (!options(job).checked || (await isStored(ctx, job, row)) === false);
    const id = row?.id;
    finish(ctx, job, {
      ...(await realStatus(ctx, job, before)), vmError: error, jobError: error,
      also: (db) => {
        if (id === undefined) return;
        if (gone) deleteBackupRow(db, id);
        else setBackupState(db, id, 'unknown');
      },
    });
    return;
  }
  const { id } = row;
  finish(ctx, job, {
    ...(await realStatus(ctx, job, before)),
    also: (db) => (entry ? setBackupReady(db, id, entry.volid, entry.size) : deleteBackupRow(db, id)),
  });
}

/** After a successful restore: whether the VM is still recognised, unlocked and with all the disks it had. */
async function isWhole(ctx: JobCtx, job: JobRow): Promise<boolean> {
  try {
    const deadline = ctx.now() + 5 * MINUTE;
    const vm = await guard(ctx, job, deadline);
    if (vm.lock) return false;
    const config = await retry(ctx, deadline, () => ctx.client.getConfig(vm.node, vm.vmid));
    const present = new Set(attachedDisks(config).map((d) => d.name));
    return (options(job).disks ?? []).every((disk) => present.has(disk));
  } catch (err) {
    if (err instanceof Stopped || err instanceof Superseded || ctx.signal.aborted) throw err;
    return false;
  }
}

async function sendRestore(ctx: JobCtx, job: JobRow): Promise<void> {
  if (options(job).volid === undefined) {
    const row = backupOf(ctx, job);
    const [entry] = await lookFor(ctx, job, row);
    if (!entry) throw new JobFailure('BACKUP_NOT_FOUND');
    const deadline = ctx.now() + 5 * MINUTE;
    const vm = await guard(ctx, job, deadline);
    const config = await retry(ctx, deadline, () => ctx.client.getConfig(vm.node, vm.vmid));
    const disks = attachedDisks(config).map((d) => d.name);
    save(ctx, job, { options: JSON.stringify({ ...options(job), volid: entry.volid, disks }) });
  }
  const volid = options(job).volid as string;
  // Restoring the same archive again gives the same result, so it may be repeated after a lost reply.
  await runTask(ctx, job, {
    failure: 'RESTORE_FAILED',
    minutes: backupMinutes(ctx),
    noTimeLimit: true,
    repeatable: true,
    hidesVm: true,
    taskType: 'qmrestore',
    send: (vm) => {
      if (vm.status !== 'stopped') throw new JobFailure('RESTORE_FAILED', 'The VM is running.');
      return ctx.client.restore(vm, volid);
    },
  });
}

/** Two steps: the archive replaces the disks, then the VM's settings are put to what they are now. */
export async function advanceRestore(ctx: JobCtx, job: JobRow): Promise<void> {
  try {
    if (job.step === 'restore') {
      await sendRestore(ctx, job);
      save(ctx, job, { step: 'normalise' });
    }
    await normalise(ctx, job, 'RESTORE_FAILED');
  } catch (err) {
    if (err instanceof Stopped || err instanceof Superseded || ctx.signal.aborted) throw err;
    const error = describeError(ctx, err, 'RESTORE_FAILED');
    // Proxmox frees the old volumes early, so after a restore task that failed the settings can name disks that
    // are gone. Only a restore that certainly never began, or found the VM locked, leaves the VM usable.
    const sends = options(job).sends ?? 0;
    const began = job.upid !== null || (sends > 0 && !(sends === 1 && error.code === 'VM_LOCKED'));
    if (job.step === 'restore' ? began : !(await isWhole(ctx, job))) {
      // Half restored: nobody may start or change it until an admin has looked.
      // Once the archive is in place, what the page says about starting at boot must be what Proxmox will do.
      const vmPatch = job.step === 'restore' ? undefined : await syncAfterFailure(ctx, job);
      finish(ctx, job, { state: 'cleanup_failed', vmPatch, vmError: error, jobError: error });
      return;
    }
    const vmPatch = await syncAfterFailure(ctx, job);
    finish(ctx, job, { ...(await realStatus(ctx, job, 'stopped')), vmPatch, vmError: error, jobError: error });
    return;
  }
  const vmPatch = await syncFromConfig(ctx, job, 'disk');
  finish(ctx, job, { ...(await realStatus(ctx, job, 'stopped')), vmPatch });
}
