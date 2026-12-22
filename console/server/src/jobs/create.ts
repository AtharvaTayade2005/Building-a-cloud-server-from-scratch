// Creating a VM, one saved step at a time, so it can carry on after a restart without ever copying twice:
// prepare -> clone [-> reconcile] -> clone_wait -> configure -> resize -> verify -> start, or cleanup.
import { updateJob, type JobOptions, type JobRow } from '../db/jobs.js';
import { getTemplate, type TemplateRow } from '../db/templates.js';
import { getUser } from '../db/users.js';
import { getVm, type VmRow } from '../db/vms.js';
import type { ErrorCode } from '../errors.js';
import { PveError, PveUnreachable } from '../proxmox/client.js';
import { markerFor } from '../proxmox/guard.js';
import { dataDisks, encodeSshKeys, listNets } from '../proxmox/parse.js';
import { open } from '../security/secretbox.js';
import { pickVmid } from '../services/vms.js';
import { removeVm } from './delete.js';
import { finish } from './outcome.js';
import { guard, requireAllowedNetwork, runStart } from './power.js';
import { isFinishedClone, NeverStarted, reconcile, rememberCloneTask, Unknown } from './reconcile.js';
import {
  check, describeError, JobFailure, MINUTE, retry, save, sleep, Stopped, Superseded, transientWrite, waitTask, type JobCtx,
} from './wait-task.js';

const vmRow = (ctx: JobCtx, job: JobRow) => getVm(ctx.db, job.vm_id) as VmRow;
const templateRow = (ctx: JobCtx, job: JobRow) => getTemplate(ctx.db, vmRow(ctx, job).template_id) as TemplateRow;
const options = (job: JobRow) => JSON.parse(job.options) as JobOptions;

async function prepare(ctx: JobCtx, job: JobRow): Promise<void> {
  const deadline = ctx.now() + ctx.config.cloneTimeoutMs;
  const row = vmRow(ctx, job);
  if (getUser(ctx.db, row.owner_id)?.disabled) throw new JobFailure('OWNER_DISABLED');
  const template = templateRow(ctx, job);
  if (!template.approved) throw new JobFailure('TEMPLATE_NOT_AVAILABLE', 'The template was withdrawn.');
  // The template may have been changed in Proxmox since it was approved.
  const live = await retry(ctx, deadline, () => ctx.templates.inspectLive(template.vmid));
  if (!live) throw new JobFailure('TEMPLATE_NOT_AVAILABLE', 'The template is no longer on the cluster.');
  if (live.problems.length > 0) throw new JobFailure('TEMPLATE_NOT_AVAILABLE', live.problems.join(' '));
  if ((live.minDiskGb as number) > row.disk_gb) throw new JobFailure('TEMPLATE_NOT_AVAILABLE', "The template's disk has grown.");

  // The number may be used by a VM the console knows nothing about. Then take the next one.
  for (let tries = 0; ; tries++) {
    const vmid = vmRow(ctx, job).vmid;
    if (await retry(ctx, deadline, () => ctx.client.isVmidFree(vmid))) break;
    if (tries >= 20) throw new JobFailure('NO_VMID_LEFT');
    ctx.db.transaction(() => ctx.db.prepare('UPDATE vms SET vmid = ? WHERE id = ?').run(pickVmid(ctx), job.vm_id)).immediate();
  }
  save(ctx, job, { step: 'clone' });
}

async function sendClone(ctx: JobCtx, job: JobRow): Promise<void> {
  if (job.upid) return save(ctx, job, { step: 'clone_wait' });
  // A request was (perhaps) sent but its task ID was never saved.
  if (job.submitted_at !== null) return save(ctx, job, { step: 'reconcile' });
  const release = await ctx.cloneLock();
  try {
    const deadline = (job.started_at ?? ctx.now()) + ctx.config.cloneTimeoutMs;
    const row = vmRow(ctx, job);
    const template = templateRow(ctx, job);
    const vms = await retry(ctx, deadline, () => ctx.client.listVms());
    const source = vms.find((v) => v.vmid === template.vmid);
    if (!source) throw new JobFailure('TEMPLATE_NOT_AVAILABLE', 'The template is no longer on the cluster.');
    // Copy onto the online node whose VMs (that the console can see) use the least memory.
    const online = (await retry(ctx, deadline, () => ctx.client.listNodes())).filter((n) => n.online);
    const load = (node: string) => vms.filter((v) => v.node === node && !v.template).reduce((sum, v) => sum + v.maxmem, 0);
    const target = online.map((n) => n.node).sort((a, b) => load(a) - load(b) || a.localeCompare(b))[0];
    const baseline = await retry(ctx, deadline, () => ctx.client.listCloneTasks(source.node));

    // Write down the intention BEFORE sending, so a crash in between is noticed.
    save(ctx, job, { node: source.node, baseline_upids: JSON.stringify(baseline.map((t) => t.upid)), submitted_at: ctx.now() });
    let upid: string;
    try {
      upid = await ctx.client.clone({
        templateNode: source.node, templateVmid: template.vmid, newid: row.vmid, name: row.name,
        marker: markerFor(row.public_id), target,
      });
    } catch (err) {
      check(ctx);
      if (err instanceof PveUnreachable) {
        if (err.maybeSent) return save(ctx, job, { step: 'reconcile' });
        save(ctx, job, { submitted_at: null });
        if (ctx.now() >= deadline) throw err;
        return await sleep(ctx, ctx.config.timing.taskPollMs);
      }
      if (err instanceof PveError && /already (exists|in use)/i.test(err.pveMessage)) {
        // On a second attempt the existing VM may be our own first copy: investigate instead.
        if (options(job).resent) return save(ctx, job, { step: 'reconcile' });
        if (ctx.now() >= deadline) throw err;
        // Pause, so two answers that disagree cannot make a busy loop.
        await sleep(ctx, ctx.config.timing.taskPollMs);
        return save(ctx, job, { step: 'prepare', submitted_at: null });
      }
      throw err;
    }
    // Saved even while shutting down, so the next start does not have to guess.
    if (!updateJob(ctx.db, job, { upid, step: 'clone_wait' })) throw new Superseded();
    rememberCloneTask(ctx, upid);
  } finally {
    release();
  }
}

