// What the console's API token may do (design.md section 6, plus Pool.Audit on the template pool).
// Worked out again for every request, because a VM's rights come from the pool it is in *right now*.
import { POOL, STORAGE, TEMPLATE_POOL, type SimState } from './state.js';

const CONSOLE_POOL_PRIVS = [
  'VM.Allocate', 'VM.Audit', 'VM.PowerMgmt', 'VM.Console', 'VM.Config.CPU', 'VM.Config.Memory',
  'VM.Config.Network', 'VM.Config.Cloudinit', 'VM.Config.Disk', 'VM.Config.Options', 'Pool.Audit',
];
const TEMPLATE_POOL_PRIVS = ['VM.Audit', 'VM.Clone', 'Pool.Audit'];

const ACL: Record<string, readonly string[]> = {
  [`/pool/${POOL}`]: CONSOLE_POOL_PRIVS,
  [`/pool/${TEMPLATE_POOL}`]: TEMPLATE_POOL_PRIVS,
  [`/storage/${STORAGE}`]: ['Datastore.AllocateSpace', 'Datastore.Audit'],
  '/sdn/zones/pilot/labnet': ['SDN.Use'],
};

export function hasPriv(state: SimState, path: string, priv: string): boolean {
  const vmMatch = /^\/vms\/(\d+)$/.exec(path);
  if (vmMatch) {
    const pool = state.vms.get(Number(vmMatch[1]))?.pool;
    return pool !== undefined && (ACL[`/pool/${pool}`]?.includes(priv) ?? false);
  }
  return ACL[path]?.includes(priv) ?? false;
}

/** The permission path of a network bridge. Only labnet is an SDN network the token may use. */
export function bridgePath(bridge: string): string {
  return bridge === 'labnet' ? '/sdn/zones/pilot/labnet' : `/sdn/zones/localnetwork/${bridge}`;
}
