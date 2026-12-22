// What a running VM is doing, read from Proxmox when asked. Each read proves first that the VM is ours.
import type { Backup, MetricPoint, MetricRange, VmLive, VmTask } from '../api-types.js';
import type { Context } from '../context.js';
import { backupDto, listBackupRows } from '../db/backups.js';
import type { VmRow } from '../db/vms.js';
import { AppError } from '../errors.js';
import { noteFor } from '../jobs/backups.js';
import { PveError, PveUnreachable } from '../proxmox/client.js';
import { assertManaged, GuardError, type ManagedVm } from '../proxmox/guard.js';
import { bootDisks, findDisks } from '../proxmox/parse.js';

const MAX_TASKS = 50;

export async function managed(ctx: Context, vm: VmRow): Promise<ManagedVm> {
  try {
    return await assertManaged(ctx, vm.id);
  } catch (err) {
    if (err instanceof GuardError) throw new AppError(409, 'NOT_OUR_VM');
    throw err;
  }
}

export async function liveOf(ctx: Context, row: VmRow): Promise<VmLive> {
  const vm = await managed(ctx, row);
  const config = await ctx.client.getConfig(vm.node, vm.vmid);
  const boot = new Set(bootDisks(config));
  const disks = findDisks(config)
    .filter((d) => /^(scsi|virtio|sata|ide)\d+$/.test(d.name) && !d.isCdrom && !d.isCloudInit)
    .map((d) => ({ id: d.name, sizeGb: d.sizeGb, boot: boot.has(d.name) }));
  const empty = { uptimeSeconds: null, cpuPercent: null, memoryUsedBytes: null, memoryTotalBytes: null, addresses: null, disks };
  if (vm.status !== 'running') return empty;
  const [usage, addresses] = await Promise.all([ctx.client.usage(vm), vm.paused ? null : ctx.client.agentAddresses(vm)]);
  return {
    uptimeSeconds: usage.uptime,
    cpuPercent: usage.cpu === null ? null : usage.cpu * 100,
    memoryUsedBytes: usage.mem,
    memoryTotalBytes: usage.maxmem,
    addresses,
    disks,
  };
}

export async function metricsOf(ctx: Context, row: VmRow, range: MetricRange): Promise<MetricPoint[]> {
  const points = await ctx.client.metrics(await managed(ctx, row), range);
  // Proxmox keeps graphs by VM number, so they can reach back to an earlier VM that belonged to someone else. A
  // point may average the whole step around its time, so one step after the VM was made is left out too.
  const step = points.length > 1 ? points[1]!.at - points[0]!.at : 0;
  return points.filter((p) => p.at - step >= row.created_at);
}

/** Proxmox's error texts can name servers, addresses and accounts, which the VM's owner must not see. */
function withoutNames(text: string, nodes: string[]): string {
  let out = text
    .replace(/UPID:\S+/g, '[task]')
    .replace(/[^\s'"]+@(pam|pve)(![^\s'"]+)?/g, '[account]')
    .replace(/(?<![\d.])\d{1,3}(\.\d{1,3}){3}(?![\d.])/g, '[address]')
    .replace(/\b[0-9a-f]{0,4}(:[0-9a-f]{0,4}){3,7}\b/gi, '[address]');
  for (const node of nodes) out = out.replace(new RegExp(`\\b${node.replace(/[.-]/g, '\\$&')}\\b`, 'g'), '[server]');
  return out;
}

export async function tasksOf(ctx: Context, row: VmRow): Promise<VmTask[]> {
  const vm = await managed(ctx, row);
  const nodes = await ctx.client.listNodes();
  // Only since this VM was asked for: an earlier VM with the same number belonged to someone else.
  const since = Math.floor(row.created_at / 1000);
  const answers = await Promise.allSettled(nodes.filter((n) => n.online).map((n) => ctx.client.tasksOf(vm, n.node, since)));
  const names = nodes.map((n) => n.node);
  return answers
    .flatMap((a) => (a.status === 'fulfilled' ? a.value : []))
    .sort((a, b) => b.startedAt - a.startedAt)
    .slice(0, MAX_TASKS)
    .map((t) => ({ ...t, detail: t.detail === null ? null : withoutNames(t.detail, names) }));
}

/**
 * The console's backups of the VM. "missing" is only said when Proxmox answered and did not list one; an
 * archive the console did not make is never shown.
 */
export async function backupsOf(ctx: Context, row: VmRow): Promise<Backup[]> {
  const rows = listBackupRows(ctx.db, row.id);
  const found = new Map<string, Set<string>>();
  if (rows.some((b) => b.state === 'ready')) {
    try {
      const vm = await assertManaged(ctx, row.id);
      for (const storage of new Set(rows.map((b) => b.storage))) {
        found.set(storage, new Set((await ctx.client.listBackups(vm, storage)).map((e) => e.notes.trim())));
      }
    } catch (err) {
      if (!(err instanceof GuardError || err instanceof PveError || err instanceof PveUnreachable)) throw err;
    }
  }
  return rows.map((b) => backupDto(b, b.state === 'ready' && found.get(b.storage)?.has(noteFor(b.public_id)) === false));
}
