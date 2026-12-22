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
  /** Running, but frozen. */
  paused?: boolean;
  /** Settings changed while running that apply at the next start or restart. */
  pending?: Record<string, string | number>;
  /** `snapstate` "prepare": the entry is written, but its volumes were never all made. */
  snapshots?: { name: string; config: Record<string, string | number>; time: number; snapstate?: string }[];
  firewall?: SimFirewall;
  /** Disks whose removal is written down in the pending settings but not done. */
  pendingDelete?: string[];
  /** A volume is being freed: the VM's config file is locked meanwhile. */
  freeing?: boolean;
  /** When it was last started, for the uptime. */
  startedAt?: number;
  /** What the guest agent answers. `addresses` replaces the normal ones and may hold anything. */
  agent?: { down?: boolean; addresses?: string[] };
}

/** Rights given to the token on one path. `propagate`: they also apply below it. */
export interface SimAcl {
  privs: string[];
  propagate: boolean;
}

export interface SimStorage {
  /** How Proxmox reaches it, e.g. "rbd", "cephfs" or "pbs" (Proxmox Backup Server). */
  plugintype: string;
  /** What it may hold, as Proxmox writes it: "images,rootdir". */
  content: string;
  status: 'available' | 'unknown';
  shared: boolean;
  /** Bytes. */
  used: number;
  total: number;
}

export interface SimFirewall {
  options: Record<string, string | number>;
  /** The first rule wins; a new one is put here first. */
  rules: Record<string, string | number>[];
}

export interface SimBackup {
  volid: string;
  storage: string;
  vmid: number;
  notes: string;
  size: number;
  protected: boolean;
  config: Record<string, string | number>;
  firewall?: SimFirewall;
}

export interface SimState {
  backups: SimBackup[];
  ceph: { health: string; checks: string[]; osdsUp: number; osdsTotal: number };
  /** The switch in Datacenter > Firewall. Off, as on a new cluster. */
  clusterFirewall: boolean;
  version: string;
  nodes: Map<string, { online: boolean }>;
  vms: Map<number, SimVm>;
  acl: Map<string, SimAcl>;
  storages: Map<string, SimStorage>;
}

export const POOL = 'console';
export const TEMPLATE_POOL = 'templates';
export const STORAGE = 'vmpool';
export const BACKUP_STORAGE = 'cephfs';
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

const CONSOLE_POOL_PRIVS = [
  'VM.Allocate', 'VM.Audit', 'VM.PowerMgmt', 'VM.Console', 'VM.Config.CPU', 'VM.Config.Memory',
  'VM.Config.Network', 'VM.Config.Cloudinit', 'VM.Config.Disk', 'VM.Config.Options', 'Pool.Audit',
  // For features that are being added.
  'VM.Snapshot', 'VM.GuestAgent.Audit', 'VM.Backup',
];

/** An archive the console did not make. */
const foreignBackup = (vmid: number, notes: string): SimBackup => ({
  volid: `${BACKUP_STORAGE}:backup/vzdump-qemu-${vmid}-2026_01_01-00_00_00.vma.zst`,
  storage: BACKUP_STORAGE, vmid, notes, size: 4 * GIB, protected: true, config: {},
});

/**
 * What the console's API token may do (design.md section 6). `audit` adds the optional Sys.Audit, `backups` the
 * optional right to use the backup storage.
 */
function initialAcl(audit: boolean, backups: boolean): Map<string, SimAcl> {
  const give = (privs: string[], propagate = true): SimAcl => ({ privs: [...privs], propagate });
  return new Map([
    [`/pool/${POOL}`, give(CONSOLE_POOL_PRIVS)],
    [`/pool/${TEMPLATE_POOL}`, give(['VM.Audit', 'VM.Clone', 'Pool.Audit'])],
    [`/storage/${STORAGE}`, give(['Datastore.AllocateSpace', 'Datastore.Audit'])],
    ['/sdn/zones/pilot/labnet', give(['SDN.Use'])],
    ...(backups ? ([[`/storage/${BACKUP_STORAGE}`, give(['Datastore.AllocateSpace', 'Datastore.Audit'])]] as [string, SimAcl][]) : []),
    ...(audit ? ([['/nodes', give(['Sys.Audit'])], ['/', give(['Sys.Audit'], false)]] as [string, SimAcl][]) : []),
  ]);
}

export function initialState(audit = false, backups = false): SimState {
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
    version: '9.3.1',
    clusterFirewall: false,
    ceph: { health: 'HEALTH_OK', checks: [], osdsUp: 3, osdsTotal: 3 },
    nodes: new Map(['pve1', 'pve3', 'pve4'].map((n) => [n, { online: true }])),
    vms: new Map(vms.map((v) => [v.vmid, v])),
    acl: initialAcl(audit, backups),
    backups: [foreignBackup(101, 'nightly'), foreignBackup(5000, 'old owner')],
    storages: new Map([
      [STORAGE, { plugintype: 'rbd', content: 'images,rootdir', status: 'available', shared: true, used: 200 * GIB, total: 10_000 * GIB }],
      [BACKUP_STORAGE, { plugintype: 'cephfs', content: 'backup,iso,vztmpl', status: 'available', shared: true, used: 200 * GIB, total: 10_000 * GIB }],
    ]),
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
  if (status === 'running' && vm.status !== 'running') vm.startedAt = Date.now();
  vm.status = status;
  if (status === 'stopped') delete vm.paused;
}

/** As Proxmox's list does, a paused VM is shown as "paused". */
export const listedStatus = (vm: SimVm): string => {
  if (vm.paused) return 'paused';
  return vm.listed && vm.listed.until > Date.now() ? vm.listed.status : vm.status;
};

/** What a start or restart does with waiting changes. */
export function applyPending(vm: SimVm): void {
  Object.assign(vm.config, vm.pending);
  delete vm.pending;
}

export function memoryBytes(vm: SimVm): number {
  return Number(vm.config['memory'] ?? 512) * 1024 * 1024;
}

export { GIB };
