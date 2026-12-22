# Implementation plan: connect to real Proxmox, and per-VM features (console v1.1)

All paths are relative to the repo root. `S` = `console/server/src`, `T` = `console/server/test`, `W` = `console/web/src`.

## 1. Overview

1. **Connect:** a read-only `preflight` command and a safe way to run the console on the Windows ARM laptop.
2. **Features:** the Proxmox VM panels for a user's own VMs, with AWS-like wording.
3. **Cluster page:** read-only, admin only, optional.

**Fixed rules.** Nobody working on this can reach the real servers, so everything is tested against `console/sim`, and the docs must say so. VM 101 is never touched. Never commit addresses, tokens, passwords or `.env` files. Don't edit `docs/PROGRESS.md`. No pull request. No new npm dependencies.

### 1.1 Proxmox facts this plan relies on

These were read on 22 Dec 2026 from the `master` branch of Proxmox's GitHub mirrors, through a page-summarising tool. They were not checked against the installed 9.3.1 packages.

| # | Fact | Source |
|---|---|---|
| F1 | `reboot`, `reset`, `suspend`, `resume` are POST under `/status/`, need `VM.PowerMgmt` and return a UPID. Suspend to disk needs more rights and is not used. Reboot of a paused VM: "VM is paused - cannot shutdown" | qemu-server `API2/Qemu.pm` |
| F2 | Snapshot create and delete need `VM.Snapshot`. Rollback needs `VM.Snapshot` **or** `VM.Snapshot.Rollback`, plus `VM.PowerMgmt` if it starts or stops the VM. All return a UPID | same |
| F3 | Rollback **keeps the current `description`** and `unusedN` entries. Everything else comes from the snapshot. Disks that the snapshot lacks become `unusedN` | pve-guest-common `AbstractConfig.pm` |
| F4 | `delete=<disk>` with `force=1` frees the volume (`VM.Config.Disk` and `Datastore.AllocateSpace`). It dies with "volume is still in use (snapshot?)" if a snapshot has it. Without `force` the disk becomes `unusedN` | qemu-server `QemuServer.pm` |
| F5 | Config changes on a running VM may stay "pending" and apply at the next start or reboot. `digest` refuses a change made on an outdated copy | `API2/Qemu.pm` |
| F6 | Agent `network-get-interfaces` is GET and needs `VM.GuestAgent.Audit`. Result: `{result: [...]}` | `API2/Qemu/Agent.pm` |
| F7 | VM firewall rules and options: read `VM.Audit`, change `VM.Config.Network`. New rules go to position 0. Defaults: `enable=0`, `macfilter=1`, in `DROP`, out `ACCEPT`. Cluster-level security groups need `Sys.Modify` on `/` | pve-firewall `Firewall.pm`, `API2/Firewall/*` |
| F8 | With `firewall=1` on a card, port isolation is still applied, on the `fwpr` port | pve-common `Network.pm`, pve-network `Zones/Plugin.pm` |
| F9 | vzdump needs `VM.Backup` on the VM and `Datastore.AllocateSpace` on the storage. `remove` defaults to 1 (prunes). `protected` and `notes-template` are accepted | pve-manager `API2/VZDump.pm`, pve-guest-common `VZDump/Common.pm` |
| F10 | Listing or deleting a backup needs `Datastore.AllocateSpace` and `VM.Backup` on `/vms/<owner VM>`, so VM 101's backups stay out of reach | pve-storage `Content.pm`, `Storage.pm` |
| F11 | Restore over a VM is `POST /nodes/{n}/qemu` with `archive`, `force=1`. The VM must be stopped. Description and firewall file come from the backup | `API2/Qemu.pm`, `QemuServer.pm` |
| F12 | `GET /access/permissions` lets a token dump its own rights as `{path: {priv: propagate}}`, including `/vms/N` for pool members | pve-access-control |
| F13 | A token without `Sys.Audit` sees only its own tasks. Filters `vmid` and `since` exist | `API2/Tasks.pm` |
| F14 | Node CPU, memory and uptime need `Sys.Audit` on `/nodes/<n>`. Ceph status needs `Sys.Audit` or `Datastore.Audit` on `/`. Cluster firewall options need `Sys.Audit` on `/` | pve-manager, pve-firewall |
| F15 | Node certificates name the node's **IP**, its short name and full name, so `https://<address>:8006` passes the certificate check | pve-cluster `Setup.pm` |
| F16 | The cluster list shows `qmpstatus` (`paused`, ...), while `status/current` has both `status` and `qmpstatus` | `pvestatd.pm` |
| F17 | better-sqlite3 13.2.0 contains `prebuilds/win32-arm64.node`. The lockfile has win32-arm64 builds of TypeScript, rolldown and lightningcss. `npm ci` without `--ignore-scripts` would try to compile | checked in `console/node_modules` and the lockfile |

**UNVERIFIED** (the simulator copies the assumption, `testing.md` lists it): `rrddata` needs only `VM.Audit`; the digest error text "detected modified configuration"; a protected backup must be unprotected before deletion; at most 5 protected backups per VM without `Datastore.Allocate`; what a failed restore leaves behind; the VNet appearing in `/nodes/{n}/network?type=any_bridge`; an API token working on `vncwebsocket`.

### 1.2 Decisions

- **Decision: no live VM-screen check in preflight.** It would need a running VM that passes the guard, and opening the screen in the browser is then the same test. The docs name that click as the first check.
- **Decision: run on the laptop with plain Node** at `http://127.0.0.1:8080`, `LISTEN_HOST=127.0.0.1`. `config.ts` already allows this. No "ignore certificate" switch exists or is added.
- **Decision: notes and tags live only in our database.** Then they cannot break or forge the marker in the Proxmox description. They don't show in the Proxmox UI, and the docs say so.
- **Decision: the set of disks can change only while the VM has no snapshots.** Rollback then never leaves unused disks and never blocks on F4. Growing a disk is allowed.
- **Decision: snapshots are disk-only** (`vmstate=0`). Rollback, restore, size change and disk removal need a stopped VM.
- **Decision: after rollback or restore the VM keeps its current size, start-at-boot and firewall settings.** Only the disks go back. A `normalise` step writes the settings again.
- **Decision: every start and reboot re-checks** network (current *and* pending), CPU and memory against our database.
- **Decision: security group = a per-VM list of inbound rules**, stored by us and written to the VM firewall. Shared Proxmox groups would need a near-root right (F7). Once used, the MAC filter is always on. "Off" means "allow all inbound", not "firewall removed".
- **Decision: backups are protected, and their number is limited.** The existing nightly job keeps only 3 backups per VM and would otherwise prune the user's. They are found by a random ID in their notes, **never by VM number alone**, because numbers are reused.
- **Decision: deleting a VM deletes its console backups first.** The right to delete them disappears with the VM (F10).
- **Decision: backup, restore and rollback get their own lane, one at a time**, so hours of slow storage work can't block Start and Stop.
- **Decision: a request that must not run twice (reboot, reset) is never re-sent** after a lost reply. The job fails with `ACTION_UNKNOWN`.
- **Decision: SSH key pairs = saved public keys.** The private key is made on the user's computer with `ssh-keygen` and never reaches the server.
- **Decision: database version 2 removes the `CHECK` on `jobs.kind`**, so new kinds don't need another table rebuild. `insertJob` with a TypeScript type is the only writer.

### 1.3 Out of scope (document these with the reason)

