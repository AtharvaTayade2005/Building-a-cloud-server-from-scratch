# Cloud console: design

A web page where campus users log in and create, use and delete their own VMs, without ever
touching the Proxmox web UI. This document says what the console contains and *why* it is built this
way. It holds no addresses or secrets; the install guide uses placeholders.

**Status:** written and tested against a simulator only. That is not proof that it works on the real cluster.

## 1. The big picture

```text
 Browser  ──HTTPS + login cookie──►  Console server  ──HTTPS + API token──►  Proxmox VE API
 (React)  ◄──VM screen (WebSocket)──  (Node.js)      ◄──VM screen──────────  (pve1/pve3/pve4)
                                         │
                                         └── SQLite file: users, limits, VMs, jobs, activity log
```

The console server is a **gatekeeper**. Proxmox sees only one client (the API token), so Proxmox
cannot tell user A from user B. The console must therefore check, on *every* request, who is asking and
whether the VM is theirs. The browser never receives the Proxmox token.

| AWS | Here |
|-----|------|
| IAM | Users with role `admin` or `user` |
| EC2 | Launch wizard; start, stop, reboot, reset, pause, delete; small/medium/large, changeable while off |
| CloudWatch | Graphs of processor, memory, network and disk |
| Key pairs | Saved SSH public keys |
| Tags | Tags and notes on a VM, kept by the console only |
| AMI | Templates that an admin has approved |
| EC2 Connect | VM screen in the browser (noVNC) |
| EBS volumes | Up to 4 extra disks per VM; add, grow, remove |
| EBS snapshots | Snapshots of the disks and rollback |
| AWS Backup | Backups to a separate storage and restore over the same VM (optional) |
| Security groups | Inbound rules per VM, in the VM's own Proxmox firewall |
| Service Quotas | Limits per user: VMs, vCPU, memory, disk, snapshots, backups |
| CloudTrail | Append-only activity log |

Administrators also have a read-only Cluster page: nodes, storage, Ceph health and the cluster firewall switch.

**Left out on purpose:**

| Left out | Why |
|---|---|
| Changing nodes, storage, networks, high availability, Proxmox users | They need `Sys.Modify`, `Datastore.Allocate`, `SDN.Allocate` or `Permissions.Modify`, so a stolen token could take over the cluster |
| Migration, ISO drives, hardware type, more network cards, PCI/USB, making templates | Administration of the cluster, not use of a VM |
| Snapshots with memory, suspend to disk | Need more rights and much storage |
| Restore into a new VM, scheduled backups or snapshots, rules for outgoing traffic | More state and more ways to fill the storage; not needed yet |
| Switching the cluster firewall on | One wrong rule cuts off the whole cluster. It is the data centre admin's decision |
| Private networks, S3, Terraform, command line | Separate work |

## 2. Screens

| Screen | Who | What it does |
|--------|-----|--------------|
| Login, change password | everyone | A temporary password must be changed before anything else works |
| Dashboard | everyone | Limits used, own VMs by state, recent activity |
| VMs | everyone | Own VMs. Admins can switch to all users' VMs |
| Launch wizard | everyone | Name → template → size → login (user name + password and/or SSH key) → review |
| VM details | owner, admin | State, job progress, start, shut down, reboot, force stop, delete; under "More": reset, pause, change size, start at boot |
| — Details tab | owner, admin | Facts, IP address and uptime while running, notes and tags |
| — Monitoring tab | owner, admin | Graphs for the last hour, day, week or month |
| — Storage tab | owner, admin | Disks: add, grow, remove |
| — Security tab | owner, admin | Inbound rules, and whether they take effect |
| — Snapshots and backups tab | owner, admin | Take, roll back, delete; make, restore, delete |
| — Activity tab | owner, admin | The console's activity log and Proxmox's own tasks for the VM |
| SSH keys | everyone | Save and remove own public keys |
| VM screen | **owner only** | The VM's screen and keyboard in the browser |
| Users | admin | Create, disable/enable, reset password, role, limits |
| Templates | admin | Approve or withdraw a template |
| Activity log | admin | Everything, with filters |
| Cluster | admin | Nodes, storage, Ceph health, cluster firewall. Read only |

