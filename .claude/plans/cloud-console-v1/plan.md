# Implementation plan: cloud console v1

Implements `docs/console/design.md`. All paths are relative to the repo root unless they start with `/`.

## 1. Overview

A Node.js gatekeeper with a React page that lets campus users create, use and delete their own VMs. It holds the only Proxmox token and enforces ownership, limits, templates and network rules. A simulator (`sim`) stands in for Proxmox, so everything here can be developed and tested without the cluster.

### 1.1 Corrections to the brief and design (read first)

Checking the Proxmox source changed some assumptions.

| # | Finding | Consequence in this plan |
|---|---------|--------------------------|
| C1 | During a clone the new VM is added to the pool only **at the end**, and its description is written only after the first disk is copied. The token's rights on the new VM come from the pool, so a VM being copied is **invisible** to the console. | "Look for a VM with the marker" can't detect a clone in progress. Reconcile a lost reply using the token's own `qmclone` **task list**, then the marker, then `nextid` (section 4.3). |
| C2 | A half-copied VM left behind (for example after a node crash) is not in the pool, so the section 4 guard can't pass. | It correctly becomes `cleanup_failed` for an admin. Never weaken the guard. |
| C3 | `/cluster/resources` removes the `pool` field if the token lacks `Pool.Audit` on that pool. Design section 6 doesn't grant it on the template pool. | Add read-only `Pool.Audit` on `/pool/<template pool>`. Update design section 6. |
| C4 | Node CPU/memory figures need `Sys.Audit` on `/nodes/...`, which the token lacks. `status` is still returned. | "Least loaded" = online node with the least total `maxmem` of **VMs the token can see**. Do not add `Sys.Audit`. |
| C5 | `nextid?vmid=N` also enforces the datacenter "next-id" settings, if any. | Treat only "already in use" as in use. Any other error is a configuration error. |
| C6 | `scripts/create-rocky-template.sh` builds its template on `vmbr0`. | Approval must refuse it. The guide says to set its `net0` to `labnet` first. Don't change that script. |
| C7 | `generate-password` is marked deprecated in current source; a password is generated anyway with `websocket=1`. The returned ticket may be prefixed with `password:`. | Send both parameters. Pass the ticket back unchanged. |
| C8 | Proxmox drops the VNC port if nobody connects within 10 s, and its ticket lasts about 40 s. | Call `vncproxy` when the WebSocket opens, not when the ticket is issued. |

### 1.2 Proxmox facts

`pve.proxmox.com` is **blocked** from this session, so the API viewer was not checked. "VERIFIED" means read from the `master` branch of Proxmox's GitHub mirrors through a page-summarising tool. It has not been checked against the installed 9.3.1 packages or a real cluster.

Sources: [Q] `https://raw.githubusercontent.com/proxmox/qemu-server/master/src/PVE/API2/Qemu.pm`, [N] `.../qemu-server/master/src/PVE/QemuServer/Network.pm`, [C] `https://raw.githubusercontent.com/proxmox/pve-manager/master/PVE/API2/Cluster.pm`, [T] `.../pve-manager/master/PVE/API2/Tasks.pm`, [A] `.../pve-manager/master/PVE/API2Tools.pm`, [H] `.../pve-manager/master/PVE/HTTPServer.pm`, [AC] `https://raw.githubusercontent.com/proxmox/pve-access-control/master/src/PVE/AccessControl.pm`, [RE] `.../pve-access-control/master/src/PVE/RPCEnvironment.pm`, [RH] `https://raw.githubusercontent.com/proxmox/pve-common/master/src/PVE/RESTHandler.pm`, [AE] `https://raw.githubusercontent.com/proxmox/pve-http-server/master/src/PVE/APIServer/AnyEvent.pm`.

**VERIFIED**
- Clone: `VM.Clone` on the source, plus `VM.Allocate` on `/vms/{newid}` or `/pool/{pool}`. Parameters: `newid, name, description, pool, snapname, storage, format, full, target, bwlimit`. Linked clones refuse `storage` and `format`. `target` needs shared storage. Returns a UPID. Refuses an existing `newid`. [Q]
- Clone also checks bridge access and `Datastore.AllocateSpace` on the disk storage. [Q]
- The `qmclone` task's ID field is the **source** VM ID. On failure, Proxmox itself frees the new disks and removes the config. [Q]
- `PUT .../config` is synchronous and returns null; `POST` is asynchronous and returns a UPID. [Q]
- Config privileges: cores → `VM.Config.CPU`; memory → `.Memory`; `netN` → `.Network`; `ciuser/cipassword/sshkeys/ipconfigN` → `.Cloudinit`; description, name, agent → `.Options`; boot → `.Disk`. `vga/serial/scsihw` need `.HWType`, which we don't have, so never set them. [Q]
- `sshkeys` is URI-unescaped by the API method itself, so it must be encoded once more inside the form body. [Q]
- `PUT .../resize` needs `VM.Config.Disk`, returns a UPID, and refuses shrinking. [Q]
- `DELETE .../qemu/{vmid}` needs `VM.Allocate`; parameters `purge`, `destroy-unreferenced-disks` (default 0); refuses a running VM. [Q]
- `shutdown` asks the guest to power off (`timeout`, `forceStop`); `stop` ends QEMU at once. Both need `VM.PowerMgmt` and return a UPID. [Q]
- `vncproxy` and `vncwebsocket` need `VM.Console`. Port range 5900-5999. [Q]
- API tokens are allowed by default on every method (`allowtoken` defaults to 1), and token requests skip CSRF. [RH][H] No exception was seen for the VNC endpoints. [Q]
- The WebSocket proxy limits frames from the client to 128 KiB. [AE]
- A token can read status and logs of its own tasks without `Sys.Audit`, and can list only its own. [T]
- `VM.Monitor` is gone; `VM.GuestAgent.*` and `SDN.Use` exist. [AC]
- A privilege-separated token gets the **intersection** of user and token rights, so both need the ACLs. [RE]
- `mtu=1` means "use the bridge MTU"; a missing MAC is generated. [N]

**UNVERIFIED (assumed; simulator copies these)**
- An API token works end to end on `vncwebsocket` in 9.3.1.
- `exitstatus` success values `OK` and `WARNINGS: n`; the log text `transferred X of Y (12.34%)`.
- The exact SDN path `/sdn/zones/<zone>/<vnet>`.
- Error text appearing in the HTTP status line with `{"data":null,"errors":{}}`. Status-line use was seen in one code path only.
- Real timings, linked-clone speed on this Ceph, and behaviour of a killed clone.

### 1.3 Key decisions

- **Decision:** three npm workspaces. Exact versions, one lockfile.
  - server: fastify 5.12.10, @fastify/static 11.0.0, @fastify/cookie 11.1.6, ws 8.23.4, better-sqlite3 13.2.0, zod 4.6.7
  - web: react 19.3.1, react-dom (same version), react-router-dom 7.18.8, @novnc/novnc 1.7.0, vite 8.4.5, @vitejs/plugin-react
  - sim: ws only
  - dev: typescript 7.1.2, vitest 5.1.2, and `@types/*` for node, ws, better-sqlite3, react, react-dom. Look up versions not listed with `npm view` and pin them exactly.