Nodes, storage, networks/SDN, HA, Proxmox users: these need `Sys.Modify`, `Datastore.Allocate`, `SDN.Allocate` or `Permissions.Modify`, so a stolen token could take over the cluster. Also out: migration, ISO/CD-ROM, hardware type, more network cards, PCI/USB, converting to a template, RAM snapshots, suspend to disk, S3, Terraform, CLI.

### 1.4 Privileges

| Path / role | Added privilege | Needed for | If missing |
|---|---|---|---|
| `/pool/<console pool>`, `ConsoleVM` | `VM.Snapshot` | snapshots, rollback | preflight WARN, action gives `MISSING_PERMISSION` |
| same | `VM.GuestAgent.Audit` | show the IP address (read-only) | WARN, address not shown |
| same | `VM.Backup` (optional) | backups, restore | WARN only if `PVE_BACKUP_STORAGE` is set |
| `/storage/<backup storage>`, `ConsoleStorage` | existing role, new path (optional) | write and list backups | same |
| `/nodes`, new role `ConsoleAudit` = `Sys.Audit` (optional) | node CPU, memory, uptime | cluster page shows "not permitted" |
| `/` with `--propagate 0`, `ConsoleAudit` (optional) | Ceph health, "is the cluster firewall on" | same |

`Sys.Audit` changes nothing, but on `/nodes` it also lets the token read all node tasks. Say that in the docs.

## 2. File structure

```
console/
├── .env.example                      [MODIFY] new optional settings, each comment on its own line
├── scripts/setup-local.mjs           [CREATE] makes the laptop's settings folder
├── scripts/demo.mjs                  [MODIFY] backups on, audit rights in the simulator
├── e2e/run.mjs                       [MODIFY] section 6.4
├── server/src/
│   ├── preflight.ts                  [CREATE] command-line entry
│   ├── services/preflight.ts         [CREATE] checks
│   ├── services/preflight-permissions.ts [CREATE] pure rights check
│   ├── services/quota.ts             [CREATE] one limit check, moved out of launch()
│   ├── services/vm-actions.ts        [CREATE] requests for all new VM actions
│   ├── services/vm-live.ts           [CREATE] guarded live reads
│   ├── services/cluster.ts           [CREATE] cluster page
│   ├── services/{templates,vms,monitor,users}.ts [MODIFY]
│   ├── security/ssh-keys.ts          [CREATE] key parsing (moved from routes/vms.ts), fingerprint
│   ├── db/schema.ts, db/open.ts      [MODIFY] migrations
│   ├── db/snapshots.ts, db/backups.ts, db/ssh-keys.ts [CREATE] small queries
│   ├── db/{jobs,users,vms}.ts        [MODIFY]
│   ├── proxmox/{client,guard,parse,types}.ts [MODIFY]
│   ├── jobs/run-task.ts              [CREATE] send, wait, survive a lost reply
│   ├── jobs/{actions,config,disks,snapshots,firewall,backups}.ts [CREATE]
│   ├── jobs/{runner,outcome,power,create,delete,wait-task}.ts [MODIFY]
│   ├── routes/vm-features.ts, routes/keys.ts [CREATE]
│   ├── routes/{vms,admin,misc}.ts    [MODIFY]
│   └── app.ts, config.ts, errors.ts, api-types.ts [MODIFY]
├── server/test/                      [CREATE] preflight, setup-local, migration, vm-actions, disks,
│                                       snapshots, firewall, backups, live, keys, cluster (*.test.ts)
├── sim/src/{acl,state,api,control,index,cli}.ts [MODIFY]; sim/src/features.ts [CREATE]
├── sim/test/features.test.ts         [CREATE]
└── web/src/
    ├── pages/VmDetails.tsx           [MODIFY] header, actions, tabs
    ├── pages/vm/{Overview,Monitoring,Storage,Security,Snapshots,History}.tsx [CREATE]
    ├── pages/{SshKeys,Cluster}.tsx   [CREATE]
    ├── components/{Tabs,LineChart}.tsx [CREATE]
    └── App, Layout, api, messages, actions, format, styles.css, Launch, Users, Dashboard, StateBadge [MODIFY]
docs/console/connect.md               [CREATE]
docs/console/{install,design,testing,user-guide,how-it-works}.md, diagrams/proxmox-connection.md [MODIFY]
```

## 3. Interfaces and signatures

### 3.1 Configuration (`S/config.ts`)

Add to `Config`: `pveBackupStorage?: string` from `PVE_BACKUP_STORAGE` (unset = backups off; must match `/^[a-z][a-z0-9._-]*$/i`). Add to `defaultLimits`: `snapshots` (`DEFAULT_MAX_SNAPSHOTS`, default 4) and `backups` (`DEFAULT_MAX_BACKUPS`, default 2), both 0 to 10,000.

### 3.2 Database

Keep the current `SCHEMA` text unchanged as version 1. Add to `schema.ts`: `export const SCHEMA_VERSION = 2; export const MIGRATIONS: readonly string[] = [V1_TO_V2];`

`openDb(path)`: if `user_version` is 0, run `SCHEMA`. Then run each missing migration in its own `immediate` transaction, each ending in `PRAGMA user_version = n`. New and upgraded databases therefore take the same path. **Before migrating a database that already had data** (version 1 or higher), create an empty `<path>.v<old>-<Date.now()>.bak` with mode 0600 and `VACUUM INTO` it. If that fails, throw and migrate nothing.

```sql
-- V1_TO_V2
ALTER TABLE users ADD COLUMN max_snapshots INTEGER NOT NULL DEFAULT 4 CHECK (max_snapshots >= 0);
ALTER TABLE users ADD COLUMN max_backups INTEGER NOT NULL DEFAULT 2 CHECK (max_backups >= 0);
ALTER TABLE vms ADD COLUMN paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0,1));
ALTER TABLE vms ADD COLUMN start_at_boot INTEGER NOT NULL DEFAULT 0 CHECK (start_at_boot IN (0,1));
ALTER TABLE vms ADD COLUMN notes TEXT NOT NULL DEFAULT '';
ALTER TABLE vms ADD COLUMN tags TEXT NOT NULL DEFAULT '[]';
ALTER TABLE vms ADD COLUMN firewall TEXT;              -- JSON {enabled, rules}; NULL = never used
CREATE TABLE snapshots (
  id INTEGER PRIMARY KEY, public_id TEXT NOT NULL UNIQUE, vm_id INTEGER NOT NULL REFERENCES vms(id),
  pve_name TEXT NOT NULL, label TEXT NOT NULL, disk_gb INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('working','ready','unknown')), created_at INTEGER NOT NULL,
  UNIQUE (vm_id, pve_name)
) STRICT;
CREATE TABLE backups (
  id INTEGER PRIMARY KEY, public_id TEXT NOT NULL UNIQUE, vm_id INTEGER NOT NULL REFERENCES vms(id),
  storage TEXT NOT NULL, volid TEXT UNIQUE, label TEXT NOT NULL, disk_gb INTEGER NOT NULL,
  disks TEXT NOT NULL, size_bytes INTEGER,             -- disks: JSON names, e.g. ["scsi0","scsi1"]
  state TEXT NOT NULL CHECK (state IN ('working','ready','unknown')), created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE ssh_keys (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), name TEXT NOT NULL COLLATE NOCASE,
  public_key TEXT NOT NULL, fingerprint TEXT NOT NULL, created_at INTEGER NOT NULL, UNIQUE (user_id, name)
) STRICT;
CREATE TABLE jobs_new ( /* the v1 columns and table CHECK on secret, WITHOUT the CHECK on kind */ ) STRICT;
INSERT INTO jobs_new SELECT * FROM jobs;               -- same column order
DROP TABLE jobs; ALTER TABLE jobs_new RENAME TO jobs;  -- nothing references jobs
/* recreate jobs_one_active and jobs_upid exactly as in v1 */
PRAGMA user_version = 2;
```