An admin can stop or delete another user's VM (needed to run the service), but can't open its
screen: a logged-in screen gives access to that person's data.

## 3. Database (SQLite)

SQLite is one file, needs no separate server, and is enough for one console process and a campus-sized number of users.

| Table | Holds | Notes |
|-------|-------|-------|
| `users` | name, password hash, role, disabled, must-change-password, limits | Passwords stored only as salted `scrypt` hashes |
| `sessions` | hash of the session cookie, user, expiry | Hash only, so a stolen database file has no usable cookies |
| `templates` | Proxmox VM ID, display name, approved, minimum disk | Only approved rows can be launched |
| `vms` | random public ID, owner, Proxmox VM ID (unique), name, size, cores, memory, disk, state, error | The size is copied in, so later size changes don't alter old VMs |
| `jobs` | VM, kind (create, start, stop, delete, reboot, reset, pause, resume, change_size, start_at_boot, disk_add, disk_grow, disk_remove, snapshot_create, snapshot_delete, rollback, firewall, backup_create, backup_delete, restore), step, percent, Proxmox task ID, error | Lets work continue after a console restart |
| `ssh_keys` | user, name, public key, fingerprint | Each person sees only their own. The private key never reaches the server |
| `snapshots` | VM, random public ID, name in Proxmox, label, disk size, state | The label stays here |
| `backups` | VM, random public ID, storage, file name, label, disk names and size, state | Found in Proxmox by the ID in the backup's notes |
| `console_tickets` | hash of a one-time ticket, user, session, VM, expiry, used-at | See section 5 |
| `audit_log` | time, who, action, target, result, source address, detail | Database triggers refuse UPDATE and DELETE |

VM states: `queued → creating → running ⇄ stopped`, `deleting → deleted`, plus `create_failed`
(cleanup finished), `cleanup_failed` and `delete_failed` (something may remain; an admin can retry).

`vms` also holds `paused`, `start_at_boot`, `notes`, `tags` and `firewall` (the saved security group). The layout is version 2. A version 1
database is copied to a `.bak` file and then upgraded, each step in one transaction.

## 4. Creating a VM is a background job

Ceph currently writes at about 6 MB/s, so copying a template can take many minutes and creation has timed out before.
A web request can't wait that long, so the request only *records* the VM and answers at once. A worker does the steps:

1. **Reserve.** In one database transaction: check the limits, choose a VM ID, insert the VM and its job.
2. **Copy** the template (`clone`), into the console's pool, with a marker in the VM's description.
3. **Configure** CPU, memory, network card and cloud-init login.
4. **Grow the disk** to the chosen size.
5. **Check** that every network card is on an approved network. If not, the VM is never started.
6. **Start.**

Copies run **one at a time** by default (`CREATE_CONCURRENCY=1`), because several at once on a slow storage
network would make all of them time out. Waiting users see their place in the queue.

Proxmox returns a task ID (UPID) for long work. The console stores it and polls it. After a restart it carries on polling the
same task instead of starting a second copy.

**If a step fails:** the page shows which step failed, what it means, and Proxmox's own message. The
console then cleans up its own partial VM. Before *any* delete, all of these must be true:

- the VM ID is inside the console's reserved range and not on the protected list (101 is always protected);
- the console's database has a row for this VM ID;
- the VM is in the console's resource pool;
- the VM's description contains the marker with this VM's random ID.

If one is not true, nothing is deleted and the VM is marked `cleanup_failed` for an admin to look at.
The same check guards start, stop and the VM screen.

**If the reply to the copy request is lost** (timeout), the console doesn't know whether the copy began. It must not
blindly try again, or there could be two copies. It can't just look for the new VM either: Proxmox adds a VM to
the pool only when the copy is *finished*, and until then the token has no rights on it, so it's invisible. The
console therefore looks in its own list of Proxmox copy tasks for one that wasn't there before, and follows that task.
Only if no copy task exists and the VM ID is still free does it ask again, with the same VM ID (Proxmox refuses a used ID).

For the same reason, a half-copied VM left by a crashed node can't pass the checks above. The console leaves it alone
and marks the VM `cleanup_failed`, so an admin removes it by hand. That's deliberate: a console that deletes things it can't
identify is more dangerous than one that asks for help.