- **Decision:** ESM everywhere, `strict: true`. If TypeScript 7.1.2 lacks something needed, report it; don't silently downgrade.
- **Decision:** call Proxmox with `node:https` and an `Agent({ca})`; no HTTP client dependency.
- **Decision:** `PVE_API_URL` must be `https:`. `http:` is accepted **only** for `127.0.0.1`, `localhost` or `[::1]`, which is how tests and the demo reach the simulator.
- **Decision:** proxy mutation methods accept only a `ManagedVm` value, which only the guard can construct. Skipping the guard is then a compile error.
- **Decision:** VM IDs rotate through the range, so a freed ID is reused as late as possible.
- **Decision:** stop has two modes: `shutdown` (default, 60 s) and `force`. Delete uses `stop`.
- **Decision:** deleting a `create_failed` row only hides it (state `deleted`); Proxmox isn't called.
- **Decision:** deleting a VM whose creation is still queued cancels it. A creation already running returns 409 `VM_BUSY`.
- **Decision:** the browser sends the console ticket as a WebSocket subprotocol, not in the URL, so it can't land in proxy logs.
- **Decision:** VM sizes are constants: small 1 vCPU/2048 MB/32 GB, medium 2/4096/48, large 4/8192/64. The tested Rocky disk is 32 GiB, so small can't be less.

**Out of scope:** everything the design lists for v2/v3, plus 2FA, email, multiple console processes, automatic failover between Proxmox API addresses, IP management.

## 2. File structure

```
.gitignore                         # [CREATE or MODIFY] node_modules, dist, .env*, !.env.example, *.db*, secrets/, e2e/screenshots
README.md                          # [MODIFY] one link to docs/console/
docs/console/design.md             # [MODIFY] section 6: Pool.Audit on template pool; section 4: lost-reply method (C1)
docs/console/install.md            # [CREATE] placeholders only
docs/console/user-guide.md         # [CREATE] for students
docs/console/how-it-works.md       # [CREATE] code tour, plain language
docs/console/testing.md            # [CREATE] what is tested, what is not
console/
├── package.json, package-lock.json, tsconfig.base.json, .npmrc (save-exact=true)
├── .env.example                   # placeholders only
├── Dockerfile, .dockerignore
├── compose.yaml                   # real use
├── compose.demo.yaml              # console + simulator, shared network namespace
├── server/
│   ├── package.json, tsconfig.json, vitest.config.ts
│   ├── src/
│   │   ├── main.ts                # start, signals, shutdown
│   │   ├── app.ts                 # buildApp(): wires everything; used by tests
│   │   ├── config.ts              # env parsing
│   │   ├── errors.ts              # AppError, codes
│   │   ├── api-types.ts           # DTOs, imported type-only by web
│   │   ├── sizes.ts
│   │   ├── db/{open.ts,schema.sql,users.ts,sessions.ts,templates.ts,vms.ts,jobs.ts,tickets.ts,audit.ts}
│   │   ├── security/{passwords.ts,secretbox.ts,rate-limit.ts,http-guards.ts,redact.ts}
│   │   ├── proxmox/{client.ts,types.ts,guard.ts,parse.ts}
│   │   ├── services/{auth.ts,users.ts,templates.ts,vms.ts,access.ts,monitor.ts}
│   │   ├── jobs/{runner.ts,create.ts,power.ts,delete.ts,reconcile.ts,wait-task.ts}
│   │   ├── console/{hub.ts,relay.ts,upgrade.ts}
│   │   └── routes/{auth.ts,vms.ts,admin.ts,misc.ts}
│   └── test/{helpers.ts, *.test.ts}   # listed in section 6
├── sim/
│   ├── package.json, tsconfig.json, vitest.config.ts
│   ├── src/{index.ts,cli.ts,state.ts,acl.ts,api.ts,tasks.ts,control.ts,rfb.ts,font.ts}
│   └── test/{api.test.ts,rfb.test.ts}
├── web/
│   ├── package.json, tsconfig.json, vite.config.ts, vitest.config.ts, index.html
│   ├── src/{main.tsx,App.tsx,api.ts,auth.tsx,usePolling.ts,messages.ts,styles.css}
│   ├── src/components/{Layout,StateBadge,QuotaBar,JobProgress,ConfirmDialog,Field,Alert}.tsx
│   ├── src/pages/{Login,ChangePassword,Dashboard,Vms,Launch,VmDetails,Screen,Users,Templates,Activity,NotFound}.tsx
│   ├── src/vnc/{buffered-channel.ts,novnc.d.ts}
│   └── test/{buffered-channel.test.ts,messages.test.ts}
├── e2e/run.mjs                    # Playwright script
└── scripts/{check-secrets.mjs,check-bundle.mjs,healthcheck.mjs}
```

Root scripts: `build`, `typecheck`, `test:server`, `test:sim`, `test:web`, `test:e2e`, `check:secrets`, `check:bundle`, `dev:sim`, `dev`.

## 3. Interfaces and signatures

### 3.1 Configuration (`config.ts`)

`loadConfig(env: NodeJS.ProcessEnv, readFile?: (p: string) => string): Config`. Throws `ConfigError` listing **all** problems by variable name, never by value. Any variable marked (F) can instead be given as `NAME_FILE`; giving both is an error. Trailing newlines are trimmed.

| Variable | Default | Rule |
|---|---|---|
| `PUBLIC_URL` | required | http/https origin, no path |
| `LISTEN_HOST`, `LISTEN_PORT` | `0.0.0.0`, `8443` | |
| `TLS_CERT_FILE`, `TLS_KEY_FILE` | empty | both or neither |
| `TRUST_PROXY` | `false` | only then use `X-Forwarded-For` |
| `DATA_DIR` | `/data` | DB is `console.db` |
| `APP_SECRET` (F) | required | base64 of exactly 32 bytes |
| `PVE_API_URL` | required | see 1.3 |
| `PVE_CA_FILE` | required for https | |
| `PVE_TOKEN_ID`, `PVE_TOKEN_SECRET` (F) | required | `user@realm!name`; UUID. Refuse `root@pam!*` |
| `PVE_POOL`, `PVE_TEMPLATE_POOL` | required | must differ |
| `PVE_STORAGE` | `vmpool` | |
| `VM_NETWORK` | `labnet` | refuse `/^vmbr/i`; must match `/^[a-z][a-z0-9]{0,7}$/i` |
| `VM_IPCONFIG` | empty | `ip=dhcp` or a valid `ip=`/`gw=` string |
| `VMID_MIN`, `VMID_MAX` | 5000, 5999 | min ≥ 1000, max > min |
| `PROTECTED_VMIDS` | `101` | 101 is always added; refuse overlap with the range |
| `CLONE_MODE` | `full` | `full` or `linked` |
| `CREATE_CONCURRENCY` | 1 | 1-4 |
| `CLONE_TIMEOUT_MINUTES` | 180 | 5-1440 |
| `BOOTSTRAP_ADMIN_USER` | `admin` | |
| `BOOTSTRAP_ADMIN_PASSWORD` (F) | | required only if there are no users; ≥ 12 characters |
| `SESSION_IDLE_MINUTES`, `SESSION_MAX_HOURS` | 60, 12 | |
| `CONSOLE_IDLE_MINUTES`, `CONSOLE_MAX_MINUTES` | 30, 240 | |
| `DEFAULT_MAX_VMS/CORES/MEMORY_MB/DISK_GB` | 2/4/8192/100 | |

