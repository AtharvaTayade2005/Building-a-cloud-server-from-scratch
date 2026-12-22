// Security groups: the inbound rules the console keeps for a VM, written to that VM's own firewall. Once used,
// the firewall stays on with the MAC filter; "off" means all inbound traffic is allowed.
import type { FirewallRule } from '../api-types.js';
import type { Context } from '../context.js';
import type { JobRow } from '../db/jobs.js';
import { getVm, type VmRow } from '../db/vms.js';
import type { ErrorCode } from '../errors.js';
import { PveError, PveUnreachable, type PveRule } from '../proxmox/client.js';
import { assertManaged, GuardError, type ManagedVm } from '../proxmox/guard.js';
import { listNets, withFirewall } from '../proxmox/parse.js';
import { finish } from './outcome.js';
import { guard, realStatus } from './power.js';
import { check, describeError, JobFailure, MINUTE, retry, sleep, Stopped, Superseded, type JobCtx } from './wait-task.js';

export interface SecurityGroup { enabled: boolean; rules: FirewallRule[] }

export const securityGroupOf = (row: Pick<VmRow, 'firewall'>): SecurityGroup =>
  row.firewall === null ? { enabled: false, rules: [] } : (JSON.parse(row.firewall) as SecurityGroup);

const optionsFor = (group: SecurityGroup): Record<string, string> => ({
  enable: '1', policy_in: group.enabled ? 'DROP' : 'ACCEPT', policy_out: 'ACCEPT', macfilter: '1', dhcp: '1', ndp: '1', radv: '0',
});

const ruleFor = (r: FirewallRule): Record<string, string> => ({
  type: 'in', action: 'ACCEPT', enable: '1', proto: r.protocol,
  ...(r.ports === null ? {} : { dport: r.ports.replace('-', ':') }),
  ...(r.source === null ? {} : { source: r.source }),
});

const describe = (r: Partial<PveRule> | Record<string, string>) =>
  [r.type, r.action, String(r.enable ?? 0), r.proto ?? '', r.dport ?? '', r.source ?? ''].join(' ');

/** Whether Proxmox shows exactly the stored security group: the options, the rules and the flag on the card. */
async function matches(ctx: Pick<Context, 'client'>, vm: ManagedVm, group: SecurityGroup): Promise<boolean> {
  const now = await ctx.client.firewallOptions(vm);
  const listed = (await ctx.client.firewallRules(vm)).sort((a, b) => a.pos - b.pos).map(describe);
  const line = String((await ctx.client.getConfig(vm.node, vm.vmid, true))['net0'] ?? '');
  const rules = group.enabled ? group.rules.map(ruleFor) : [];
  return (
    Object.entries(optionsFor(group)).every(([k, v]) => String(now[k]) === v)
    && listed.join('\n') === rules.map(describe).join('\n')
    && line !== '' && withFirewall(line) === line
  );
}

/**
 * Whether the VM's security group is in force in Proxmox. null if none was ever saved, or if Proxmox cannot be
 * asked about a VM that is certainly ours.
 */
export async function firewallApplied(ctx: Pick<Context, 'client' | 'db' | 'config'>, row: VmRow): Promise<boolean | null> {
  if (row.firewall === null) return null;
  try {
    return await matches(ctx, await assertManaged(ctx, row.id), securityGroupOf(row));
  } catch (err) {
    if (err instanceof GuardError || err instanceof PveError || err instanceof PveUnreachable) return null;
    throw err;
  }
}

/** Writes everything once and reads it back. False if Proxmox does not show exactly what was asked for. */
async function write(ctx: JobCtx, job: JobRow, group: SecurityGroup, failure: ErrorCode): Promise<boolean> {
  const vm = await guard(ctx, job, ctx.now());
  if (vm.lock) throw new JobFailure(failure, `VM is locked (${vm.lock})`);
  const card = async () => {
    const config = await ctx.client.getConfig(vm.node, vm.vmid, true);
    const nets = listNets(config);
    if (nets.length !== 1 || nets[0]?.name !== 'net0' || nets[0].bridge !== ctx.config.vmNetwork) {
      throw new JobFailure('NETWORK_NOT_ALLOWED', nets.map((n) => `${n.name}: ${n.bridge ?? 'none'}`).join(', '));
    }
    return { line: String(config['net0']), digest: String(config['digest']) };
  };
  await card();

  const options = optionsFor(group);
  // The options first, so a stricter setting takes effect before old rules go.
  await ctx.client.setFirewallOptions(vm, options);
  // From the last rule to the first, reading the list again each time.
  for (let removed = 0; ; removed++) {
    const last = (await ctx.client.firewallRules(vm)).sort((a, b) => b.pos - a.pos)[0];
    if (!last) break;
    if (removed >= 100) throw new JobFailure(failure, 'The VM has too many firewall rules.');
    await ctx.client.deleteFirewallRule(vm, last.pos, last.digest);
  }
  const rules = group.enabled ? group.rules.map(ruleFor) : [];
  for (const rule of [...rules].reverse()) await ctx.client.addFirewallRule(vm, rule);
  const net = await card();
  if (withFirewall(net.line) !== net.line) await ctx.client.setConfig(vm, { net0: withFirewall(net.line), digest: net.digest });
  return matches(ctx, vm, group);
}

/**
 * Run before anything that starts the VM: a security group that was saved must be in force, or the VM would run
 * more open than its page says (after a rollback or restore, or a save that failed). A VM that never had one is
 * left alone, and nothing is written when Proxmox already matches.
 */
export async function ensureFirewall(ctx: JobCtx, job: JobRow): Promise<void> {
  const row = getVm(ctx.db, job.vm_id) as VmRow;
  if (row.firewall === null) return;
  const vm = await guard(ctx, job, ctx.now() + 5 * MINUTE);
  const already = await retry(ctx, ctx.now() + 5 * MINUTE, () => matches(ctx, vm, securityGroupOf(row)));
  if (!already) await applyFirewall(ctx, job, 'FIREWALL_FAILED');
}

/** Makes Proxmox match what the console has stored for the VM. Safe to repeat from any point. */
export async function applyFirewall(ctx: JobCtx, job: JobRow, failure: ErrorCode): Promise<void> {
  const deadline = ctx.now() + 5 * MINUTE;
  const group = securityGroupOf(getVm(ctx.db, job.vm_id) as VmRow);
  for (;;) {
    check(ctx);
    try {
      if (await write(ctx, job, group, failure)) return;
    } catch (err) {
      check(ctx);
      const again = err instanceof PveUnreachable || (err instanceof PveError && /detected modified configuration/.test(err.pveMessage));
      if (!again) throw err;
    }
    if (ctx.now() >= deadline) throw new JobFailure(failure, 'Proxmox did not take the rules as given.');
    await sleep(ctx, ctx.config.timing.taskPollMs);
  }
}

export async function advanceFirewall(ctx: JobCtx, job: JobRow): Promise<void> {
  const before = (getVm(ctx.db, job.vm_id) as VmRow).state as 'running' | 'stopped';
  try {
    await applyFirewall(ctx, job, 'FIREWALL_FAILED');
  } catch (err) {
    if (err instanceof Stopped || err instanceof Superseded || ctx.signal.aborted) throw err;
    const error = describeError(ctx, err, 'FIREWALL_FAILED');
    finish(ctx, job, { ...(await realStatus(ctx, job, before)), vmError: error, jobError: error });
    return;
  }
  finish(ctx, job, await realStatus(ctx, job, before));
}