If an account is disabled while its VM is being copied, the VM is kept but not started.

A **deletion** stops the VM first, then destroys it. Limits are released only when Proxmox confirms.

### Later actions on a VM

Every change goes through the same path: ownership check, state and limit check with the reservation in one transaction, a job,
the guard, then Proxmox.

- **Never twice:** if the reply to a reboot or reset is lost, the console does not send it again; the job ends with
  "cannot tell". Other changes can safely be repeated, and the console first looks whether the result is already there. For a
  backup, restore or rollback it also looks in Proxmox's task list for its own task, and follows that one: a backup can wait
  hours for the nightly job with nothing else to show for it.
- **Every start and reboot checks** both the settings in force and those waiting for the next start: every network card on
  `VM_NETWORK`, and no more processors or memory than the console gave the VM. A saved security group is applied first.
- **Change size** needs a stopped VM. The larger of old and new is reserved until the console has read what the VM really has.
  Reading it can only confirm or lower what was reserved, and counts the settings in force and the waiting ones.
- **Notes and tags** stay in the console's database, so they can't break or fake the marker in the Proxmox description.
- **Live data** is read only after the guard. What the guest agent reports is filtered to real, non-local IP addresses.
  Proxmox's task list is limited to tasks since the VM was made (numbers are reused), and server names, accounts and
  addresses are removed from error texts.

### Disks, snapshots, security groups and backups

- **Disks:** only `scsi` disks other than the boot disk can be removed, and only the file the console saw when the request
  was made. Disks only grow. Not while snapshots exist.
- **Snapshots** save the disks, not memory. A **rollback** needs a stopped VM and never starts it. Proxmox puts old settings back with
  the disks, so the console then writes the current processors, memory, security group and start-at-boot again, and checks
  the network card. Start-at-boot is off until all of that has worked, because Proxmox starts such a VM without any check;
  switching it on runs the same checks as Start. Space for larger old disks is checked against the limit first.
- **Security group:** the console owns the VM's whole firewall. It keeps the MAC filter on; "off" means all incoming
  connections are allowed. Sources are IPv4 addresses or blocks only, never names of Proxmox address sets.
- **Backups** are recognised only by a random ID in their notes, because VM numbers are reused. They are marked
  "protected" so a pruning job keeps them. **Restore** overwrites a stopped VM of the same owner and then applies the current
  settings. A restore that began and failed leaves the VM marked "Needs an admin", and it cannot be started. Restores and
  rollbacks have no time limit. One whose server stays off for 30 minutes is given up and its VM left for an admin, so the
  others waiting for their turn go on. **Deleting a VM** removes its
  backups first, because the right to remove them disappears with the VM. If the VM is already gone, the files are listed
  in the activity log for an admin. An admin can also delete a VM and leave its backups, when they cannot be removed.
- Every snapshot and backup is looked up by its ID **and** its VM, so one user cannot name another's.
- Snapshots and backups are limited to 30 requests per user per hour.

## 5. Security rules

**Identity**
- Session cookie: 256 random bits, `HttpOnly`, `SameSite=Strict`, `Secure` when served over HTTPS; idle and absolute expiry.
- The user row is read from the database on every request. Nothing about permissions is cached in the browser or the cookie.
- **Disabling an account** deletes its sessions and tickets, closes its open VM screens immediately, and stops its queued creations.
  Resetting a password does the same for sessions and screens. The user's VMs are kept.
- Login attempts are rate-limited. The strict limit counts one account *from one address*, so a stranger can't lock the real admin out by typing wrong passwords. A looser limit per account slows down guessing from many addresses. The error never says whether the user name exists.
- The last active admin can't be disabled or demoted.

**Ownership (the most important rule)**
- One function loads a VM *for a given user*. Every VM route uses it. Someone else's VM gives the same 404 as a VM that doesn't exist, so IDs can't be probed.
- Public IDs are random; the Proxmox VM ID is never accepted from the browser.