`Config.timing: Timing` holds `{taskPollMs: 2000, monitorMs: 5000, requestTimeoutMs: 30000, reconcileWaitMs: 60000, consoleTicketMs: 30000, visibleWaitMs: 30000, shutdownSeconds: 60}`. It isn't read from the environment; tests override it through `buildApp`.

### 3.2 Database schema (`db/schema.sql`)

`openDb(path: string): Database` sets WAL, `foreign_keys=ON`, `busy_timeout=5000`, `synchronous=FULL`, applies the schema when `user_version=0`, and throws if the version is newer than known. File mode 0600. Times are integer milliseconds.

```sql
CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL COLLATE NOCASE UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','user')),
  disabled INTEGER NOT NULL DEFAULT 0 CHECK (disabled IN (0,1)),
  must_change_password INTEGER NOT NULL DEFAULT 1 CHECK (must_change_password IN (0,1)),
  max_vms INTEGER NOT NULL CHECK (max_vms >= 0),
  max_cores INTEGER NOT NULL CHECK (max_cores >= 0),
  max_memory_mb INTEGER NOT NULL CHECK (max_memory_mb >= 0),
  max_disk_gb INTEGER NOT NULL CHECK (max_disk_gb >= 0),
  created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE sessions (
  id INTEGER PRIMARY KEY,
  token_hash BLOB NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX sessions_user ON sessions(user_id);
CREATE TABLE templates (
  id INTEGER PRIMARY KEY,
  vmid INTEGER NOT NULL UNIQUE,
  name TEXT NOT NULL,
  approved INTEGER NOT NULL DEFAULT 0 CHECK (approved IN (0,1)),
  min_disk_gb INTEGER NOT NULL, boot_disk TEXT NOT NULL,
  approved_by INTEGER REFERENCES users(id), updated_at INTEGER NOT NULL
) STRICT;
CREATE TABLE vms (
  id INTEGER PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE,
  owner_id INTEGER NOT NULL REFERENCES users(id),
  vmid INTEGER NOT NULL,
  name TEXT NOT NULL,
  template_id INTEGER NOT NULL REFERENCES templates(id),
  size TEXT NOT NULL,
  cores INTEGER NOT NULL, memory_mb INTEGER NOT NULL, disk_gb INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('queued','creating','running','stopped','deleting',
    'deleted','create_failed','cleanup_failed','delete_failed')),
  error_code TEXT, error_detail TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER
) STRICT;
CREATE UNIQUE INDEX vms_vmid_live ON vms(vmid) WHERE state NOT IN ('deleted','create_failed');
CREATE UNIQUE INDEX vms_name_live ON vms(owner_id, name) WHERE state NOT IN ('deleted','create_failed');
CREATE TABLE jobs (
  id INTEGER PRIMARY KEY,
  vm_id INTEGER NOT NULL REFERENCES vms(id),
  requested_by INTEGER NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK (kind IN ('create','start','stop','delete')),
  status TEXT NOT NULL CHECK (status IN ('queued','running','succeeded','failed','cancelled')),
  step TEXT NOT NULL,
  percent REAL,
  submitted_at INTEGER,          -- intent written BEFORE a Proxmox call that starts a task
  upid TEXT, node TEXT,
  baseline_upids TEXT,           -- JSON array, clone only
  secret BLOB,                   -- AES-256-GCM; NULL when status is final
  options TEXT NOT NULL DEFAULT '{}',  -- non-secret JSON: ciUser, sshKeys, stopMode
  failed_step TEXT, error_code TEXT, error_detail TEXT,
  created_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER,
  CHECK (status IN ('queued','running') OR secret IS NULL)
) STRICT;
CREATE UNIQUE INDEX jobs_one_active ON jobs(vm_id) WHERE status IN ('queued','running');
CREATE UNIQUE INDEX jobs_upid ON jobs(upid) WHERE upid IS NOT NULL;
CREATE TABLE console_tickets (
  token_hash BLOB PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  vm_id INTEGER NOT NULL REFERENCES vms(id),
  expires_at INTEGER NOT NULL, used_at INTEGER
) STRICT;
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY, at INTEGER NOT NULL,
  actor_id INTEGER, actor_name TEXT, action TEXT NOT NULL,
  target_type TEXT, target_id TEXT, target_owner_id INTEGER,
  result TEXT NOT NULL CHECK (result IN ('ok','denied','failed')),
  address TEXT, detail TEXT
) STRICT;
CREATE INDEX audit_owner ON audit_log(target_owner_id, id);
CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT,'audit_log is append-only'); END;
CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT,'audit_log is append-only'); END;
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;  -- last_vmid
PRAGMA user_version = 1;
```

`jobs.upid` holds only the current step's UPID; it's cleared when the step advances.

### 3.3 Security modules

```ts
// passwords.ts: node:crypto scrypt N=2^17 r=8 p=1, 16-byte salt, 32-byte key, maxmem 256 MiB. At most 2 at once, others wait.
hashPassword(plain: string): Promise<string>;                    // "scrypt$17$8$1$salt$hash"
verifyPassword(plain: string, stored: string | null): Promise<boolean>; // null: hash a dummy, return false
checkNewPassword(plain: string, username: string): void;         // 12-128 chars, not the username; else AppError WEAK_PASSWORD
// secretbox.ts: random 12-byte IV; associated data = vm public id
seal(key: Buffer, plain: string, aad: string): Buffer;
open(key: Buffer, box: Buffer, aad: string): string;             // throws SecretError
// rate-limit.ts: sliding window; at most 10,000 keys, oldest evicted
class RateLimiter { constructor(max: number, windowMs: number, now?: () => number);
  isBlocked(key: string): boolean; hit(key: string): void; reset(key: string): void }
// redact.ts
redact(text: string, secrets: readonly string[]): string;        // also removes PVEAPIToken=..., PVEVNC:..., VNC passwords
```

Limits: 10 **failed** logins per user name per 15 min, 30 per address per 15 min (IPv6 grouped by /64), 10 launches per user per hour, 20 screen tickets per user per minute, 10 password changes per user per 15 min.

### 3.4 Proxmox client (`proxmox/client.ts`)

