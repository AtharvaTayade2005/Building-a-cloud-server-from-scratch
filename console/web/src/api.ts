import type {
  AdminStatus, AdminTemplate, AdminUser, ApiErrorBody, Audit, ConsoleTicket, CreatedUser, ErrorInfo,
  Backup, ClusterInfo, Firewall, FirewallRule, Items, LaunchInput, Limits, Me, MetricPoint, MetricRange, Options, Role, SizeId, Snapshot, SshKey, Vm, VmLive, VmTask,
} from '../../server/src/api-types.ts';

export class ApiError extends Error {
  readonly status: number;
  readonly info: ErrorInfo;
  constructor(status: number, info: ErrorInfo) {
    super(info.message);
    this.status = status;
    this.info = info;
  }
}

/** The page sets this so that a 401 from any request returns the person to the login screen. */
let onLoggedOut: () => void = () => {};
export function setLoggedOutHandler(fn: () => void): void {
  onLoggedOut = fn;
}

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

async function call<T>(method: Method, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      credentials: 'same-origin',
      // The server refuses changes that aren't JSON, which blocks forms on other websites.
      ...(method === 'GET' ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) }),
    });
  } catch {
    throw new ApiError(0, { code: 'NETWORK', message: "The console server can't be reached." });
  }
  if (response.status === 204) return undefined as T;
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const info = (data as ApiErrorBody | null)?.error ?? {
      code: 'INTERNAL', message: 'The console gave an answer this page does not understand.',
    };
    if (info.code === 'NOT_LOGGED_IN') onLoggedOut();
    throw new ApiError(response.status, info);
  }
  return data as T;
}

function query(params: Record<string, string | number | undefined>): string {
  const q = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') q.set(key, String(value));
  }
  const text = q.toString();
  return text ? `?${text}` : '';
}

const vmPath = (id: string) => `/api/vms/${encodeURIComponent(id)}`;

export interface AuditFilter { before?: number; limit?: number; actor?: string; action?: string; result?: string }