A snapshot or backup row in **any** state counts towards the limit. The row is deleted only when Proxmox confirms the thing is gone, or never existed.

### 3.3 API types and routes

```ts
export interface Limits { vms; cores; memoryMb; diskGb; snapshots; backups }         // all number, all required
export type JobKind = 'create'|'start'|'stop'|'delete'|'reboot'|'reset'|'pause'|'resume'|'change_size'|'start_at_boot'
  |'disk_add'|'disk_grow'|'disk_remove'|'snapshot_create'|'snapshot_delete'|'rollback'|'firewall'
  |'backup_create'|'backup_delete'|'restore';
// Vm gains: paused: boolean; startAtBoot: boolean; notes: string; tags: string[]
// Options gains: backupsEnabled: boolean.  LaunchInput gains: sshKeyIds?: number[]
export interface VmDisk { id: string; sizeGb: number; boot: boolean }
export interface VmLive { uptimeSeconds: number | null; cpuPercent: number | null; memoryUsedBytes: number | null;
  memoryTotalBytes: number | null; addresses: string[] | null; disks: VmDisk[] } // addresses null = agent not answering
export interface MetricPoint { at: number; cpuPercent: number | null; memoryPercent: number | null;
  diskRead: number | null; diskWrite: number | null; netIn: number | null; netOut: number | null } // bytes per second
export interface VmTask { type: string; startedAt: number; endedAt: number | null; result: 'running'|'ok'|'failed'; detail: string | null }
export interface Snapshot { id: string; label: string; createdAt: number; diskGb: number; state: 'working'|'ready'|'unknown' }
export interface Backup extends Snapshot { sizeBytes: number | null; missing: boolean }
export interface FirewallRule { protocol: 'tcp'|'udp'|'icmp'; ports: string | null; source: string | null; comment: string }
export interface Firewall { enabled: boolean; rules: FirewallRule[]; clusterFirewall: boolean | null } // null = cannot tell
export interface SshKey { id: number; name: string; fingerprint: string; createdAt: number }
export interface ClusterInfo {
  nodes: { name: string; online: boolean; cpuPercent: number|null; cores: number|null; memoryUsed: number|null; memoryTotal: number|null; uptimeSeconds: number|null }[];
  storages: { name: string; node: string | null; used: number; total: number }[];   // node null = shared
  ceph: { health: string; messages: string[]; osdsUp: number; osdsTotal: number } | null;
  clusterFirewall: boolean | null; notPermitted: ('nodes'|'ceph'|'firewall')[] }
```

All `/api/vms/:id...` routes get the VM through `loadVmFor` (`view` for GET, `control` for changes). A foreign or unknown VM gives the same 404. Every body uses `z.strictObject`. Job routes answer 202 with the `Vm`.

| Route | Body or query | Job kind, or answer |
|---|---|---|
| POST `.../reboot`, `/reset`, `/pause`, `/resume` | `{}` | same name |
| POST `.../size` | `{size}` | `change_size` |
| POST `.../start-at-boot` | `{enabled}` | `start_at_boot` |
| PATCH `/api/vms/:id` | `{notes?}` up to 2000 characters, `{tags?}` up to 10 of `/^[a-z0-9][a-z0-9_-]{0,23}$/`; at least one | 200 `Vm`, no job |
| GET `.../live`, `.../tasks` | | `VmLive`, `Items<VmTask>` |
| GET `.../metrics` | `range=hour\|day\|week\|month` | `Items<MetricPoint>` |
| POST `.../disks` | `{sizeGb}` 1 to 1000 | `disk_add` |
| POST `.../disks/:disk/grow` | `{sizeGb}` new total | `disk_grow` |
| DELETE `.../disks/:disk` | `{}` | `disk_remove` |
| GET, POST `.../snapshots` | POST `{label}` 1 to 60 printable characters | list; `snapshot_create` |
| DELETE `.../snapshots/:item` | `{}` | `snapshot_delete` |
| POST `.../snapshots/:item/rollback` | `{confirmName}` | `rollback` |
| GET, POST `.../backups`; DELETE `.../backups/:item`; POST `.../backups/:item/restore` | as for snapshots | `backup_*`, `restore` |
| GET, POST `.../firewall` | `{enabled, rules}` at most 20 rules | `Firewall`; `firewall` |
| GET, POST `/api/ssh-keys`; DELETE `/api/ssh-keys/:id` | `{name, publicKey}` | 200, 201, 200 |
| GET `/api/admin/cluster` | | `ClusterInfo` |

`:disk` must match `/^scsi([0-9]|[12][0-9]|30)$/`, else 404 `DISK_NOT_FOUND`. `:item` is looked up with `WHERE public_id = ? AND vm_id = ?`. Firewall `ports` is `22` or `8000-8100` (1 to 65535, low to high), null = all, and must be null for icmp. `source` is an IPv4 address or `address/0-32`; `0.0.0.0/0` is stored as null. Names such as `+ipset` or `dc/x` are refused. Comments stay in our database.

### 3.4 Proxmox client (`S/proxmox/client.ts`)

