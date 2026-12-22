// The fake cluster: nodes, pools and VMs. Loosely shaped like Proxmox VE, only as far as the console needs.

export interface SimVm {
  vmid: number;
  node: string;
  status: 'running' | 'stopped';
  template: boolean;
  /** What the cluster-wide list still shows after a change (see setStatus). */
  listed?: { status: 'running' | 'stopped'; until: number };
  pool?: string;
  /** While set (for example "clone" or "backup") Proxmox refuses changes. */
  lock?: string;
  config: Record<string, string | number>;
}

export interface SimState {
  nodes: Map<string, { online: boolean }>;
  vms: Map<number, SimVm>;
}

export const POOL = 'console';
export const TEMPLATE_POOL = 'templates';
export const STORAGE = 'vmpool';
export const BRIDGES = ['vmbr0', 'labnet'];

const GIB = 1024 ** 3;

function templateVm(vmid: number, name: string, extra: Record<string, string>, cloudInit = true): SimVm {
  const config: Record<string, string | number> = {
    name,
    cores: 1,
    sockets: 1,
    memory: 2048,
    scsihw: 'virtio-scsi-single',
    scsi0: `${STORAGE}:base-${vmid}-disk-0,size=32G`,
    boot: 'order=scsi0',
    net0: `virtio=BC:24:11:00:${String(vmid % 100).padStart(2, '0')}:01,bridge=labnet,mtu=1`,
    ...extra,
  };
  if (cloudInit) config['ide2'] = `${STORAGE}:vm-${vmid}-cloudinit,media=cdrom`;
  return { vmid, node: 'pve1', status: 'stopped', template: true, pool: TEMPLATE_POOL, config };
}

export function initialState(): SimState {
  const vms: SimVm[] = [
    // The real test VM. The console has no rights on it and must never try.
    {
      vmid: 101,
      node: 'pve3',
      status: 'running',
      template: false,
      config: { name: 'test-vm', cores: 2, memory: 4096, net0: 'virtio=BC:24:11:00:01:01,bridge=vmbr0', scsi0: `${STORAGE}:vm-101-disk-0,size=32G` },
    },
    templateVm(9000, 'rocky10-template', {}),
    templateVm(9001, 'two-nics-template', { net1: 'virtio=BC:24:11:00:01:02,bridge=vmbr0' }),
    templateVm(9002, 'no-cloudinit-template', {}, false),
  ];
  return {
    nodes: new Map(['pve1', 'pve3', 'pve4'].map((n) => [n, { online: true }])),
    vms: new Map(vms.map((v) => [v.vmid, v])),
  };
}

/**
 * Real Proxmox builds the cluster-wide list from status reports sent about every 10 seconds, so it lags
 * behind. The status of one VM (status/current) is always up to date.
 */
export function setStatus(vm: SimVm, status: SimVm['status'], lagMs: number): void {
  if (status !== vm.status && lagMs > 0) {
    const stillOld = vm.listed && vm.listed.until > Date.now() ? vm.listed.status : vm.status;
    vm.listed = { status: stillOld, until: Date.now() + lagMs };
  }
  vm.status = status;
}

export const listedStatus = (vm: SimVm) => (vm.listed && vm.listed.until > Date.now() ? vm.listed.status : vm.status);

export function memoryBytes(vm: SimVm): number {
  return Number(vm.config['memory'] ?? 512) * 1024 * 1024;
}

export { GIB };