async function cloneWait(ctx: JobCtx, job: JobRow): Promise<void> {
  if (job.upid) {
    const upid = job.upid;
    const deadline = (job.submitted_at ?? ctx.now()) + ctx.config.cloneTimeoutMs;
    const result = await waitTask(ctx, upid, deadline, async () => {
      const percent = await ctx.client.taskProgress(upid);
      if (percent !== null && percent !== job.percent) save(ctx, job, { percent });
    });
    if (!result) {
      try {
        await ctx.client.stopTask(upid);
        await waitTask(ctx, upid, ctx.now() + 5 * MINUTE);
      } catch (err) {
        if (err instanceof Stopped) throw err;
        ctx.log('could not stop a copy that took too long');
      }
      throw new JobFailure('CLONE_TIMEOUT');
    }
    if (!result.ok) throw new JobFailure('CLONE_FAILED', result.exit);
    save(ctx, job, { upid: null, percent: null });
  }
  // The VM appears in the console's pool only at the very end of the copy.
  const until = performance.now() + ctx.config.timing.visibleWaitMs;
  while (!(await retry(ctx, ctx.now() + 5 * MINUTE, () => isFinishedClone(ctx, job)))) {
    if (performance.now() >= until) throw new JobFailure('NOT_OUR_VM', 'The copy finished but the VM cannot be recognised.');
    await sleep(ctx, ctx.config.timing.taskPollMs);
  }
  save(ctx, job, { step: 'configure', submitted_at: null });
}

async function configure(ctx: JobCtx, job: JobRow): Promise<void> {
  const row = vmRow(ctx, job);
  const { ciUser, sshKeys } = options(job);
  const params: Record<string, string> = {
    cores: String(row.cores),
    sockets: '1',
    memory: String(row.memory_mb),
    net0: `virtio,bridge=${ctx.config.vmNetwork},mtu=1`,
    ciuser: ciUser as string,
  };
  if (job.secret) params['cipassword'] = open(ctx.config.appSecret, job.secret, row.public_id);
  if (sshKeys) params['sshkeys'] = encodeSshKeys(sshKeys);
  if (ctx.config.vmIpconfig) params['ipconfig0'] = ctx.config.vmIpconfig;
  const deadline = ctx.now() + 5 * MINUTE;
  await retry(ctx, deadline, async () => ctx.client.setConfig(await guard(ctx, job, deadline), params), transientWrite);
  save(ctx, job, { step: 'resize' });
}

async function resize(ctx: JobCtx, job: JobRow): Promise<void> {
  const deadline = ctx.now() + 30 * MINUTE;
  const row = vmRow(ctx, job);
  const disk = templateRow(ctx, job).boot_disk;
  for (;;) {
    if (job.upid) {
      const result = await waitTask(ctx, job.upid, deadline);
      if (!result?.ok) throw new JobFailure('RESIZE_FAILED', result?.exit ?? 'Proxmox did not finish in time.');
      save(ctx, job, { upid: null, submitted_at: null });
    }
    // The size is read again each time, so a repeated or lost request can never grow the disk twice.
    let vm = await guard(ctx, job, deadline);
    const config = await retry(ctx, deadline, () => ctx.client.getConfig(vm.node, vm.vmid));
    const size = dataDisks(config).find((d) => d.name === disk)?.sizeGb;
    if (size === undefined) throw new JobFailure('VERIFY_FAILED', `The VM has no disk ${disk}.`);
    if (size >= row.disk_gb) return save(ctx, job, { step: 'verify' });
    vm = await guard(ctx, job, deadline);
    if (ctx.now() >= deadline) throw new JobFailure('RESIZE_FAILED', 'Timed out.');
    if (!vm.lock) {
      save(ctx, job, { submitted_at: ctx.now() });
      try {
        save(ctx, job, { upid: await ctx.client.resize(vm, disk, row.disk_gb) });
        continue;
      } catch (err) {
        if (!(err instanceof PveUnreachable)) throw err;
      }
    }
    await sleep(ctx, ctx.config.timing.taskPollMs);
  }
}

