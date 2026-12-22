// Which Proxmox templates users may launch. A template is checked when an admin approves it AND again just
// before it is copied, because it can be changed in Proxmox at any time.
import type { AdminTemplate } from '../api-types.js';
import type { Config } from '../config.js';
import type { Context } from '../context.js';
import { addAudit } from '../db/audit.js';
import { approveTemplate, findTemplateByVmid, listTemplates, withdrawTemplate } from '../db/templates.js';
import { getUser } from '../db/users.js';
import { AppError } from '../errors.js';
import { dataDisks, findDisks, listNets } from '../proxmox/parse.js';
import type { ClusterVm, VmConfig } from '../proxmox/types.js';
import type { Actor } from './users.js';

export interface Inspection {
  problems: string[];
  bootDisk: string | null;
  minDiskGb: number | null;
}

/** What is wrong with a template, if anything. Looks at nothing but its arguments. */
export function inspectTemplate(config: Config, vm: ClusterVm, c: VmConfig): Inspection {
  const problems: string[] = [];
  if (!vm.template) problems.push('It is not a template.');
  if (vm.pool !== config.pveTemplatePool) problems.push(`It is not in the pool "${config.pveTemplatePool}".`);
  if (config.protectedVmids.has(vm.vmid)) problems.push('This VM number is protected.');
  const nets = listNets(c);
  if (nets.length === 0) problems.push('It has no network card.');
  for (const n of nets) {
    if (n.bridge !== config.vmNetwork) problems.push(`${n.name} is on "${n.bridge ?? 'no network'}", not on "${config.vmNetwork}".`);
  }
  if (!findDisks(c).some((d) => d.isCloudInit)) problems.push('It has no cloud-init drive.');
  const disks = dataDisks(c);
  const disk = disks.length === 1 ? disks[0] : undefined;
  if (!disk) problems.push(`It must have exactly one data disk (it has ${disks.length}).`);
  else {
    if (disk.storage !== config.pveStorage) problems.push(`Its disk is not on the storage "${config.pveStorage}".`);
    if (disk.sizeGb <= 0) problems.push('The size of its disk cannot be read.');
    const order = /order=([^,]*)/.exec(String(c['boot'] ?? ''))?.[1]?.split(';') ?? [];
    if (!order.includes(disk.name)) problems.push('The boot order does not include its disk.');
  }
  return { problems, bootDisk: disk?.name ?? null, minDiskGb: disk && disk.sizeGb > 0 ? Math.ceil(disk.sizeGb) : null };
}

export class TemplateService {
  constructor(private readonly ctx: Context) {}

  inspect(vm: ClusterVm, c: VmConfig): Inspection {
    return inspectTemplate(this.ctx.config, vm, c);
  }

  /** Looks the VM up and inspects its current configuration. null if the token cannot see it. */
  async inspectLive(vmid: number, vms?: ClusterVm[]): Promise<(Inspection & { vm: ClusterVm }) | null> {
    const { client, config } = this.ctx;
    // Never even ask about a protected VM.
    if (config.protectedVmids.has(vmid)) return null;
    const vm = (vms ?? (await client.listVms())).find((v) => v.vmid === vmid);
    if (!vm) return null;
    return { vm, ...this.inspect(vm, await client.getConfig(vm.node, vmid)) };
  }

  async listAdmin(): Promise<AdminTemplate[]> {
    const { db, client, config } = this.ctx;
    const vms = await client.listVms();
    const rows = new Map(listTemplates(db).map((r) => [r.vmid, r]));
    const ids = new Set([
      ...vms.filter((v) => v.template && v.pool === config.pveTemplatePool && !config.protectedVmids.has(v.vmid)).map((v) => v.vmid),
      ...rows.keys(),
    ]);
    const out: AdminTemplate[] = [];
    for (const vmid of [...ids].sort((a, b) => a - b)) {
      const row = rows.get(vmid);
      const live = await this.inspectLive(vmid, vms);
      out.push({
        vmid,
        name: row?.name ?? live?.vm.name ?? String(vmid),
        approved: row?.approved === 1,
        problems: live ? live.problems : ['It was not found on the cluster.'],
        minDiskGb: live?.minDiskGb ?? row?.min_disk_gb ?? null,
        seenInProxmox: live !== null,
      });
    }
    return out;
  }

  private audit(actor: Actor, action: string, vmid: number, result: 'ok' | 'denied', detail?: string): void {
    addAudit(this.ctx.db, {
      at: this.ctx.now(), actorId: actor.user.id, actorName: actor.user.username, action, targetType: 'template',
      targetId: String(vmid), result, address: actor.address, detail,
    });
  }

  async approve(actor: Actor, vmid: number, name: string): Promise<AdminTemplate> {
    const { db, config, now } = this.ctx;
    const refuse = (reasons: string): never => {
      this.audit(actor, 'template.approve', vmid, 'denied', reasons);
      throw new AppError(409, 'TEMPLATE_UNSUITABLE', undefined, reasons);
    };
    if (config.protectedVmids.has(vmid)) refuse('This VM number is protected.');
    const live = await this.inspectLive(vmid);
    if (!live) throw new AppError(404, 'TEMPLATE_NOT_FOUND');
    const { problems, bootDisk, minDiskGb } = live;
    if (problems.length > 0 || bootDisk === null || minDiskGb === null) refuse(problems.join(' '));
    db.transaction(() => {
      const fresh = getUser(db, actor.user.id);
      if (!fresh || fresh.disabled || fresh.role !== 'admin') throw new AppError(403, 'ADMIN_ONLY');
      approveTemplate(db, { vmid, name, minDiskGb: minDiskGb as number, bootDisk: bootDisk as string, approvedBy: actor.user.id, now: now() });
      this.audit(actor, 'template.approve', vmid, 'ok', name);
    }).immediate();
    const row = findTemplateByVmid(db, vmid)!;
    return { vmid, name: row.name, approved: true, problems: [], minDiskGb: row.min_disk_gb, seenInProxmox: true };
  }

  withdraw(actor: Actor, vmid: number): void {
    if (withdrawTemplate(this.ctx.db, vmid, this.ctx.now()) === 0) throw new AppError(404, 'TEMPLATE_NOT_FOUND');
    this.audit(actor, 'template.withdraw', vmid, 'ok');
  }
}
