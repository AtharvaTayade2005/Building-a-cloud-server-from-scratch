// The administrator's view of the cluster. Each part is read on its own, so a missing right hides that part only.
import type { ClusterInfo } from '../api-types.js';
import type { Context } from '../context.js';
import { PveError } from '../proxmox/client.js';

const refused = (err: unknown) => err instanceof PveError && err.status === 403;

export async function clusterInfo({ client }: Context): Promise<ClusterInfo> {
  const notPermitted: ClusterInfo['notPermitted'] = [];

  const stats = await client.listNodeStats();
  if (stats.some((n) => n.online && n.maxcpu === undefined)) notPermitted.push('nodes');
  const nodes = stats
    .map((n) => ({
      name: n.node,
      online: n.online,
      cpuPercent: n.online && n.cpu !== undefined ? Math.round(n.cpu * 100) : null,
      cores: n.maxcpu ?? null,
      memoryUsed: n.online ? (n.mem ?? null) : null,
      memoryTotal: n.maxmem ?? null,
      uptimeSeconds: n.online ? (n.uptime ?? null) : null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  // Proxmox repeats a shared storage for every node; it is shown once.
  const storages = new Map<string, ClusterInfo['storages'][number]>();
  for (const s of await client.listStorages()) {
    if (s.status !== 'available') continue;
    const node = s.shared ? null : (s.node ?? null);
    storages.set(`${s.storage}/${node ?? ''}`, { name: s.storage, node, used: s.used, total: s.total });
  }

  let ceph: ClusterInfo['ceph'] = null;
  try {
    ceph = await client.cephStatus();
  } catch (err) {
    // A cluster without Ceph answers with another error: then there is simply nothing to show.
    if (refused(err)) notPermitted.push('ceph');
    else if (!(err instanceof PveError)) throw err;
  }

  let clusterFirewall: boolean | null = null;
  try {
    clusterFirewall = await client.clusterFirewallOn();
  } catch (err) {
    if (refused(err)) notPermitted.push('firewall');
    else if (!(err instanceof PveError)) throw err;
  }

  return { nodes, storages: [...storages.values()], ceph, clusterFirewall, notPermitted };
}
