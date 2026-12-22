// Runs jobs in two lanes: creations (slow, few at once) and power/delete (quick). Everything a job needs to
// continue is in the database, so stopping the console at any moment is safe.
import type { Context } from '../context.js';
import { claimJob, queuedJobs, runningJobs, type JobRow } from '../db/jobs.js';
import { setVmState } from '../db/vms.js';
import type { TemplateService } from '../services/templates.js';
import { advancePowerAction } from './actions.js';
import { advanceBackup, advanceRestore } from './backups.js';
import { advanceChangeSize, advanceStartAtBoot } from './config.js';
import { advanceCreate } from './create.js';
import { advanceDelete } from './delete.js';
import { advanceDisk } from './disks.js';
import { advanceFirewall } from './firewall.js';
import { advanceStart, advanceStop } from './power.js';
import { advanceRollback, advanceSnapshot } from './snapshots.js';
import { Stopped, Superseded, type JobCtx } from './wait-task.js';

type Lane = 'create' | 'power' | 'slow';

const POWER_LANE = 4;
const ADVANCE: Record<JobRow['kind'], (ctx: JobCtx, job: JobRow) => Promise<void>> = {
  create: advanceCreate, start: advanceStart, stop: advanceStop, delete: advanceDelete,
  reboot: advancePowerAction, reset: advancePowerAction, pause: advancePowerAction, resume: advancePowerAction,
  change_size: advanceChangeSize, start_at_boot: advanceStartAtBoot,
  disk_add: advanceDisk, disk_grow: advanceDisk, disk_remove: advanceDisk,
  snapshot_create: advanceSnapshot, snapshot_delete: advanceSnapshot, rollback: advanceRollback,
  firewall: advanceFirewall,
  backup_create: advanceBackup, backup_delete: advanceBackup, restore: advanceRestore,
};
/** Storage work that can take hours. One at a time, so it never holds up Start and Stop. */
const SLOW_KINDS: ReadonlySet<string> = new Set(['backup_create', 'restore', 'rollback']);
const laneOf = (kind: string): Lane => (kind === 'create' ? 'create' : SLOW_KINDS.has(kind) ? 'slow' : 'power');

function mutex(): () => Promise<() => void> {
  let tail: Promise<void> = Promise.resolve();
  return () => {
    let release!: () => void;
    const previous = tail;
    tail = new Promise<void>((resolve) => (release = resolve));
    return previous.then(() => release);
  };
}

export class JobRunner {
  private readonly stopping = new AbortController();
  private readonly active = new Map<number, Promise<void>>();
  private readonly lanes: Record<Lane, number> = { create: 0, power: 0, slow: 0 };
  private readonly jobCtx: JobCtx;
  private started = false;
  private scheduled = false;

  constructor(private readonly ctx: Context, templates: TemplateService) {
    this.jobCtx = { ...ctx, templates, signal: this.stopping.signal, cloneLock: mutex() };
  }

  start(): void {
    this.started = true;
    // Jobs that were running go on first, before anything new is taken from the queue.
    for (const job of runningJobs(this.ctx.db)) this.launch(job);
    this.wake();
  }

  wake(): void {
    if (!this.started || this.scheduled) return;
    this.scheduled = true;
    setImmediate(() => {
      this.scheduled = false;
      if (!this.stopping.signal.aborted) this.schedule();
    });
  }

  private schedule(): void {
    const { db, now, config } = this.ctx;
    for (const job of queuedJobs(db)) {
      const create = job.kind === 'create';
      const lane = laneOf(job.kind);
      const room = { create: config.createConcurrency, power: POWER_LANE, slow: 1 }[lane];
      if (this.lanes[lane] >= room) continue;
      const claimed = db.transaction(() => {
        if (!claimJob(db, job.id, now())) return false;
        if (create) setVmState(db, job.vm_id, 'creating', now());
        return true;
      }).immediate();
      if (claimed) this.launch({ ...job, status: 'running', started_at: now() });
    }
  }

  private launch(job: JobRow): void {
    const lane = laneOf(job.kind);
    this.lanes[lane] += 1;
    const run = ADVANCE[job.kind](this.jobCtx, job)
      .catch((err: unknown) => {
        if (err instanceof Stopped || err instanceof Superseded || this.stopping.signal.aborted) return;
        // One broken job must not stop the others. It stays "running" and is retried after a restart.
        this.ctx.log(`job ${job.id} crashed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
      })
      .finally(() => {
        this.lanes[lane] -= 1;
        this.active.delete(job.id);
        this.wake();
      });
    this.active.set(job.id, run);
  }

  /** No new steps. Waits briefly so a reply that is on its way still gets saved. */
  async stop(graceMs = 5000): Promise<void> {
    this.stopping.abort();
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([Promise.allSettled(this.active.values()), new Promise((r) => (timer = setTimeout(r, graceMs)))]);
    clearTimeout(timer);
  }
}