/** Last look before the first start: exactly what was asked for, and only on the allowed network. */
async function verify(ctx: JobCtx, job: JobRow): Promise<void> {
  const deadline = ctx.now() + 5 * MINUTE;
  const row = vmRow(ctx, job);
  await requireAllowedNetwork(ctx, job, deadline);
  const vm = await guard(ctx, job, deadline);
  const c = await retry(ctx, deadline, () => ctx.client.getConfig(vm.node, vm.vmid));
  const disks = dataDisks(c);
  const wrong = [
    Number(c['cores']) !== row.cores && 'vCPUs',
    Number(c['sockets'] ?? 1) !== 1 && 'sockets',
    Number(c['memory']) !== row.memory_mb && 'memory',
    (disks.length !== 1 || disks[0]?.sizeGb !== row.disk_gb) && 'disks',
    listNets(c).length !== 1 && 'network cards',
  ].filter(Boolean);
  if (wrong.length > 0) throw new JobFailure('VERIFY_FAILED', `Not as requested: ${wrong.join(', ')}.`);
  save(ctx, job, { step: 'start' });
}

/** Remove the console's own half-made VM. removeVm re-checks the guard before anything is deleted. */
async function cleanup(ctx: JobCtx, job: JobRow): Promise<void> {
  const original = { code: job.error_code as string, detail: job.error_detail };
  try {
    await removeVm(ctx, job, 'CLEANUP_FAILED');
  } catch (err) {
    if (err instanceof Stopped || err instanceof Superseded || ctx.signal.aborted) throw err;
    const why = describeError(ctx, err, 'CLEANUP_FAILED');
    const detail = [original.detail, `Cleanup: ${why.detail ?? why.code}`].filter(Boolean).join(' ');
    finish(ctx, job, { state: 'cleanup_failed', vmError: { code: original.code, detail }, jobError: { code: original.code, detail } });
    return;
  }
  finish(ctx, job, { state: 'create_failed', vmError: original, jobError: original });
}

const FALLBACK: Partial<Record<JobRow['step'], ErrorCode>> = {
  clone: 'CLONE_FAILED', clone_wait: 'CLONE_FAILED', configure: 'CONFIGURE_FAILED', resize: 'RESIZE_FAILED',
  verify: 'VERIFY_FAILED', start: 'START_FAILED',
};

export async function advanceCreate(ctx: JobCtx, job: JobRow): Promise<void> {
  for (;;) {
    check(ctx);
    try {
      switch (job.step) {
        case 'queued': save(ctx, job, { step: 'prepare' }); break;
        case 'prepare': await prepare(ctx, job); break;
        case 'clone': await sendClone(ctx, job); break;
        case 'reconcile': await reconcile(ctx, job); break;
        case 'clone_wait': await cloneWait(ctx, job); break;
        case 'configure': await configure(ctx, job); break;
        case 'resize': await resize(ctx, job); break;
        case 'verify': await verify(ctx, job); break;
        case 'start':
          await runStart(ctx, job);
          return finish(ctx, job, { state: 'running' });
        case 'cleanup':
          return await cleanup(ctx, job);
        default:
          throw new Error(`unknown step ${job.step}`);
      }
    } catch (err) {
      if (err instanceof Stopped || err instanceof Superseded || ctx.signal.aborted) throw err;
      const error = describeError(ctx, err, FALLBACK[job.step] ?? 'INTERNAL');
      // Nothing was created: no cleanup needed.
      if (job.step === 'prepare' || job.step === 'queued' || err instanceof NeverStarted) {
        return finish(ctx, job, { state: 'create_failed', vmError: error, jobError: error });
      }
      if (err instanceof Unknown) return finish(ctx, job, { state: 'cleanup_failed', vmError: error, jobError: error });
      // A finished VM that only failed to start is kept; the user can try again.
      if (job.step === 'start' && error.code !== 'NETWORK_NOT_ALLOWED') {
        return finish(ctx, job, { state: 'stopped', vmError: error, jobError: error });
      }
      if (job.step === 'cleanup') return finish(ctx, job, { state: 'cleanup_failed', vmError: error, jobError: error });
      save(ctx, job, {
        step: 'cleanup', failed_step: job.step, error_code: error.code, error_detail: error.detail,
        upid: null, submitted_at: null, percent: null,
      });
    }
  }
}