```ts
class PveError extends Error { status: number; pveMessage: string; fieldErrors: Record<string,string> }
class PveUnreachable extends Error { maybeSent: boolean }   // false only for connect/TLS/DNS failure before sending
interface CloneArgs { templateNode: string; templateVmid: number; newid: number; name: string;
  marker: string; target?: string }

class ProxmoxClient {
  constructor(opts: { baseUrl: URL; ca?: Buffer; tokenId: string; tokenSecret: string; timeoutMs: number;
    pool: string; storage: string; cloneMode: 'full'|'linked'; vmidMin: number; vmidMax: number });
  listVms(): Promise<ClusterVm[]>;      // GET /cluster/resources?type=vm; {vmid,node,pool?,status,template,lock?,maxmem,name}
  listNodes(): Promise<{node: string; online: boolean}[]>;
  isVmidFree(vmid: number): Promise<boolean>;   // false only for "already in use"/"already exists"; other errors throw
  getConfig(node: string, vmid: number): Promise<VmConfig>;   // Record<string,string|number> with current=1
  taskStatus(upid: string): Promise<{running: boolean; exitstatus?: string}>;  // node parsed from the UPID
  taskProgress(upid: string): Promise<number | null>;         // last "(12.34%)" in the log
  listCloneTasks(node: string): Promise<{upid: string; starttime: number}[]>; // typefilter=qmclone&source=all&limit=100
  stopTask(upid: string): Promise<void>;
  clone(a: CloneArgs): Promise<string>; // refuses newid outside range; full=1&storage only in full mode
  // Everything below accepts only the guard's ManagedVm:
  setConfig(vm: ManagedVm, params: Record<string,string>): Promise<void>;     // PUT
  resize(vm: ManagedVm, disk: string, sizeGb: number): Promise<string>;       // absolute size
  start(vm: ManagedVm): Promise<string>;
  shutdown(vm: ManagedVm, timeoutS: number): Promise<string>;                 // forceStop=0
  stop(vm: ManagedVm): Promise<string>;
  destroy(vm: ManagedVm): Promise<string>;      // purge=1&destroy-unreferenced-disks=0
  vncProxy(vm: ManagedVm): Promise<{port: number; ticket: string; password: string}>; // password ?? first 8 chars of ticket
  openVncSocket(vm: ManagedVm, p: {port: number; ticket: string}): WebSocket; // ws, same ca, subprotocol 'binary', no compression
}
```

The status-line text becomes `pveMessage`, passed through `redact` and cut to 500 characters. GETs are retried twice (0.5 s, 1 s) on `PveUnreachable`. **POST, PUT and DELETE are never retried automatically.**

`proxmox/parse.ts`: `parseNet(value: string): {model: string; bridge?: string}`; `listNets(c: VmConfig)`; `findDisks(c: VmConfig): {name, sizeGb, isCdrom, isCloudInit}[]`; `encodeSshKeys(keys: string): string`; `taskSucceeded(exit: string): boolean`.

### 3.5 The guard (`proxmox/guard.ts`)

```ts
declare const brand: unique symbol;
interface ManagedVm { readonly vmid: number; readonly node: string; readonly status: 'running'|'stopped';
  readonly lock?: string; readonly [brand]: true }
type GuardFailure = 'OUT_OF_RANGE'|'PROTECTED'|'NO_DB_ROW'|'NOT_VISIBLE'|'WRONG_POOL'|'IS_TEMPLATE'|'NO_MARKER';
class GuardError extends Error { reason: GuardFailure }
markerFor(publicId: string): string;            // "cloud-console:<public id>"
assertManaged(deps: GuardDeps, vmRowId: number): Promise<ManagedVm>;
```

Checks run in the order of `GuardFailure`. It reads the row fresh, then `listVms()`, then the config from the node just found. The marker must **equal** the first line of `description`, trimmed. Call it immediately before **every** mutating or screen call; never keep the result across an `await` other than that call.

### 3.6 Services

```ts
// access.ts: the ONLY way routes obtain a VM
loadVmFor(db: Database, user: UserRow, publicId: string, need: 'view'|'control'|'screen'): VmRow;
// owner: all. admin: view and control. Anything else, including a deleted row: AppError 404 VM_NOT_FOUND.

// auth.ts
login(input: {username: string; password: string; address: string}): Promise<{cookie: string; user: UserRow}>;
resolveSession(cookie: string | undefined): {user: UserRow; session: SessionRow} | null; // reads DB each time; last_seen saved at most once a minute
logout(sessionId: number): void;
revokeUserAccess(userId: number, reason: string): void;
// One transaction: delete sessions and tickets. After commit, SYNCHRONOUSLY hub.closeByUser().

// users.ts (admin actor in every method)
create, setDisabled, setRole, setLimits, resetPassword(...): // reset returns a one-time password shown once
// setDisabled(true): the same transaction also cancels queued create jobs and sets those VMs to 'deleted'.
// LAST_ADMIN is checked inside the transaction.

// vms.ts
launch(user: UserRow, input: LaunchInput, address: string): VmRow;  // synchronous, one BEGIN IMMEDIATE transaction
requestStart(user, vm), requestStop(user, vm, mode), requestDelete(user, vm): JobRow | null;
```

`launch` transaction order: re-read user; template approved; size disk ≥ `min_disk_gb`; sum usage of VMs whose state isn't `deleted`/`create_failed`; compare each limit; pick VM ID; insert VM, job, audit row. Encrypt the password **before** the transaction so it stays synchronous. ID picking starts at `last_vmid + 1`, wraps, and skips live rows and protected IDs.

`services/monitor.ts`: every `monitorMs`, one `listVms()`; for rows in `running`/`stopped` with **no active job**, copy the real status, using a conditional UPDATE that rechecks both. If a VM isn't found, set `error_code='NOT_FOUND_IN_PROXMOX'` and keep the state. Never infer deletion. On connection failure keep the last known states and expose `proxmoxReachable:false`.

### 3.7 Screen (`console/`)

```ts
class ConsoleHub {
  register(h: {userId: number; sessionId: number; vmId: number; close(code: number, reason: string): void}): () => void;
  closeByUser(id: number): void; closeBySession(id: number): void; closeByVm(id: number): void; closeAll(): void;
}
attachUpgrade(server: http.Server | https.Server, deps: UpgradeDeps): void;
relay(browser: WebSocket, upstream: WebSocket, limits: RelayLimits): void;
```

Upgrade `GET /api/vms/:id/console`, subprotocols `console.v1, ticket.<base64url>`:

1. Path must match exactly; `Origin` must equal `PUBLIC_URL`'s origin → else 403.
2. Resolve session → 401. Must-change-password → 403.
3. `loadVmFor(..., 'screen')` → 404.
4. Consume the ticket in one statement: `UPDATE ... SET used_at=? WHERE token_hash=? AND user_id=? AND session_id=? AND vm_id=? AND used_at IS NULL AND expires_at>?`; `changes !== 1` → 403.
5. More than 2 open screens per user → 429. VM state not `running` → 409.
6. Accept, selecting `console.v1`, and **register in the hub before any await**.
7. `assertManaged` → `vncProxy` → `openVncSocket`. After each await, stop if the handle was closed.
8. When upstream opens, send one text frame `{"type":"ready","password":"..."}`, then relay binary frames.

Later failures close with 4500 and reason `PROXMOX_ERROR`. Other codes: 4401 access withdrawn, 4408 idle, 4409 time limit, 4410 VM stopped or deleted, 1001 server shutdown.