**VM screen**
- The browser asks for a ticket (an ownership-checked POST). It is random, works **once**, expires in 30 seconds, and is tied to user, login session and VM.
- Opening the WebSocket needs the ticket *and* the same session cookie *and* the right `Origin`. Ownership and account state are checked again at that moment.
- An open screen is closed on logout, disable, password reset and VM deletion.
- The server opens the Proxmox side itself. The browser gets only a one-time VNC password for that one screen, never the API token or a Proxmox ticket.

**Input**
- Templates: only by the console's own ID, and only if approved now (checked again when the job starts).
- Network: the browser doesn't choose it. The server uses `VM_NETWORK` (default `labnet`). The server refuses to start with a `vmbr*` name, and step 5 above checks the finished VM.
- Unknown fields in a request are refused, so a request can't smuggle in `role`, `vmid` or `network`.
- State-changing requests need a JSON body type and a matching `Origin` (protects against another site using the victim's cookie, "CSRF").

**Secrets**
- The token comes from a file or environment variable, is never logged, and never returned by an endpoint.
- The VM login password is needed only until cloud-init is configured. Until then it's kept encrypted (AES-256-GCM, key from `APP_SECRET`) and erased when the job ends.
- The connection to Proxmox checks its certificate against the cluster's CA file. There is no "ignore certificate" switch.

**Limits**
- Checked and reserved in the same `BEGIN IMMEDIATE` transaction. Two simultaneous requests are handled one after the other, so both can't take the last place.
- A VM counts until it's really gone, including failed ones that couldn't be cleaned up.

## 6. What the Proxmox token may do

One user, one privilege-separated token, not root. The rights must be given to **both** the user and the token,
because Proxmox only allows what both have:

| Path | Privileges | Why |
|------|-----------|-----|
| `/pool/<console pool>` | VM.Allocate, VM.Audit, VM.PowerMgmt, VM.Console, VM.Config.CPU/Memory/Network/Cloudinit/Disk/Options, Pool.Audit. Optional: VM.Snapshot, VM.GuestAgent.Audit (read only: IP address), VM.Backup | Manage only VMs in this pool |
| `/pool/<template pool>` | VM.Audit, VM.Clone, Pool.Audit | Copy templates, but not change or delete them. Pool.Audit is read-only: without it Proxmox hides which pool a template is in |
| `/storage/vmpool` | Datastore.AllocateSpace, Datastore.Audit | Create disks |
| `/sdn/zones/pilot/labnet` | SDN.Use | Attach to the lab network only |
| `/storage/<backup storage>` (optional) | Datastore.AllocateSpace, Datastore.Audit | Write and remove backups |
| `/nodes`; `/` without propagation (optional) | Sys.Audit | Cluster page. Read only |

This is the second wall: even if the console had a bug, the token has no rights on VM 101 (not in either pool) or on `vmbr0`.
Consequence: a template must have its network card on `labnet`, because Proxmox checks the network when copying.

**Preflight** (`server/dist/preflight.js`) compares this table with what Proxmox reports (`GET /access/permissions`), and checks the
address, certificate, pools, storage, network, template and VM numbers. It sends only reading requests, never opens the database and prints
no secret. It does not try the VM screen: that needs a running VM, so the first check by hand is to open one.

**Running on the laptop** uses the same program with plain Node at `http://127.0.0.1:8080`. It listens on that address only, so passwords
never cross the network unencrypted. The connection to Proxmox is checked against the CA file there too.

With `PVE_BACKUP_STORAGE` set, preflight also checks that storage and warns if backups would fail.

## 7. Known limits

- The graphs, the agent and the task list are unproven on a real cluster.
- A snapshot can grow to the size of the disk as the VM keeps writing. The limit counts snapshots, not the space they use.
- Backups on a Ceph file system are on the same disks as the VMs: they protect against mistakes, not against losing Ceph.
- Security groups have no effect until the cluster firewall is on. A rollback or restore writes them again afterwards.
- `labnet` has no DHCP server or internet route yet, so VMs get no address unless one is added. `VM_IPCONFIG` is empty by default; set `ip=dhcp` later. The VM screen works without a network.
- Port isolation on `labnet` works per node: VMs on different nodes can still reach each other.
- One console process only. Two would break rate limits, screen closing and the job queue.
- If the console is down, VMs keep running; users just can't manage them.
