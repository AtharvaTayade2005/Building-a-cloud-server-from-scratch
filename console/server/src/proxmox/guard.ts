// The most important safety check. Before the console changes a VM, or shows its screen, this proves that
// the VM is one the console itself created. If anything is in doubt, nothing is touched.
import type { Config } from '../config.js';
import type { Database } from '../db/open.js';
import { getVm } from '../db/vms.js';
import type { ProxmoxClient } from './client.js';

declare const brand: unique symbol;

/** A VM that has passed the guard. The client's changing methods accept nothing else. */
export interface ManagedVm {
  readonly vmid: number;
  readonly node: string;
  readonly status: 'running' | 'stopped';
  /** Running, but frozen. */
  readonly paused: boolean;
  readonly lock?: string;
  readonly [brand]: true;
}

export type GuardFailure = 'OUT_OF_RANGE' | 'PROTECTED' | 'NO_DB_ROW' | 'NOT_VISIBLE' | 'WRONG_POOL' | 'IS_TEMPLATE' | 'NO_MARKER';

export class GuardError extends Error {
  constructor(readonly reason: GuardFailure) {
    super(`guard refused: ${reason}`);
  }
}

export interface GuardDeps {
  db: Database;
  client: ProxmoxClient;
  config: Pick<Config, 'vmidMin' | 'vmidMax' | 'protectedVmids' | 'pvePool'>;
}

export const markerFor = (publicId: string) => `cloud-console:${publicId}`;

export async function assertManaged(deps: GuardDeps, vmRowId: number): Promise<ManagedVm> {
  const { db, client, config } = deps;
  const row = getVm(db, vmRowId);
  // A deleted or cleaned-up row no longer owns its number: another VM may have it now.
  if (!row || row.state === 'deleted' || row.state === 'create_failed') throw new GuardError('NO_DB_ROW');
  if (row.vmid < config.vmidMin || row.vmid > config.vmidMax) throw new GuardError('OUT_OF_RANGE');
  if (config.protectedVmids.has(row.vmid)) throw new GuardError('PROTECTED');
  const vm = (await client.listVms()).find((v) => v.vmid === row.vmid);
  if (!vm) throw new GuardError('NOT_VISIBLE');
  if (vm.pool !== config.pvePool) throw new GuardError('WRONG_POOL');
  if (vm.template) throw new GuardError('IS_TEMPLATE');
  const description = String((await client.getConfig(vm.node, vm.vmid))['description'] ?? '');
  if (description.split('\n')[0]?.trim() !== markerFor(row.public_id)) throw new GuardError('NO_MARKER');
  // The list above finds the VM; its status may be seconds old, so ask the node itself, last of all.
  const now = await client.getStatus(vm.node, vm.vmid);
  const status = now.status === 'running' ? 'running' : 'stopped';
  const paused = status === 'running' && now.qmpstatus === 'paused';
  return { vmid: vm.vmid, node: vm.node, status, paused, lock: now.lock } as ManagedVm;
}