Relay rules: only binary frames after `ready`; browser `maxPayload` 64 KiB (Proxmox's own limit is 128 KiB); pause the source socket when the destination's `bufferedAmount` exceeds 1 MiB, resume below 256 KiB; ping the browser every 30 s; idle time counts from the last browser frame. Every 15 s re-check session, user and VM row, and close on failure. Browser frames refresh the session's `last_seen_at` at most once a minute; absolute expiry still closes the screen.

`web/src/vnc/buffered-channel.ts`: `class BufferedChannel` wraps the WebSocket with the properties noVNC needs (`send, close, binaryType, protocol, readyState, onopen, onmessage, onerror, onclose`). It holds binary frames until noVNC sets `onmessage`, so none are lost between `ready` and `new RFB(element, channel, {credentials: {password}})`.

### 3.8 Routes

General rules:
- JSON only. Error shape: `{"error":{"code":"...","message":"plain language","detail"?:"Proxmox's words"}}`.
- Every body and query is a `z.strictObject`; failure → 400 `INVALID_INPUT` with field names. Body limit 64 KiB.
- POST, PATCH and DELETE need `Content-Type: application/json` (415 `JSON_REQUIRED`) and a matching `Origin` (403 `BAD_ORIGIN`; a missing one is refused), checked before the session.
- All but `/healthz`, `/api/login` and static files: 401 `NOT_LOGGED_IN`. All but the three marked †: 403 `PASSWORD_CHANGE_REQUIRED` when due. Admin routes: 403 `ADMIN_ONLY`.
- `/api/*` has `Cache-Control: no-store`; unknown `/api/*` → 404 JSON; other GET paths → `index.html`.

DTOs:

```ts
Me      { username, role, mustChangePassword, limits: Limits, usage: Limits }
Limits  { vms, cores, memoryMb, diskGb }
Job     { kind, status, step, stepLabel, percent: number|null, queuePosition: number|null, failedStep, error: {code,message,detail}|null }
Vm      { id /*public*/, name, owner, isMine, templateName, size, cores, memoryMb, diskGb, state, error, createdAt, job: Job|null }
Audit   { id, at, actor, action, targetType, target, result, address, detail }
```

The Proxmox VM ID appears only in admin responses, as `Vm.proxmoxId`.

| Method, path | Role | Body / query | Success | Specific errors |
|---|---|---|---|---|
| GET `/healthz` | none | | 200 `{ok:true}` (checks DB only) | 503 |
| POST `/api/login` | none | `{username,password}` | 200 `Me` + cookie | 401 `BAD_LOGIN`, 429 `TOO_MANY_ATTEMPTS` |
| POST `/api/logout` † | user | `{}` | 204 | |
| GET `/api/me` † | user | | 200 `Me` | |
| POST `/api/me/password` † | user | `{currentPassword,newPassword}` | 204, new cookie; other sessions and all screens closed | 400 `WEAK_PASSWORD`, 403 `WRONG_PASSWORD`, 429 |
| GET `/api/options` | user | | 200 `{sizes[],templates[{id,name,minDiskGb}],createsRunning,createsQueued,proxmoxReachable}` | |
| GET `/api/activity` | user | `?before,limit≤100` | 200 `{items:Audit[]}`: own actions and own VMs; address only on own actions | |
| GET `/api/vms` | user | `?scope=mine\|all` | 200 `{items:Vm[]}` | 403 `ADMIN_ONLY` for `all` |
| POST `/api/vms` | user | `LaunchInput` | 202 `Vm` | 409 `QUOTA_EXCEEDED` (which limit), `TEMPLATE_NOT_AVAILABLE`, `DISK_TOO_SMALL`, `NAME_TAKEN`, `NO_VMID_LEFT`; 429 |
| GET `/api/vms/:id` | owner, admin | | 200 `Vm` | 404 `VM_NOT_FOUND` |
| GET `/api/vms/:id/activity` | owner, admin | `?before,limit` | 200 `{items}` | 404 |
| POST `/api/vms/:id/start` | owner, admin | `{}` | 202 `Vm` | 404; 409 `VM_BUSY`, `WRONG_STATE` |
| POST `/api/vms/:id/stop` | owner, admin | `{mode:'shutdown'\|'force'}` | 202 `Vm` | same |
| DELETE `/api/vms/:id` | owner, admin | `{confirmName}` | 202 `Vm`, or 200 if nothing exists in Proxmox | 404; 400 `NAME_MISMATCH`; 409 `VM_BUSY`; 403 `ADMIN_ONLY` for an owner on `cleanup_failed`/`delete_failed` |
| POST `/api/vms/:id/console-ticket` | **owner** | `{}` | 201 `{ticket,expiresInSeconds}` | 404 (admins too), 409 `WRONG_STATE`, 429 |
| GET `/api/admin/users` | admin | | 200 `{items}` with limits, usage | |
| POST `/api/admin/users` | admin | `{username,role,limits?}` | 201 `{user,temporaryPassword}` | 409 `NAME_TAKEN` |
| PATCH `/api/admin/users/:id` | admin | exactly one of `{disabled}`, `{role}`, `{limits}` | 200 user | 404, 409 `LAST_ADMIN` |
| POST `/api/admin/users/:id/reset-password` | admin | `{}` | 200 `{temporaryPassword}` | 404, 409 `USE_CHANGE_PASSWORD` for self |
| GET `/api/admin/templates` | admin | | 200 `{items:[{vmid,name,approved,problems[],minDiskGb,seenInProxmox}]}` | 502 `PROXMOX_UNREACHABLE` |
| POST `/api/admin/templates/:vmid/approve` | admin | `{name}` | 200 | 404, 409 `TEMPLATE_UNSUITABLE` + reasons, 502 |
| POST `/api/admin/templates/:vmid/withdraw` | admin | `{}` | 200 | 404 |
| GET `/api/admin/audit` | admin | `?before,limit,actor,action,target,result,from,to` | 200 `{items}` | |
| GET `/api/admin/status` | admin | | 200 `{proxmoxReachable,lastContactAt,needsAttention:Vm[]}` | |

`LaunchInput`: `{name, templateId, size: 'small'|'medium'|'large', ciUser, password?, sshKeys?}`. `name`: `/^[a-z]([a-z0-9-]{0,38}[a-z0-9])?$/`. `ciUser`: `/^[a-z_][a-z0-9_-]{0,31}$/`, not `root`. `password`: 8-128 printable characters. `sshKeys`: 1-5 lines, each `ssh-ed25519`, `ssh-rsa` or `ecdsa-sha2-*` plus valid base64, 8 KiB total. At least one of password and keys.

**Template approval** reads the live config and refuses when: not a template; not in `PVE_TEMPLATE_POOL`; ID is protected; no NIC; **any** `netN` bridge isn't `VM_NETWORK`; no cloud-init drive; not exactly one data disk; that disk isn't on `PVE_STORAGE`; or the `boot` order doesn't include it. Saves `boot_disk` and `min_disk_gb` (rounded up).

### 3.9 HTTP hardening and web page

- Cookie: `__Host-console_session` over https, `console_session` otherwise; `HttpOnly; SameSite=Strict; Path=/`.
- Headers: CSP `default-src 'self'; connect-src 'self' <ws origin from PUBLIC_URL>; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`; HSTS only over https.
- Logs: method, path **without query**, status, duration. Never headers or bodies. All log text goes through `redact`.
- Web build target `es2022` or later (noVNC may use top-level await). No CDN, web fonts or analytics.
- Poll every 2 s while any shown job is active, 10 s otherwise, and stop while the tab is hidden. A 401 goes to login.
- `messages.ts` maps each code and job step to plain language: what happened, why, what to do next.
- Accessibility: real labels, visible focus, focus-trapped dialogs, progress in an `aria-live="polite"` region, state shown by text as well as colour, AA contrast in both themes, works at 360 px width. Theme follows `prefers-color-scheme` with a saved override.

### 3.10 Simulator (`sim`)

```ts
startSim(opts?: Partial<SimOptions>): Promise<Sim>;
interface Sim { apiUrl: string; controlUrl: string; tokenId: string; tokenSecret: string;
  requests: LoggedRequest[]; state: SimState; control: SimControl; stop(): Promise<void> }
```

- API and control listen on separate random loopback ports. The token secret is random per start. The CLI (`dev:sim`) takes fixed ports and writes the token to a file given by `--token-file`.
- **State:** nodes pve1/pve3/pve4; pools `console` and `templates`; VM **101** (running, no pool, on pve3, `vmbr0`); template 9000 (`labnet`, cloud-init, 32 GB, good); 9001 (extra `net1` on `vmbr0`); 9002 (no cloud-init); bridges `vmbr0` and `labnet`.
- **Permissions** (`acl.ts`): exactly design section 6 plus C3. Computed per request from pool membership at that moment, including: clone checks `SDN.Use` for every NIC; `pool` is hidden without `Pool.Audit`; node load is hidden; unmanaged VMs are filtered from resources and return 403 directly. Bad or missing token → 401.
- **Clone as in C1:** `newid` is taken at once (`nextid` reports it in use); description is written after the first disk; pool added at the end; config carries `lock: clone`.
- **Validation:** linked + `storage`, shrinking, unknown parameters, `sshkeys` that don't decode to valid keys, wrong node (500, "Configuration file ... does not exist"), destroying a running VM. Mutations on a locked VM → 500 `VM is locked (clone)`. `cipassword` reads back as `**********`.
- **Tasks:** real UPID format; durations `{cloneMs:200, otherMs:20}` by default; demo mode `--realistic` gives about a 60 s clone. Progress lines go to the task log.
- **Errors:** message in the HTTP status line plus `{"data":null,"errors":{...}}`.
- **Control API:** `POST /inject {kind, times?, vmid?, ms?}`, `GET /requests`, `POST /reset`, `POST /migrate {vmid,node}`, `POST /vm/patch {vmid,config}`. Kinds: `clone_fail_clean`, `clone_partial` (task fails; VM remains locked and outside the pool), `clone_partial_managed` (task fails; VM remains **in** the pool with the marker), `storage_lock_timeout` (`'storage-vmpool'-locked command timed out`), `clone_reply_lost_started`, `clone_reply_lost_not_started`, `configure_fail`, `resize_fail`, `start_fail`, `shutdown_timeout`, `delete_fail`, `node_offline`, `api_down`, `slow`, `add_net_after_clone` (adds a `vmbr0` NIC).
- **Request log:** time, method, path, parameter **names**, VM IDs touched, and values except secrets.
- **RFB server:** `vncproxy` returns port, prefixed ticket, 8-character password; ticket single use, port expires after 10 s. `vncwebsocket` checks token, `VM.Console`, port and ticket, then speaks RFB 3.8 with VNC authentication. Node's OpenSSL lacks single DES, so use `des-ede3-ecb` with the bit-reversed 8-byte key repeated three times and padding off. 640×400, Raw encoding, honours `SetPixelFormat`, answers update requests. `font.ts` is a small bitmap font. The screen shows `login:` and echoes typed keys, Backspace and Enter. Accept `DesktopSize` requests by ignoring them. Stopping the VM closes the socket.

## 4. Data flow

### 4.1 Normal launch

Browser → `POST /api/vms` → guards → `launch` transaction → 202. `JobRunner.wake()` → job steps call Proxmox and save each result → browser polls `GET /api/vms/:id`.

### 4.2 Job runner

```ts
class JobRunner { start(): void; wake(): void; stop(): Promise<void> }  // stop: no new steps; leaves jobs 'running' for next start
advanceCreate(ctx: JobCtx, job: JobRow): Promise<void>;   // likewise advanceStart, advanceStop, advanceDelete
```

Two lanes: creates (oldest first, `CREATE_CONCURRENCY`) and power/delete (up to 4). On start, `running` jobs resume **before** queued ones are taken. Each step is saved with a conditional UPDATE (`WHERE id=? AND step=?`).

**Task-starting rule:** (1) save `submitted_at`; (2) send the request; (3) save `upid`. After a restart, `submitted_at` set with no `upid` means "unknown outcome" → reconcile. A definite `PveError` answer means it did not start.

Polling errors (`PveUnreachable`, 5xx, offline node) never fail a job by themselves: keep polling with 2 s → 30 s backoff until the step deadline. Deadlines: clone = `CLONE_TIMEOUT_MINUTES`, resize 30 min, power 5 min, delete 30 min. When a clone passes its deadline: `stopTask`, wait up to 5 min for it to stop, then clean up.

### 4.3 Create job

| Step | Does | On restart at this step | On failure |
|---|---|---|---|
| `prepare` | Recheck owner enabled, template approved **and still suitable** (live config). `isVmidFree`; if taken, assign the next ID in a transaction (≤ 20 tries). State → `creating`. | Repeat; nothing exists yet | `create_failed`, no cleanup |
| `clone` | Choose target. Save `baseline_upids` = current `qmclone` tasks on the template's node, and `submitted_at`. POST clone, save UPID. A mutex covers baseline-to-UPID, so only one clone is ever "unknown". | UPID → `clone_wait`. No `submitted_at` → send. Otherwise → `reconcile` | Definite error → `cleanup` |
| `reconcile` | See below | Repeat | see below |
| `clone_wait` | Poll status and progress (shown as percent). Then wait up to `visibleWaitMs` for `assertManaged` to pass. | Continue polling the same UPID | `cleanup` |
| `configure` | `assertManaged`; PUT cores, sockets=1, memory, net0 `virtio,bridge=<VM_NETWORK>,mtu=1`, ciuser, cipassword, sshkeys, ipconfig0 if set. | Repeat (same values; a new MAC is harmless before first boot) | `cleanup` |
| `resize` | Read the disk size. If smaller, resize to the absolute size. Never shrink. | UPID → poll. Unknown → re-read size; resize only if still smaller and unlocked | `cleanup` |
| `verify` | Re-read config: every `netN` bridge is `VM_NETWORK` with at least one NIC; cores, memory and disk match; one data disk. | Repeat | `cleanup`, code `NETWORK_NOT_ALLOWED` or `VERIFY_FAILED` |
| `start` | `assertManaged`, start, poll. State → `running`; erase secret. | UPID → poll. Unknown → running means done, otherwise start | Keep the VM: job `failed`, VM `stopped`, code `START_FAILED`. The user can retry |
| `cleanup` | `isVmidFree` → `create_failed`. Else `assertManaged` → stop if running → destroy → poll → confirm free → `create_failed`. Erase secret. | UPID → poll. Unknown → start again; each action rechecks | `cleanup_failed`, keep `failed_step` and the original error |

**Reconcile a clone with a lost reply** (repeat every `taskPollMs`, up to `reconcileWaitMs`):
1. `assertManaged` passes → the copy finished: continue at `configure`.
2. `qmclone` tasks not in `baseline_upids` and not on any job row: exactly one → adopt its UPID → `clone_wait`. More than one → `cleanup_failed`, code `CLONE_UNKNOWN`.
3. No such task, and the ID is still free when the time is up → the copy never began: clear `submitted_at` and send it once more, **with the same `newid`** (Proxmox refuses an existing one). A second loss → `create_failed` if the ID is free, otherwise `cleanup_failed`.
4. No such task, but the ID is taken → `cleanup_failed`, code `CLONE_UNKNOWN`.

If Proxmox can't be reached, the reconcile clock pauses. Baselines avoid comparing clocks between the console and nodes.

If the secret can't be decrypted (`APP_SECRET` changed): fail with `SECRET_LOST` → `cleanup`.

### 4.4 Start, stop, delete

| Kind | Steps | On restart |
|---|---|---|
| start | recheck every NIC → `assertManaged` → start → poll → `running` | UPID → poll; unknown → compare real status |
| stop | `assertManaged` → shutdown or stop → poll → close screens → `stopped` | same |
| delete | state `deleting`, close screens → ID free? done → `assertManaged` → stop if running → destroy → poll → confirm with `isVmidFree` → `deleted` | UPID → poll; unknown → repeat from "ID free?" |

- A failed start or stop returns the VM to its real status with the error shown. Failed shutdown: `SHUTDOWN_TIMEOUT`, "the VM did not switch off in time; use Force stop".
- Failed delete → `delete_failed`. Limits are released only on `deleted` or `create_failed`.
- `is locked` errors → `VM_LOCKED`: "Proxmox is using this VM, perhaps for the nightly backup. Try again later."

### 4.5 Error propagation

`PveError`/`PveUnreachable`/`GuardError` → job step catches it and saves code and redacted detail → VM DTO. In routes, a Fastify error handler turns `AppError` into its status, `PveUnreachable` and `PveError` into 502, and anything else into 500 `INTERNAL` with a request ID only. The runner catches everything per job; one failure can't stop the loop.

**Shutdown:** stop accepting, `hub.closeAll()`, `runner.stop()`, close the DB, exit within 10 s.

## 5. Edge cases and error handling

Test IDs refer to section 6.

| Module | Scenario | Input | Expected behaviour | Test |
|---|---|---|---|---|
| config | bridge network | `VM_NETWORK=vmbr0` | refuses to start | CF1 |
| config | protected range | `VMID_MIN=1000`, `PROTECTED_VMIDS=1500` | refuses to start | CF2 |
| config | plain http to another host | `http://pve.example` | refuses to start | CF3 |
| config | secret value invalid | bad `APP_SECRET` | error names variable, not value | CF4 |
| auth | unknown user | login `nobody` | same 401 body as wrong password | AU1 |
| auth | too many failures | 11th failure | 429, even with the correct password | AU2 |
| auth | temporary password | any other route | 403 `PASSWORD_CHANGE_REQUIRED` | AU3 |
| auth | expired session | idle 61 min / age 12 h | 401 | AU4 |
| guards | foreign or missing `Origin`, form body | POST | 403 / 415, nothing changed | CS1 |
| guards | extra field | `role`, `vmid`, `network` | 400 | IN1 |
| users | last admin | disable or demote | 409 `LAST_ADMIN` | US1 |
| users | disabled while queued | create waiting | job cancelled, no clone sent | US2 |
| access | another user's VM | every VM route | 404 identical to a random ID | OW1 |
| launch | 5 parallel, limit 1 | same user | one 202, four 409 | QU1 |
| launch | failed cleanup | `clone_partial` | still counts | QU2 |
| templates | vmbr0 NIC | approve 9001 | 409 with reason | TP1 |
| templates | withdrawn while queued | | job fails at `prepare`, no clone | TP2 |
| templates | changed after approval | `net1` on vmbr0 added | refused at `prepare` | TP3 |
| create | NIC appears after clone | `add_net_after_clone` | never started, cleaned up | NW1 |
| create | reply lost, clone started | | same UPID adopted, one clone only | CR1 |
| create | reply lost, not started | | sent once more, one VM | CR2 |
| create | ID in use outside our view | admin's VM 5000 | next ID used | CR3 |
| create | node offline during poll | | continues after recovery | CR4 |
| create | partial VM not in pool | `clone_partial` | `cleanup_failed`, no DELETE sent | CL1 |
| guard | marker missing or different | patched description | nothing changed in Proxmox | CL2 |
| guard | VM migrated | pve1 → pve4 | works on the new node | GD1 |
| delete | already removed by hand | | `deleted`, no DELETE sent | DE1 |
| stop | guest ignores shutdown | | `SHUTDOWN_TIMEOUT`, still running | PW1 |
| screen | reused, expired, other session or VM | | 403, no `vncproxy` call | TK1-TK4 |
| screen | disabled while opening | paused `vncproxy` | closed, no relay | WS3 |
| screen | slow browser | | bounded memory | WS5 |
| runner | wrong key after restart | new `APP_SECRET` | `SECRET_LOST`, cleaned up | RC6 |

## 6. Test specification

`test/helpers.ts`: `startStack(overrides?)` starts a simulator and app on random ports with a temp DB and fast timing (`taskPollMs: 10`, `monitorMs: 30`, `reconcileWaitMs: 300`, `requestTimeoutMs: 500`) and test scrypt cost `N=2^10`; returns clients that keep cookies. `restart()` stops the app abruptly (no graceful step) and rebuilds it on the same DB and simulator. `waitFor(fn, 5000)`. **After every test, `assertVm101Untouched()`** checks that no logged request names 101 or its path. Each file must finish in under 30 s, with Vitest running files in parallel.

```
config.test.ts      CF1-CF4 as in section 5; also: root token refused; X and X_FILE together refused
security.test.ts
  hash and verify; 3 plaintexts of equal seal() give different bytes; wrong AAD fails
  redact removes token, PVEVNC ticket, password
proxmox-client.test.ts
  sshkeys   Input: key with '+' and spaces    Expected: simulator decodes the identical key    Why: double encoding
  linked clone sends no storage, full=0; full sends both
  TLS: openssl makes a CA and server cert in a temp dir. Right CA works; wrong CA fails, no bypass
  POST timeout is not retried
  C5: nextid settings error throws rather than "in use"
auth.test.ts        AU1-AU4; cookie flags; logout ends session; change password ends other sessions
csrf-input.test.ts  CS1, IN1 across EVERY state-changing route (table-driven from app's route list)
admin.test.ts
  every /api/admin route and scope=all as user -> 403; anonymous -> 401
  US1 including two admins demoting each other in parallel -> exactly one succeeds
  audit UPDATE and DELETE via SQL -> abort
ownership.test.ts   OW1
  Input: B calls GET/activity/start/stop/delete/console-ticket with A's ID, changed ID, VM ID number, A's deleted ID
  Expected: byte-identical 404s (request ID aside); no simulator mutations
  Admin: view, stop, delete work; console-ticket -> 404
quota.test.ts       QU1 for each limit; QU2; released only after confirmed deletion
templates.test.ts   TP1 (9001, 9002, 101 all refused), TP2, TP3; unapproved ID launch -> 409
create.test.ts
  happy path: running; config has labnet,mtu=1, cores, memory, 48G, marker; secret NULL afterwards
  NW1, CR1-CR4, storage_lock_timeout message shown, start_fail -> stopped and kept
  queue: 3 launches, concurrency 1 -> never 2 qmclone tasks at once; positions shown
recovery.test.ts    abrupt restart at each point:
  RC1 mid clone_wait -> same UPID, exactly one clone request in total, VM runs
  RC2 after POST, before UPID saved -> adopted
  RC3 intent saved, POST never sent -> one clone in total
  RC4 during resize, configure, start -> finishes
  RC5 during cleanup and delete -> finishes, limits right
  RC6 changed APP_SECRET
cleanup-guard.test.ts  CL1, CL2, GD1
  clone_partial_managed -> removed, state create_failed
  each GuardFailure reason -> zero mutating requests for start/stop/delete/screen
  admin retries cleanup_failed after manual removal -> deleted
power-delete.test.ts   PW1, DE1; force stop; delete running VM stops first; delete_fail -> delete_failed, still counts;
  double-click delete -> one job; backup lock -> VM_LOCKED
console.test.ts
  WS1 VNC handshake through relay, password works, typed key changes the framebuffer
  TK1 reused  TK2 expired  TK3 other session of the SAME user  TK4 ticket for another VM  -> 403, zero vncproxy calls
  WS2 wrong/missing Origin -> 403; no cookie -> 401
  WS3 disable during vncproxy
  WS4 open screen closes within 1 s on: disable, reset, logout, delete, role unchanged elsewhere stays open
       and that user's next HTTP request -> 401
  WS5 paused browser: relay buffer stays below 2 MiB  WS6 idle and max limits
secrets.test.ts
  Runs create, failure, screen. Searches all HTTP bodies, headers, WS text frames, logs, DB file for the token secret,
  VM password and Proxmox ticket. Expected: none (VNC password only in the ready frame)
sim/test: ACLs match design section 6 (101 -> 403; vmbr0 -> 403); C1 visibility; status-line errors; RFB auth accepts right, rejects wrong
web/test: BufferedChannel keeps frame order around onmessage; every API error code and step has a message
```

**Timing note:** use fake clocks only for session, ticket and rate-limit expiry (inject `now()`), never around network code.

**E2E (`e2e/run.mjs`):** Playwright 1.63.0 is installed at `/opt/node-tools`; load it with `createRequire(process.env.PLAYWRIGHT_ROOT ?? '/opt/node-tools/')`. If Chromium isn't found automatically, honour `CHROMIUM_PATH`. Don't install a browser. Start the built server and simulator (clone 3 s). Flow: first admin changes password → approves 9000, sees 9001 refused → creates two users → user A launches, progress moves, VM runs → opens the screen, types `hello`, canvas pixels change → user B sees nothing of A → admin disables A, A's screen closes → admin deletes the VM. Fail on any browser console error, CSP violation or request to another host. Save screenshots of every page, light and dark, plus one at 360 px, in `console/e2e/screenshots/`. Finish in under 60 s.

**Not tested, and why:** noVNC, Fastify, SQLite internals (their own tests); visual pixel comparison (brittle; look at screenshots); real Proxmox (not available: listed in `testing.md` as a checklist to do on the cluster).

## 7. Acceptance criteria

**server**
- [ ] All section 6 server tests pass; `tsc` strict, no `any` in `proxmox/`, `jobs/`, `services/`
- [ ] Every VM route uses `loadVmFor`; no Proxmox mutation compiles without a `ManagedVm`
- [ ] After a crash at any create step there is never a second clone for one VM

**sim**
- [ ] Enforces C1 visibility and section 6 privileges; noVNC renders its screen

**web**
- [ ] Every page usable by keyboard; both themes; no request leaves the origin
- [ ] `check:bundle` finds no `PVE_`, `PVEAPIToken`, or external URLs that the browser would load

**container and docs**
- [ ] `ARG NODE_IMAGE=node:22-bookworm-slim`; stages: build, production dependencies, final. Final runs as uid 10001, `VOLUME /data`, `HEALTHCHECK` using `healthcheck.mjs`, no simulator or dev dependencies. If better-sqlite3's prebuilt file can't be downloaded, install build tools in the build stage only
- [ ] Runs with `--read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges --network none` and answers its healthcheck (Proxmox shown unreachable). The healthcheck handles direct TLS by connecting to loopback with the configured certificate as its CA and `servername` set from `PUBLIC_URL`
- [ ] Installs on a server without internet: `docker buildx build --platform linux/amd64` on the laptop (ARM, so emulation is needed), `docker save`, `scp`, `docker load`
- [ ] `install.md` uses placeholders (`<CONSOLE_HOST>`, `<PVE_NODE_NAME>`) and says "ask the admin" for addresses. Covers: pools; role; user **and** token ACLs (intersection); checking that the token has nothing on `/vms/101` and `vmbr0`; moving template `net0` to `labnet`; CA file; HTTPS; backup of `/data` and `APP_SECRET`; updating; undo steps. Each step: why, command, expected output. Mark commands as not yet run on the cluster
- [ ] It warns that the nightly job backs up **all** VMs, including student VMs, over slow storage, and that VM 101 must not be touched
- [ ] `check:secrets` (scans tracked files for 10.x addresses under `console/` and `docs/console/`, UUID tokens, private keys, `.env`) passes

**Overall system**
- [ ] `npm ci && npm run build && npm run typecheck`, all test commands and e2e pass from a clean clone, each test command within about a minute
- [ ] `compose.demo.yaml` starts a working demo with generated secrets, using `network_mode: "service:sim"` so the simulator is on loopback
- [ ] Docs state plainly: tested only against the simulator

## 8. Implementation order

1. Workspaces, `.gitignore`, tsconfig, pinned lockfile. Confirm TypeScript 7 and better-sqlite3 build and load. Everything depends on this.
2. `sim` API, ACLs, tasks, control. All later tests need it.
3. `config`, `db`, `security`, `errors`. Can parallelise with #2.
4. `proxmox/client`, `parse`, `guard`, with tests. Depends on #2, #3.
5. `app.ts`, HTTP guards, auth, users, audit, admin routes. Depends on #3.
6. Templates, `launch`, `access`, VM routes. Depends on #4, #5.
7. Job runner, create, reconcile, cleanup, then power/delete, monitor. **Run the recovery and guard tests before going on**: this is the riskiest part.
8. `sim/rfb`, `font`; then hub, upgrade, relay. Depends on #5, #6.
9. Web: API client and layout, login, VM pages, wizard, admin pages, screen. Can start after #5 against the simulator.
10. Secrets test, e2e with screenshots; look at each screenshot and fix problems.
11. Dockerfile, compose files, container checks.
12. Docs, design.md corrections (C1, C3), README link, `check:secrets`. Full run from a clean clone.

Commit after each numbered item, only with passing tests.

## 9. Coordinator additions (binding)

- A1: the `start` step of a create job (and `requestStart` jobs) rechecks that the VM's owner is enabled. If not, the VM is kept, not started: job `failed`, VM `stopped`, code `OWNER_DISABLED`.
- A2: work is split. The coder owns `console/server`, `console/sim`, `console/Dockerfile`, compose files, `console/scripts`, `.env.example`. The coordinator owns `console/web`, `console/e2e`, `docs/`, root README. `server/src/api-types.ts` is the shared contract: the coordinator wrote it; tell them before changing it.
