// What the server sends to the browser. The web app imports these types only (no server code reaches the browser).

export type Role = 'admin' | 'user';
export type SizeId = 'small' | 'medium' | 'large';
export type VmState =
  | 'queued' | 'creating' | 'running' | 'stopped' | 'deleting'
  | 'deleted' | 'create_failed' | 'cleanup_failed' | 'delete_failed';
export type JobKind =
  | 'create' | 'start' | 'stop' | 'delete' | 'reboot' | 'reset' | 'pause' | 'resume' | 'change_size' | 'start_at_boot'
  | 'disk_add' | 'disk_grow' | 'disk_remove' | 'snapshot_create' | 'snapshot_delete' | 'rollback' | 'firewall'
  | 'backup_create' | 'backup_delete' | 'restore';
export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
export type AuditResult = 'ok' | 'denied' | 'failed';

export interface Limits { vms: number; cores: number; memoryMb: number; diskGb: number; snapshots: number; backups: number }
export interface ErrorInfo { code: string; message: string; detail?: string }
export interface ApiErrorBody { error: ErrorInfo }

export interface Me { username: string; role: Role; mustChangePassword: boolean; limits: Limits; usage: Limits }

export interface Job {
  kind: JobKind; status: JobStatus; step: string; stepLabel: string;
  percent: number | null; queuePosition: number | null;
  failedStep: string | null; error: ErrorInfo | null;
}

export interface Vm {
  id: string; name: string; owner: string; isMine: boolean; templateName: string;
  size: SizeId; cores: number; memoryMb: number; diskGb: number;
  state: VmState; error: ErrorInfo | null; createdAt: number;
  /** Only ever true while the state is "running". */
  paused: boolean; startAtBoot: boolean;
  /** Kept by the console only; Proxmox does not see them. */
  notes: string; tags: string[];
  /** Active job, or the latest one if it failed. Otherwise null. */
  job: Job | null;
  /** Proxmox VM ID. Present only in answers to an admin. */
  proxmoxId?: number;
}

export interface Audit {
  id: number; at: number; actor: string | null; action: string;
  targetType: string | null; target: string | null;
  result: AuditResult; address: string | null; detail: string | null;
}
export interface Items<T> { items: T[] }

export interface SizeOption { id: SizeId; cores: number; memoryMb: number; diskGb: number }
export interface TemplateOption { id: number; name: string; minDiskGb: number }
export interface Options {
  sizes: SizeOption[]; templates: TemplateOption[];
  createsRunning: number; createsQueued: number; proxmoxReachable: boolean;
  /** A storage for backups is configured. */
  backupsEnabled: boolean;
}

export interface LaunchInput {
  name: string; templateId: number; size: SizeId;
  ciUser: string; password?: string; sshKeys?: string;
  /** Saved keys of the person launching. Together with pasted ones at most 5. */
  sshKeyIds?: number[];
}
export interface SshKey { id: number; name: string; fingerprint: string; createdAt: number }
export interface VmDisk { id: string; sizeGb: number; boot: boolean }
export interface VmLive {
  uptimeSeconds: number | null; cpuPercent: number | null; memoryUsedBytes: number | null; memoryTotalBytes: number | null;
  /** null while the guest agent does not answer. */
  addresses: string[] | null; disks: VmDisk[];
}
/** Rates are bytes per second. null where Proxmox has no value. */
export interface MetricPoint {
  at: number; cpuPercent: number | null; memoryPercent: number | null;
  diskRead: number | null; diskWrite: number | null; netIn: number | null; netOut: number | null;
}
export type MetricRange = 'hour' | 'day' | 'week' | 'month';
export interface VmTask { type: string; startedAt: number; endedAt: number | null; result: 'running' | 'ok' | 'failed'; detail: string | null }
/** "working": being made or removed. "unknown": the console cannot tell whether it is complete. */
export interface Snapshot { id: string; label: string; createdAt: number; diskGb: number; state: 'working' | 'ready' | 'unknown' }
/** An inbound rule. `ports` is "22" or "8000-8100", null for all; `source` is an address or address/bits, null for anywhere. */
export interface FirewallRule { protocol: 'tcp' | 'udp' | 'icmp'; ports: string | null; source: string | null; comment: string }
/**
 * `clusterFirewall`: whether rules take effect at all; null when the console cannot tell. `applied`: whether the
 * VM's firewall in Proxmox holds exactly these settings; null if none was saved or the console cannot tell.
 */
export interface Firewall { enabled: boolean; rules: FirewallRule[]; clusterFirewall: boolean | null; applied: boolean | null }
/** `missing`: the console made it, but Proxmox no longer lists it. */
export interface Backup extends Snapshot { sizeBytes: number | null; missing: boolean }
/** What an administrator sees of the cluster. A part the token may not read is null and named in `notPermitted`. */
export interface ClusterInfo {
  nodes: { name: string; online: boolean; cpuPercent: number | null; cores: number | null; memoryUsed: number | null; memoryTotal: number | null; uptimeSeconds: number | null }[];
  /** `node` is null for storage shared by all nodes. */
  storages: { name: string; node: string | null; used: number; total: number }[];
  ceph: { health: string; messages: string[]; osdsUp: number; osdsTotal: number } | null;
  clusterFirewall: boolean | null;
  notPermitted: ('nodes' | 'ceph' | 'firewall')[];
}
export interface ConsoleTicket { ticket: string; expiresInSeconds: number }

export interface AdminUser {
  id: number; username: string; role: Role; disabled: boolean; mustChangePassword: boolean;
  limits: Limits; usage: Limits; createdAt: number;
}
export interface CreatedUser { user: AdminUser; temporaryPassword: string }
export interface AdminTemplate {
  vmid: number; name: string; approved: boolean; problems: string[];
  minDiskGb: number | null; seenInProxmox: boolean;
}
export interface AdminStatus { proxmoxReachable: boolean; lastContactAt: number | null; needsAttention: Vm[] }
