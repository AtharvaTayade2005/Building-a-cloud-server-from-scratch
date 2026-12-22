// Who may do what. The rights are data (state.acl), so tests can take them away or add some.
// Worked out again for every request, because a VM's rights come from the pool it is in *right now*.
import type { SimAcl, SimState } from './state.js';

/** The entry on the path itself, or else the nearest one above it that is passed down. */
function entryFor(state: SimState, path: string): SimAcl | undefined {
  const own = state.acl.get(path);
  if (own) return own;
  for (let at = path; at !== '/'; ) {
    at = at.slice(0, at.lastIndexOf('/')) || '/';
    const above = state.acl.get(at);
    if (above?.propagate) return above;
  }
  return undefined;
}

/** Every privilege on a path, with 1 if it is passed down. A VM also gets its pool's rights. */
function privsOn(state: SimState, path: string): Record<string, number> {
  const vm = /^\/vms\/(\d+)$/.exec(path);
  const pool = vm ? state.vms.get(Number(vm[1]))?.pool : undefined;
  const entries = [entryFor(state, path), pool === undefined ? undefined : entryFor(state, `/pool/${pool}`)];
  const out: Record<string, number> = {};
  for (const entry of entries) for (const priv of entry?.privs ?? []) out[priv] = entry?.propagate ? 1 : 0;
  return out;
}

export const hasPriv = (state: SimState, path: string, priv: string): boolean => priv in privsOn(state, path);

/** What GET /access/permissions answers: the usual top paths, every path with rights and every pool member. */
export function permissionsOf(state: SimState): Record<string, Record<string, number>> {
  const members = [...state.vms.values()].filter((v) => v.pool !== undefined).map((v) => `/vms/${v.vmid}`);
  const paths = new Set(['/', '/access', '/access/groups', '/nodes', '/pool', '/sdn', '/storage', '/vms', ...state.acl.keys(), ...members]);
  const out: Record<string, Record<string, number>> = {};
  for (const path of paths) {
    const privs = privsOn(state, path);
    if (Object.keys(privs).length > 0) out[path] = privs;
  }
  return out;
}

/** The permission path of a network bridge. Only labnet is an SDN network the token may use. */
export function bridgePath(bridge: string): string {
  return bridge === 'labnet' ? '/sdn/zones/pilot/labnet' : `/sdn/zones/localnetwork/${bridge}`;
}