`PveUnreachable` gains `readonly code?: string` (Node's error code). Move the constructor call out of `app.ts` into `export function clientFor(config: Config): ProxmoxClient`; the server and preflight both use it, so they behave identically.

```ts
// reads
version(): Promise<{ version: string }>;                                  // GET /version
permissions(): Promise<Record<string, Record<string, number>>>;           // GET /access/permissions
listPools(): Promise<string[]>;                                           // GET /pools
listStorages(): Promise<StorageInfo[]>;                                   // GET /cluster/resources?type=storage
listNodeStats(): Promise<NodeStats[]>;                                    // GET /nodes, optional fields kept
listBridges(node: string): Promise<string[]>;                             // GET /nodes/{n}/network?type=any_bridge
cephStatus(): Promise<{ health: string; messages: string[]; osdsUp: number; osdsTotal: number }>; // picks fields; never forwards the raw answer (it holds addresses)
clusterFirewallOn(): Promise<boolean>;                                    // GET /cluster/firewall/options, enable > 0
getConfig(node: string, vmid: number, pending?: boolean): Promise<VmConfig>; // pending = without current=1
// reads that need a ManagedVm, so a reused VM number can't leak someone else's data
usage(vm: ManagedVm): Promise<{ uptime: number; cpu: number; mem: number; maxmem: number }>;
agentAddresses(vm: ManagedVm): Promise<string[] | null>;                  // null on any PveError
metrics(vm: ManagedVm, timeframe: 'hour'|'day'|'week'|'month'): Promise<MetricPoint[]>;
tasksOf(vm: ManagedVm, node: string, sinceSeconds: number): Promise<VmTask[]>;
listSnapshots(vm: ManagedVm): Promise<string[]>;                          // without "current"
listBackups(vm: ManagedVm, storage: string): Promise<{ volid: string; notes: string; size: number }[]>; // content=backup&vmid=
firewallRules(vm: ManagedVm): Promise<PveRule[]>;
// changes
reboot(vm: ManagedVm, timeoutS: number): Promise<string>;  reset/suspend/resume(vm: ManagedVm): Promise<string>;
createSnapshot/deleteSnapshot/rollback(vm: ManagedVm, name: string): Promise<string>;  // vmstate=0; start=0
backup(vm: ManagedVm, storage: string, note: string): Promise<string>;    // vmid, mode=snapshot, compress=zstd, remove=0, protected=1, notes-template
unprotectBackup(vm: ManagedVm, volid: string): Promise<void>;             // PUT content/{volid} protected=0
deleteBackup(vm: ManagedVm, volid: string): Promise<string>;
restore(vm: ManagedVm, volid: string): Promise<string>;                   // vmid, archive, force=1, storage, start=0; never `pool`
setFirewallOptions(vm: ManagedVm, o: Record<string, string>): Promise<void>;
addFirewallRule(vm: ManagedVm, r: Record<string, string>): Promise<void>;
deleteFirewallRule(vm: ManagedVm, pos: number, digest: string): Promise<void>;
```

`agentAddresses`: the guest controls this data. Keep only values `net.isIP` accepts, drop loopback and link-local, at most 8. `unprotectBackup` and `deleteBackup` throw unless the volid contains `vzdump-qemu-<vm.vmid>-`.

**Guard:** `getStatus` also returns `qmpstatus`; `ManagedVm` gains `readonly paused: boolean`. **parse.ts:** add `memoryMb(c): number` (accepts `2048` and `current=2048`; also use it in `create.ts` `verify`), `bootDisks(c): string[]`, `withFirewall(net0: string): string` (keeps the MAC and every other option, sets `firewall=1`).

### 3.5 Preflight

```ts
export type Level = 'PASS' | 'WARN' | 'FAIL';
export interface Finding { level: Level; check: string; message: string; fix?: string }
export type ReadOnlyPve = Pick<ProxmoxClient, 'version'|'permissions'|'listPools'|'listStorages'|'listVms'|'listNodes'|'listBridges'|'getConfig'|'isVmidFree'>;
export async function runPreflight(config: Config, client: ReadOnlyPve, emit: (f: Finding) => void): Promise<boolean>; // true = no FAIL
export function explainConnection(err: unknown): Finding;                         // services/preflight.ts
export function checkPermissions(p: Record<string, Record<string, number>>, config: Config, poolOf: ReadonlyMap<number, string>): Finding[];
```

`S/preflight.ts` calls `loadConfig(process.env)`, runs the checks and exits 0 (no FAIL), 1 (a FAIL or bad settings) or 2 (it crashed). Every line goes through `redact` with the token secret and `APP_SECRET`. It never opens the database and sends only GET requests. `inspectTemplate(config, vm, c): Inspection` becomes an exported pure function that `TemplateService.inspect` also uses.

```text
PASS  Proxmox answers      Version 9.3.1.
WARN  Template             No template is in the pool "cloud-templates" yet.
      Fix: docs/console/install.md, step 2. Launching VMs is blocked until then; the other checks are still valid.
Result: 0 problems, 1 warning. Nothing was changed in Proxmox.
```

| Order | Check | FAIL | WARN |
|---|---|---|---|
| 1 | Settings | each `ConfigError` line; CA file without `BEGIN CERTIFICATE` | `PUBLIC_URL` is http and `LISTEN_HOST` isn't loopback |
| 2 | Connection (stop here on FAIL) | refused, timeout, unknown name; unknown CA; certificate made for another name; 401 = token | |
| 3 | Version | major below 9, or unreadable | major above 9: not known to this console |
| 4 | Pools | either pool not in `/pools` | |
| 5 | Permissions | rules below | rules below |
| 6 | Storage | `PVE_STORAGE` not listed, not available, or without `images`; a set backup storage missing or without `backup` | less than 100 GB free |
| 7 | Network | | `VM_NETWORK` not shown on an online node |
| 8 | Template | a template exists and has problems (list them) | none yet |
| 9 | VM numbers | none of `VMID_MIN`..`+9` and `VMID_MAX` is free | some are taken |

A later check that hits an unexpected `PveError` emits FAIL with Proxmox's message and the run continues.

**Permission rules** (each names the path, the privileges and the `pveum` command that fixes it):

- Missing v1 privilege: FAIL. Missing optional privilege (1.4): WARN naming the feature that won't work.
- `/vms`, or `/vms/<n>` for a protected number, with **any** privilege: FAIL. `/vms/<n>` outside the two pools: FAIL.
- Console pool and its VMs: extra privileges WARN, except `Permissions.Modify`, `Pool.Allocate`, `VM.GuestAgent.Unrestricted`, `VM.GuestAgent.FileRead`, `VM.GuestAgent.FileWrite`: FAIL.
- Template pool and its VMs: anything beyond `VM.Audit`, `VM.Clone`, `Pool.Audit` that isn't `*.Audit`: FAIL.
- `/storage/<allowed>`: `Datastore.Allocate` FAIL, other extras WARN.
- `SDN.Use` on `/sdn/zones/<any>/<VM_NETWORK>`: PASS. Only on the zone or `/sdn`: WARN, too broad. Also on another network or `localnetwork`: FAIL.
- Any other path: only `*.Audit` WARN, anything else FAIL. `/nodes*` and `/` with `Sys.Audit` are expected. If `/` has `Sys.Audit` with propagate 1, give one WARN and then ignore `Sys.Audit` on all other paths.

### 3.6 Laptop setup (`console/scripts/setup-local.mjs`)

`node scripts/setup-local.mjs --dir <folder> --address <PVE_NODE_ADDRESS> --ca <pve-root-ca.pem> [--port 8080] [--token-id console@pve!web]`

It refuses a non-empty folder, and a folder inside a git working tree (walk up looking for `.git`). It asks for the token secret without showing it, or reads the first line of standard input when that isn't a terminal. It checks that the secret is a UUID and the CA file is PEM. Then it writes, with mode 0600: `app_secret`, `admin_password`, `pve_token_secret`, `pve-ca.pem` and `console.env` (double-quoted absolute paths with **forward slashes**, `DATA_DIR=<dir>/data`, `LISTEN_HOST=127.0.0.1`, pools as in `install.md`). It prints the two next commands and where the admin password is, never a secret. Reason for a script: PowerShell can write text files as UTF-16, which would make a pasted secret unreadable.

### 3.7 Services

```ts
// quota.ts: call inside the transaction. Throws 409 QUOTA_EXCEEDED with the v1 wording ("This needs X ...; your limit is Y.")
export function requireQuota(db: Database, owner: UserRow, extra: Partial<Limits>): void;
```
Only resources with `extra > 0` are checked, so someone over a lowered limit can still shrink. `usageOf` adds `snapshots` and `backups` counts of the owner's VMs. The **VM owner's** limits are always used, also when an admin acts.

```ts
export class VmActions {
  power(user, vm, kind: 'reboot'|'reset'|'pause'|'resume', address): JobRow;
  changeSize(user, vm, size: SizeId, address): JobRow;      setStartAtBoot(user, vm, enabled: boolean, address): JobRow;
  addDisk(user, vm, sizeGb: number, address): Promise<JobRow>;
  growDisk(user, vm, disk: string, sizeGb: number, address): Promise<JobRow>;
  removeDisk(user, vm, disk: string, address): Promise<JobRow>;
  createSnapshot(user, vm, label: string, address): JobRow; deleteSnapshot/rollback(user, vm, itemId: string, address): JobRow;
  setFirewall(user, vm, f: { enabled: boolean; rules: FirewallRule[] }, address): JobRow;
  createBackup(user, vm, label: string, address): Promise<JobRow>;  deleteBackup(user, vm, itemId: string, address): JobRow;
  restore(user, vm, itemId: string, address): Promise<JobRow>;
  setNotes(user, vm, change: { notes?: string; tags?: string[] }, address): VmRow;
}   // user: UserRow, vm: VmRow, address: string throughout
```

All job methods go through one private `submit()`: one `immediate` transaction that reloads the VM row, checks no active job (`VM_BUSY`), checks the state (`WRONG_STATE`), checks limits, **reserves**, inserts the row and job, and writes the audit entry. Then `ctx.wake()`. Async methods first read the live config through `assertManaged` (map `GuardError` to 409 `NOT_OUR_VM`), then call `submit()`. Heavy actions (snapshot, rollback, backup, restore) share a limiter of 30 per user per hour.

| Action | Allowed state | Reserve / refuse |
|---|---|---|
| reboot, reset, pause, shutdown | running, not paused | |
| resume | running and paused | |
| force stop, delete | as in v1, also when paused | |
| change_size | stopped | cores and memory = max(old, new); choosing the same size is allowed and repairs a mismatch |
| disk_add | running or stopped, not paused | +sizeGb; `HAS_SNAPSHOTS`; `TOO_MANY_DISKS` above 4 extra |
| disk_grow | same | +(new - current); not larger = `INVALID_INPUT` |
| disk_remove | stopped | `HAS_SNAPSHOTS`, `BOOT_DISK`, `DISK_NOT_FOUND`; released only at the end |
| snapshot_create | running or stopped, not paused | +1 snapshot; row `working`; `pve_name` = `c` + 16 random hex digits |
| rollback | stopped, item `ready` | disk = max(current, snapshot's `disk_gb`) |
| backup_create | running or stopped, not paused | +1 backup, at most 5 per VM; `BACKUPS_OFF` if unset |
| restore | stopped, item `ready` | `HAS_SNAPSHOTS`; `DISKS_CHANGED` unless every current disk is in the backup; disk = max(...) |
| delete snapshot/backup, firewall, start_at_boot | running or stopped, not paused | |

`setFirewall` saves the wanted rules in `vms.firewall` in the same transaction. The job makes Proxmox match.

```ts
// vm-live.ts: each calls assertManaged first; GuardError -> 409 NOT_OUR_VM
liveOf(ctx: Context, vm: VmRow): Promise<VmLive>;  metricsOf(ctx, vm, range): Promise<MetricPoint[]>;  tasksOf(ctx, vm): Promise<VmTask[]>;
// cluster.ts: each part on its own; HTTP 403 -> null and an entry in notPermitted
clusterInfo(ctx: Context): Promise<ClusterInfo>;
```
`tasksOf` asks every online node with `since` = the VM's creation time, so a former user of the same VM number never shows up. It returns no user names, node names or UPIDs, newest first, at most 50. A node that doesn't answer is skipped.

### 3.8 Jobs

**`run-task.ts`**

```ts
export interface TaskSpec {
  failure: ErrorCode; minutes: number;
  /** Proxmox already shows the wanted result. Leave out if that cannot be seen. */
  done?: (vm: ManagedVm) => Promise<boolean>;
  /** Sends once. Returns a UPID, or null for an immediate change. */
  send: (vm: ManagedVm) => Promise<string | null>;
  repeatable: boolean;
}
export async function runTask(ctx: JobCtx, job: JobRow, spec: TaskSpec): Promise<void>;
```

Loop until the deadline:
1. `job.upid` set: `waitTask`. OK: clear `upid` and `submitted_at`, return. Failed: clear them; if `done` is true return, else `JobFailure(failure, exit)`. Timeout: `stopTask`, wait up to 5 minutes, then `JobFailure`.
2. `vm = guard(...)`. If locked and `submitted_at` is null: `JobFailure(failure, 'VM is locked (...)')`, which becomes `VM_LOCKED`. If locked and `submitted_at` is set, it's probably our own work: sleep and loop.
3. `done(vm)` true: clear and return.
4. `submitted_at` set: if not `repeatable`, throw `JobFailure('ACTION_UNKNOWN')`. If younger than `reconcileWaitMs`, sleep and loop. After 3 sends, fail.
5. Save `submitted_at`, call `send`, save the UPID. If `send` returned null, clear and return (or loop to `done` when present).
6. `PveUnreachable`: keep `submitted_at` if `maybeSent`, else clear it; sleep, loop. A `PveError` matching `/detected modified configuration/`: clear, loop.

This makes every kind continue after a crash at any point. The number of sends is kept in `JobOptions.sends`.

**Other shared parts**
- `runner.ts`: lanes `create` (as v1), `power` (4), `slow` (1: `backup_create`, `restore`, `rollback`).
- `Outcome` gains `paused?: boolean`, `vmPatch?: Partial<Pick<VmRow,'cores'|'memory_mb'|'disk_gb'|'size'|'start_at_boot'>>` and `also?: (db: Database) => void`, all applied inside the existing transaction. `setVmState` gets a last parameter `paused = false`; `power()` and `submit()` pass the current value. When a VM becomes `deleted` or `create_failed`, its snapshot and backup rows are removed.
- `syncFromConfig(ctx, job, which: 'all'|'disk'): Promise<vmPatch | undefined>` in `jobs/config.ts` reads the real config when a job ends, on success **and** failure, and returns the real sizes. `size` changes only if cores and memory match a known size. If an `unusedN` exists, `disk_gb` is never lowered. If the config can't be read, return undefined: the larger reservation stays.
- `power.ts`: rename `requireAllowedNetwork` to `requireSafeConfig`. It checks current and pending config: every card on `VM_NETWORK` (`NETWORK_NOT_ALLOWED`), then `cores x sockets <= row.cores` and `memoryMb <= row.memory_mb` (`SIZE_MISMATCH`). Used by start, reboot and create.
- `describeError`: a `PveError` with status 403 becomes `MISSING_PERMISSION`.
- `JobOptions` gains `size`, `onboot`, `disk`, `sizeGb`, `volid`, `itemId`, `sends`.

| Kind | Steps | How it works; `done`; repeatable | Failure state |
|---|---|---|---|
| reboot | reboot | `requireSafeConfig`, `POST status/reboot`; not repeatable; a timeout in the exit text gives `SHUTDOWN_TIMEOUT` | real state, `POWER_FAILED` |
| reset | reset | not repeatable | same |
| pause, resume | pause, resume | done: `vm.paused` is as wanted; repeatable | same |
| change_size | apply_config | `setConfig {cores, sockets: 1, memory}`; done: config matches; repeatable; sync all | stopped, `CONFIGURE_FAILED` |
| start_at_boot | apply_config | `setConfig {onboot}`; same | real state |
| disk_add | disk | pick the first free `scsi1..scsi30`, **save it**, `setConfig {[slot]: '<storage>:<GB>', digest}`; done: slot exists; repeatable; sync all | real state, `DISK_FAILED` |
| disk_grow | disk | `growDisk(ctx, job, disk, sizeGb)`, extracted from `create.ts` `resize()` (absolute size, so never grown twice); sync all | same |
| disk_remove | disk | re-check: no live snapshots, not a boot disk; save the volid; `setConfig {delete: disk, force: 1, digest}`; if that volid now shows as `unusedN`, delete that entry too; done: volid is nowhere in the config; never touch another `unusedN` | same |
| snapshot_create | snapshot | done: name in `listSnapshots`; row `ready` | not in the list: row removed; unclear: `unknown`. `SNAPSHOT_FAILED` |
| snapshot_delete | snapshot | done: name not listed; row removed | row `unknown`, can be deleted again |
| rollback | rollback, normalise | repeatable (the VM stays stopped, the result is the same); sync disk | stopped, `ROLLBACK_FAILED` |
| firewall | firewall | `applyFirewall` | real state, `FIREWALL_FAILED` |
| backup_create | backup | note `cloud-console-backup:<public id>`; done: a listed backup has exactly this note; then save volid and size; time limit `cloneTimeoutMs` | not listed: row removed; unclear: `unknown`. `BACKUP_FAILED` |
| backup_delete | backup | find the volid by note, unprotect, delete; done: no such note listed; row removed | row `unknown` |
| restore | restore, normalise | find the volid by note again; repeatable; sync disk | guard passes, no lock and all disks present: stopped with `RESTORE_FAILED`. Else `cleanup_failed` (needs an admin) |
| delete | delete_backups (only if rows exist), delete | if the VM number is already free, drop the rows and write the leftover volids to the audit log, since the token can't remove them any more; else delete each backup as above | in `delete_backups` nothing was destroyed: keep `previousState`, or `realState` if it was usable |

**normalise:** guard (marker still ours); exactly one card, `net0`, on `VM_NETWORK`, else `NETWORK_NOT_ALLOWED`; write cores, sockets, memory and onboot from our row; if `row.firewall` is set, run `applyFirewall`. On failure the VM stays stopped, and `requireSafeConfig` blocks a start until it's repaired.

**applyFirewall:** options first (`enable=1`, `policy_in` = `DROP` if enabled else `ACCEPT`, `policy_out=ACCEPT`, `macfilter=1`, `dhcp=1`, `ndp=1`, `radv=0`), so a tighter setting takes effect before old rules go. Delete existing rules from the last to the first, re-reading each time. Add ours in reverse, because new rules go to position 0: `{type: in, action: ACCEPT, enable: 1, proto, dport (8000:8100), source}`. Set `firewall=1` on `net0` if missing. Read back and compare. On `PveUnreachable` or a mismatch start again from the listing, for up to 5 minutes.

**Monitor:** treat listed `paused` as running. If state or paused differs from the row, confirm with `getStatus` (`qmpstatus`) before writing both columns in the existing guarded UPDATE.

### 3.9 Messages (`S/errors.ts`, and one line each in `W/messages.ts` `NEXT_STEP`)

| Code | Message | Next step |
|---|---|---|
| HAS_SNAPSHOTS | This VM has snapshots, so its disks cannot be added, removed or restored. | Delete its snapshots first. |
| DISKS_CHANGED | This VM now has a disk that the backup does not contain. | Remove the added disk first. |
| DISK_NOT_FOUND / BOOT_DISK / TOO_MANY_DISKS | This disk does not exist. / The system disk cannot be removed. / A VM can have at most 4 extra disks. | Reload. / Delete the VM instead. / Grow an existing disk. |
| SNAPSHOT_NOT_FOUND / BACKUP_NOT_FOUND | This snapshot / backup does not exist. | Reload the page. |
| BACKUPS_OFF | Backups are not switched on in this console. | Ask an admin. |
| KEY_NOT_FOUND / TOO_MANY_KEYS | This SSH key does not exist. / You can save at most 10 SSH keys. | Reload. / Delete one you don't use. |
| SIZE_MISMATCH | The VM's processors or memory differ from what the console allows. | Choose "Change size" to set them again. |
| ACTION_UNKNOWN | The console cannot tell whether this happened. | Look at the VM, then try again if needed. |
| MISSING_PERMISSION | The console's Proxmox token is not allowed to do this. | An admin should run the preflight check. |
| POWER_FAILED, DISK_FAILED, SNAPSHOT_FAILED, ROLLBACK_FAILED, FIREWALL_FAILED, BACKUP_FAILED | Say what failed, in one sentence. | Try again; if it repeats, tell an admin. |
| RESTORE_FAILED | Restoring failed. The VM's disks may be incomplete. | Restore again before starting it, or tell an admin. |

New `STEP_LABELS`: reboot, reset, pause, resume, apply_config, disk, snapshot, rollback, normalise ("Putting the VM's settings back"), firewall, backup, restore, delete_backups. Add a `JOB_LABEL` per kind, and `ACTION_LABEL` and `JOB_ACTIONS` entries `vm.<kind>`, plus `vm.notes`, `key.create`, `key.delete`. Audit details never contain notes text.

### 3.10 Simulator

Real Proxmox's checks, in the same order, live in `sim/src/features.ts` (called from `route()` in `api.ts`).

- **Rights become data:** `state.acl: Map<string, { privs: string[]; propagate: boolean }>`. `hasPriv` uses the exact or nearest propagating parent entry; for `/vms/N` it adds the pool's rights. `SimControl.setAcl(path: string, privs: string[] | null, propagate = true)`. The default is the full role of 1.4 **without** `Sys.Audit`; `startSim({ audit: true })` and CLI `--audit` add it.
- `GET /version`, `/access/permissions`, `/pools`, `/cluster/resources?type=storage`, `/nodes` (stats only with `Sys.Audit`), `/nodes/{n}/network`, `/cluster/ceph/status`, `/cluster/firewall/options`.
- `status/{reboot,reset,suspend,resume}`, `qmpstatus`, `uptime`; the list shows `paused`. `rrddata` and agent need the privileges of section 1.1; the agent answers 500 when stopped or `agentDown`.
- Config: real `digest` (SHA-1 of the config) and check; `delete`, `force`, `onboot`, `scsiN: '<storage>:<GB>'` (allocates; replacing a slot makes the old volume `unusedN`); `pending` values applied at start and reboot; volume-in-use check.
- Snapshots copy the config as in F3. Rollback restores everything except `description` and `unusedN`, and makes disks missing from the snapshot `unusedN`.
- Firewall rules and options with `unshift` and digest; the saved file is part of a backup.
- `state.storages` with `vmpool` and `cephfs`. `cephfs` starts with a backup of VM 101 and a foreign one of VM 5000 (`notes: 'old owner'`). Deleting a protected backup fails. vzdump sets the lock `backup` while running. Restore brings back config, description and firewall.
- New injections: `reply_lost` (`match` on the path: carry it out, then cut the connection), `task_fail` (`match` on the task type), `restore_breaks_vm` (disks gone, description lost).
- `assertVm101Untouched` must also check `values` (a volid with `-101-` counts).

### 3.11 Web

Reuse `--s*`, `--text-*`, `.facts`, `.scroll`, `.quotas`, `StatusLight`, `Loading`, `ConfirmDialog`, `Field`, `specs()`, `usePolling`. New CSS only for `.tabs` and `.chart`, using existing variables.

- **VM details** (`/vms/:id/:tab?`): keep v1's header buttons and add Reboot. A "More" menu (existing `.menu` pattern) holds Reset, Pause/Resume, Change size, Start at boot. Paused shows as a `wait` light with the word "Paused", and only Resume, Force stop and Delete are offered.
- Tabs: **Details** (facts, IP addresses, or "Not reported by the VM", notes, tags) · **Monitoring** (range picker, `LineChart` for CPU, memory, network, disk) · **Storage** (volumes: add, grow, remove) · **Security** (security group with a rule table and Save) · **Snapshots and backups** · **Activity** (activity list, plus "Proxmox tasks").
- `LineChart({ title, series, unit })`: plain SVG with an accessible name, the latest and highest value as text, and gaps for null. Export `linePath(points, width, height, max): string` for tests.
- Security tab: `clusterFirewall === false`: warning "These rules are saved but not active: the cluster firewall is off." `null`: "Ask an admin whether the cluster firewall is on; without it these rules do nothing."
- Storage tab says the new space must still be formatted or extended inside the VM. The snapshots tab says a snapshot isn't a backup, because it sits on the same disks, and that rollback loses everything since. Rollback, restore and disk removal use a `danger` dialog; rollback and restore need the VM's name typed.
- **SSH keys** page (nav, everyone) with the `ssh-keygen -t ed25519` command. The launch wizard offers saved keys as checkboxes and drops the line "You can't change the size later".
- **Cluster** page (admin nav): nodes, storage bars, Ceph light, and "The console isn't permitted to read this" with a link to the guide for `notPermitted` parts.
- Users and Dashboard show the two new limits.

## 4. Data flow

- **Change:** route, `loadVmFor` (404), `VmActions` (state, limits, reservation, job, audit in one transaction), 202, runner lane, `advanceX`, guard and send, `finish` (state, real sizes, rows, audit in one transaction), page polls.
- **Read:** route, `loadVmFor`, `assertManaged`, one or more GETs, a small object of picked fields.
- **State:** SQLite holds what is *wanted* and *reserved*; Proxmox holds what *is*. `syncFromConfig` joins them at the end of each job.
- **Errors:** the client throws `PveError` or `PveUnreachable`; `runTask` handles lost replies; each `advanceX` catches the rest (rethrowing `Stopped` and `Superseded`), maps it with `describeError` and calls `finish`. In routes, `app.ts` maps them as in v1, with 403 from Proxmox giving 502 `MISSING_PERMISSION`. Add `GuardError` to 409 `NOT_OUR_VM`.

## 5. Edge cases (each ID is also the start of its test name)

| ID | Scenario, input | Expected |
|---|---|---|
| PF1 | Good rights, good template | no FAIL, exit 0, only GET requests |
| PF2 | No template in the pool | WARN, exit 0 |
| PF3 | Template 9001 with a `vmbr0` card only | FAIL naming `net1` |
| PF4 | `VM.Clone` missing on the template pool | FAIL |
| PF5 | `VM.Snapshot` missing | WARN "Snapshots won't work", exit 0 |
| PF6 | `VM.PowerMgmt` on `/`, on `/vms`, or `VM.Audit` on `/vms/101` | FAIL each |
| PF7 | `SDN.Use` on `/sdn/zones/localnetwork/vmbr0` | FAIL |
| PF8 | `Sys.Audit` on `/` with propagate 1 | exactly one WARN |
| PF9 | Wrong CA; right CA but wrong name; wrong token; closed port | four different explanations, exit 1 |
| PF10 | Proxmox's error text contains the token secret | secret not in the output |
| PF11 | Version 8.4.1 | FAIL |
| SL1 | `setup-local` then `loadConfig` on the result, folder name with a space | valid; no secret on screen |
| SL2 | Folder inside a git tree, or not empty | refused, nothing written |
| MG1 | v1 file with users, VMs, a running clone job and audit rows | all rows equal, new columns default, the job resumes with one clone |
| MG2 | Migration fails halfway | `user_version` 1, all data intact, `.bak` opens |
| MG3 | New database versus migrated one | same `sqlite_schema` |
| IS1 | Bob calls every new route with Alice's VM, a made-up ID and 5000 | same 404 body, no change |
| IS2 | Bob uses Alice's snapshot or backup ID on his own VM | 404, nothing sent |
| IS3 | A new VM gets the number of an old one that has an old backup and old tasks | neither is listed |
| QA1 | Five parallel snapshots, room for one | one 202, no second row |
| QA2 | Two VMs, parallel `disk_add` 50 GB, room for 50 | one 202, one `QUOTA_EXCEEDED` |
| QA3 | Grow small to large with 1 vCPU left | `QUOTA_EXCEEDED` |
| QA4 | Admin adds a disk to Bob's VM | Bob's limit is used |
| PW2 | Pause, then shutdown; then resume | 409 `WRONG_STATE`; running again |
| PW3 | Reboot with the reply lost | one reboot sent, `ACTION_UNKNOWN`, running |
| PW4 | Reboot with a pending `net0` on `vmbr0` | `NETWORK_NOT_ALLOWED`, no reboot sent |
| SZ1 | Size changed while running | 409 `WRONG_STATE` |
| SZ2 | Cores raised to 16 in Proxmox, then Start | `SIZE_MISMATCH`, not started; Change size repairs it |
| DK1 | `disk_add` with the reply lost | exactly one new disk, no `unusedN` |
| DK2 | Remove an extra disk | volume gone, no `unusedN`, usage lower only afterwards |
| DK3 | Remove `scsi0`; add or remove with a snapshot present | `BOOT_DISK`; `HAS_SNAPSHOTS` |
| DK4 | `disk_grow` crashes after sending | right size once, reservation corrected |
| SN1 | Snapshot at large, change to small, roll back | small again, usage unchanged |
| SN2 | Snapshot at 32 GB, grow to 64, snapshot, roll back to the first, use the 32 GB elsewhere, roll back to the second | the last is `QUOTA_EXCEEDED` |
| SN3 | Snapshot config changed to `vmbr0`, roll back, then Start | `NETWORK_NOT_ALLOWED` both times, never started |
| SN4 | Roll back | marker intact, start-at-boot and firewall as now, not as then |
| SN5 | Console killed in each of `rollback`, `normalise`, `snapshot` | finishes; VM stopped; one snapshot |
| SN6 | Snapshot task fails and nothing is listed | row gone, limit free |
| MK1 | Notes `cloud-console:other` and new lines; label with quotes and `<b>` | no request to Proxmox; the guard still passes; shown as text |
| FW1 | Save two rules, then others | Proxmox holds exactly the new list in order, `DROP`, MAC filter on, same MAC, `firewall=1` |
| FW2 | Crash or lost reply between rules | the final list is exact, no duplicates |
| FW3 | `source: '+dc/x'`, ports `0`, `9-1`, icmp with ports, 21 rules | 400 |
| FW4 | Turn off | `policy_in` ACCEPT, no rules, still `macfilter=1` |
| BK1 | Setting absent | `backupsEnabled` false, POST gives `BACKUPS_OFF` |
| BK2 | Backup, change a disk, restore | old disk, current size, marker intact |
| BK3 | Restore breaks the VM | `cleanup_failed`, nothing more sent |
| BK4 | Delete a VM that has a backup | backup deleted first, then the VM; the foreign backup of 5000 remains |
| BK5 | A backup is running | another VM's Start still works |
| BK6 | Reply to vzdump lost | one backup, found by its note |
| LV1 | Agent down; agent reports `evil`, `127.0.0.1`, `fe80::1`, `192.168.100.5` | null; only `192.168.100.5` |
| KY1 | Bob launches with Alice's key ID; two saved keys and four pasted | 404 `KEY_NOT_FOUND`; 400 (at most 5) |
| CL2 | Cluster page without, then with `Sys.Audit` | 200 with nulls and `notPermitted`; then full; never an address |
| ER1 | `VM.Snapshot` removed while in use | `MISSING_PERMISSION`, VM unchanged |

## 6. Tests

### 6.1 Server files

Every row above is a test with that input and result.

| File | Tests | Why |
|---|---|---|
| `T/preflight.test.ts` | PF1 to PF11 (PF9 reuses the OpenSSL helper of `proxmox-client.test.ts`; move it to `T/helpers.ts`) | preflight decides whether the real connection is safe |
| `T/setup-local.test.ts` | SL1, SL2 | runs the script as a separate process |
| `T/migration.test.ts` | MG1 to MG3; builds the v1 file from the unchanged `SCHEMA` | losing the database loses VM ownership |
| `T/ownership.test.ts` | IS1, IS2, IS3 | the most important rule |
| `T/quota.test.ts` | QA1 to QA4 | races |
| `T/vm-actions.test.ts` | PW2 to PW4, SZ1, SZ2, MK1, ER1; happy path of each power action, size, boot, notes, tags | |
| `T/disks.test.ts`, `snapshots.test.ts`, `firewall.test.ts`, `backups.test.ts` | DK, SN, FW, BK; one happy path each | |
| `T/live.test.ts`, `keys.test.ts`, `cluster.test.ts` | LV1, KY1, CL2; metrics with missing values | |
| `T/csrf-input.test.ts` | add every new route to the table (the test fails otherwise) and the new tables to `snapshot()`; the VM needs a snapshot and backup first | |
| `T/secrets.test.ts` | also run a backup, a firewall change and preflight | |

Update for the new `Limits` fields: `helpers.ts` (`raiseLimits`, `user`), `config.test.ts`, `admin.test.ts`. In `setup()` of `power-delete.test.ts` nothing should need changing; if a v1 assertion fails, fix the code, not the assertion.

### 6.2 Simulator (`sim/test/features.test.ts`)

One test per new endpoint group that it answers 403 when its privilege is removed with `setAcl`; VM 101 refused on every new path, including its backup; rollback keeps the description and restores the rest; digest mismatch; force-delete refused while a snapshot has the disk; `/access/permissions` lists `/vms/N` for pool members but not 101.

### 6.3 Web

`linePath` with nulls and all-zero data; every `JobKind` has a `JOB_LABEL`. In `messages.test.ts` compute `notStages` as "all steps not in `CREATE_STAGES`" but keep the assertion that every creation step (list them) is in a stage.

### 6.4 e2e additions

After the existing launch: save an SSH key; reboot; pause and resume; add a 10 GB volume; add an inbound rule for port 22 and see the cluster-firewall note; open Monitoring; shut down; remove the volume; snapshot, change size, roll back, start; make a backup; admin opens the Cluster page. Screenshots `17-vm-storage`, `18-vm-security`, `19-vm-monitoring`, `20-vm-snapshots`, `21-admin-cluster`, and the VM page at 360 px with the "no sideways scrolling" check.

### 6.5 Not tested, and why

Real Proxmox, Ceph, vzdump and the agent (no access). Windows ARM (no machine). Chart appearance beyond the path helper (screenshots).

## 7. Documentation

- **`connect.md` (new)**, short and ordered; every step has what, why, command, expected output:
  1. *What you need:* laptop on the campus network, able to open the Proxmox page. Say plainly: never tried against the real cluster.
  2. *Pools, role, token:* link to `install.md` section 1. Works before a template exists.
  3. *The CA file:* `scp root@<PVE_NODE_ADDRESS>:/etc/pve/pve-root-ca.pem "$HOME\Downloads\"`. Public, not a secret. Why it's needed.
  4. *Install:* Node.js 22 LTS, Windows **ARM64** installer; `node -p process.arch` must print `arm64`; then in `console`: `npm.cmd ci --ignore-scripts`, `npm.cmd run build` (`npm.cmd`, because PowerShell may block `npm.ps1`; `--ignore-scripts`, because the database module already ships its ARM binary).
  5. *Settings:* `node scripts/setup-local.mjs --dir "$HOME\cloud-console" --address <PVE_NODE_ADDRESS> --ca "$HOME\Downloads\pve-root-ca.pem"`. The folder must stay outside the repository.
  6. *Preflight:* `node --env-file="$HOME\cloud-console\console.env" server/dist/preflight.js`, with sample output and a table of FAIL texts and fixes. It changes nothing.
  7. *Start:* same with `server/dist/main.js`; open `http://127.0.0.1:8080`. Only this computer can reach it. Stop with Ctrl+C.
  8. *Works now:* log in, users, Templates page, Cluster page. **Blocked until the template exists (needs the 1 Gbit/s fix):** approving a template, launching, and everything inside a VM.
  9. *First checks with one VM,* linking to `testing.md`.
  10. *Keep in mind:* while the laptop sleeps, jobs wait and VMs keep running; back up the folder (losing the database means the console no longer recognises its VMs); **never run two consoles on the same pool**; how to move the folder to the console VM later.
- **`install.md`:** update section 1 in place with the new roles, optional backup storage and optional audit role; add "Upgrading from v1": `pveum role modify ConsoleVM --privs "VM.Snapshot VM.GuestAgent.Audit" --append 1`; expected paths; run preflight in the container (`podman run --rm ... cloud-console:1.1.0 node server/dist/preflight.js`); the automatic `.bak` file and how to go back; what to do when a failed task leaves a lock (an admin looks at the VM first, then `qm unlock <id>`, never for 101).
- **Cluster firewall** (`install.md`, clearly separate): rules do nothing until it's on. Switching it on can cut off SSH, the web UI and VXLAN between nodes (UDP 4789). Ask the admin, do it on site, not from this guide. Give no one-line command.
- **`design.md`:** features, privilege table, tables, job kinds, 1.3 with reasons, known limits (each snapshot can grow to the disk's size; backups on `cephfs` share the same disks and a slow network; ports are isolated per node only).
- **`testing.md`:** new suites, and the real-cluster list in section 9. **`user-guide.md`**, **`how-it-works.md`**, and the text of `diagrams/proxmox-connection.md` (the red arrow stays until a real preflight passes).

## 8. Implementation order

Each milestone ends with `npm run build`, `typecheck`, all test suites, `check:secrets` and `check:bundle` green, and is one commit. Run e2e from milestone 3 on.

1. **Connect:** `clientFor`, `inspectTemplate`, preflight, `setup-local`, simulator rights as data and read endpoints, `connect.md`, `install.md` section 1. First, because the user can use it today.
2. **Foundations:** migration, limits, `quota.ts`, `runTask`, lanes, `Outcome`, `syncFromConfig`, `requireSafeConfig`, `submit()`. Depends on 1 for the simulator rights.
3. **Power, size, start at boot, notes, tags,** VM page with tabs.
4. **Live data, metrics, tasks, SSH keys.**
5. **Disks and snapshots, `normalise`.** Depends on 3.
6. **Security groups.** Depends on 5 (`normalise` calls `applyFirewall`; until then it's skipped).
7. **Backups and restore.** Depends on 5 and 6.
8. **Cluster page.** Depends on 1 only.
9. **e2e, remaining docs, screenshots checked by eye.**

Can run in parallel after 2: 4 and 8.

## 9. Acceptance criteria

- [ ] All 180 v1 tests pass with only the changes named in 6.1 and 6.3
- [ ] Preflight: only GET requests, no secret in the output, exit codes 0, 1 and 2 as specified
- [ ] A v1 database opens in the new version with no lost row and a backup file beside it
- [ ] Every new client method that touches a VM takes a `ManagedVm`; no route calls a changing client method directly
- [ ] Every new route is in the CSRF table and in the ownership test
- [ ] No simulator request ever names VM 101, including its backup
- [ ] No rollback, restore or reboot can start a VM on another network or above its owner's limits
- [ ] With only the v1 rights, everything from v1 still works; new features fail with `MISSING_PERMISSION`
- [ ] With no `PVE_BACKUP_STORAGE` and no `Sys.Audit`, nothing breaks
- [ ] Docs state what is unproven and contain only placeholders

**Only the real cluster can prove:** the certificate check by address and the CA file; the exact rights and SDN path as Proxmox reports them; that a token may open the VM screen; Windows ARM install and build; the digest and lock texts; hotplug of disks and of the firewall flag; that the firewall flag keeps `labnet` isolation; rollback time on 6 MB/s Ceph; what a failed restore leaves; whether the nightly job really leaves protected backups alone; the guest agent in the Rocky template; `rrddata` rights; the VNet in the network list; Ceph status with `Sys.Audit` on `/` without propagation.