export const api = {
  login: (username: string, password: string) => call<Me>('POST', '/api/login', { username, password }),
  logout: () => call<void>('POST', '/api/logout'),
  me: () => call<Me>('GET', '/api/me'),
  changePassword: (currentPassword: string, newPassword: string) =>
    call<void>('POST', '/api/me/password', { currentPassword, newPassword }),
  options: () => call<Options>('GET', '/api/options'),
  activity: (before?: number, limit = 20) => call<Items<Audit>>('GET', `/api/activity${query({ before, limit })}`),

  vms: (scope: 'mine' | 'all') => call<Items<Vm>>('GET', `/api/vms${query({ scope })}`),
  vm: (id: string) => call<Vm>('GET', vmPath(id)),
  vmActivity: (id: string) => call<Items<Audit>>('GET', `${vmPath(id)}/activity?limit=20`),
  launch: (input: LaunchInput) => call<Vm>('POST', '/api/vms', input),
  start: (id: string) => call<Vm>('POST', `${vmPath(id)}/start`),
  stop: (id: string, mode: 'shutdown' | 'force') => call<Vm>('POST', `${vmPath(id)}/stop`, { mode }),
  remove: (id: string, confirmName: string, leaveBackups?: boolean) => call<Vm>('DELETE', vmPath(id), { confirmName, leaveBackups }),
  power: (id: string, action: 'reboot' | 'reset' | 'pause' | 'resume') => call<Vm>('POST', `${vmPath(id)}/${action}`),
  changeSize: (id: string, size: SizeId) => call<Vm>('POST', `${vmPath(id)}/size`, { size }),
  startAtBoot: (id: string, enabled: boolean) => call<Vm>('POST', `${vmPath(id)}/start-at-boot`, { enabled }),
  updateNotes: (id: string, change: { notes?: string; tags?: string[] }) => call<Vm>('PATCH', vmPath(id), change),
  live: (id: string) => call<VmLive>('GET', `${vmPath(id)}/live`),
  metrics: (id: string, range: MetricRange) => call<Items<MetricPoint>>('GET', `${vmPath(id)}/metrics${query({ range })}`),
  tasks: (id: string) => call<Items<VmTask>>('GET', `${vmPath(id)}/tasks`),
  addDisk: (id: string, sizeGb: number) => call<Vm>('POST', `${vmPath(id)}/disks`, { sizeGb }),
  growDisk: (id: string, disk: string, sizeGb: number) => call<Vm>('POST', `${vmPath(id)}/disks/${disk}/grow`, { sizeGb }),
  removeDisk: (id: string, disk: string) => call<Vm>('DELETE', `${vmPath(id)}/disks/${disk}`),
  snapshots: (id: string) => call<Items<Snapshot>>('GET', `${vmPath(id)}/snapshots`),
  takeSnapshot: (id: string, label: string) => call<Vm>('POST', `${vmPath(id)}/snapshots`, { label }),
  deleteSnapshot: (id: string, item: string) => call<Vm>('DELETE', `${vmPath(id)}/snapshots/${encodeURIComponent(item)}`),
  rollback: (id: string, item: string, confirmName: string) =>
    call<Vm>('POST', `${vmPath(id)}/snapshots/${encodeURIComponent(item)}/rollback`, { confirmName }),
  backups: (id: string) => call<Items<Backup>>('GET', `${vmPath(id)}/backups`),
  makeBackup: (id: string, label: string) => call<Vm>('POST', `${vmPath(id)}/backups`, { label }),
  deleteBackup: (id: string, item: string) => call<Vm>('DELETE', `${vmPath(id)}/backups/${encodeURIComponent(item)}`, {}),
  restore: (id: string, item: string, confirmName: string) =>
    call<Vm>('POST', `${vmPath(id)}/backups/${encodeURIComponent(item)}/restore`, { confirmName }),
  cluster: () => call<ClusterInfo>('GET', '/api/admin/cluster'),
  firewall: (id: string) => call<Firewall>('GET', `${vmPath(id)}/firewall`),
  setFirewall: (id: string, enabled: boolean, rules: FirewallRule[]) => call<Vm>('POST', `${vmPath(id)}/firewall`, { enabled, rules }),
  keys: () => call<Items<SshKey>>('GET', '/api/ssh-keys'),
  addKey: (name: string, publicKey: string) => call<SshKey>('POST', '/api/ssh-keys', { name, publicKey }),
  removeKey: (id: number) => call<{ ok: boolean }>('DELETE', `/api/ssh-keys/${id}`),
  consoleTicket: (id: string) => call<ConsoleTicket>('POST', `${vmPath(id)}/console-ticket`),

  adminStatus: () => call<AdminStatus>('GET', '/api/admin/status'),
  users: () => call<Items<AdminUser>>('GET', '/api/admin/users'),
  createUser: (input: { username: string; role: Role; limits?: Limits }) =>
    call<CreatedUser>('POST', '/api/admin/users', input),
  updateUser: (id: number, change: { disabled: boolean } | { role: Role } | { limits: Limits }) =>
    call<AdminUser>('PATCH', `/api/admin/users/${id}`, change),
  resetPassword: (id: number) => call<{ temporaryPassword: string }>('POST', `/api/admin/users/${id}/reset-password`),
  templates: () => call<Items<AdminTemplate>>('GET', '/api/admin/templates'),
  approveTemplate: (vmid: number, name: string) => call<unknown>('POST', `/api/admin/templates/${vmid}/approve`, { name }),
  withdrawTemplate: (vmid: number) => call<unknown>('POST', `/api/admin/templates/${vmid}/withdraw`),
  audit: (filter: AuditFilter) => call<Items<Audit>>('GET', `/api/admin/audit${query({ ...filter })}`),
};
