# Progress log: PVMSS and PVE Panel build plan

One entry per step of "Build plan: PVMSS and PVE Panel side by side", in the order it was run.
No IPs, tokens or passwords are recorded here.

## Shared base

### Step 2.1: Check CephFS (Stage 2, "Check the shared folder"). 21 Dec 2026. **Passed after fix**

Commands (pve1, read-only): `ceph -s`, `ceph fs status`, `pvesm status`

| Check | Expected | Result | OK? |
|-------|----------|--------|-----|
| Ceph health | `HEALTH_OK` | `HEALTH_OK` | Yes |
| Monitors | 3 in quorum | 3 daemons, quorum pve1, pve3, pve4 (leader pve1) | Yes |
| Managers | 1 active + standbys | pve3 active; standbys pve4, pve1 | Yes |
| OSDs | 3 up, 3 in | 3 up, 3 in | Yes |
| Placement groups | all `active+clean` | 97 of 97 `active+clean` (4 pools) | Yes |
| CephFS | `cephfs` active | `cephfs` active, volumes 1/1 healthy, pools `cephfs_metadata` + `cephfs_data` | Yes |
| Metadata servers (MDS) | 1 active **with standbys** | `mds: 1/1 daemons up`: only pve1, **no standby** | **No** |
| Proxmox storage | `cephfs` active | `cephfs`, `local`, `local-lvm`, `vmpool` all active | Yes |

Capacity at this point: 13 GiB used of 33 TiB raw; about 10.3 TiB available per pool (3 copies).

**Problem:** only one MDS (on pve1). If pve1 goes down, CephFS, and with it the backups and
ISOs stored there, is unavailable until pve1 is back. The VM disks on `vmpool` (RBD) are not
affected, because RBD doesn't use an MDS.

**Fix (approved and run):** `pveceph mds create` on pve3, checked (`mds: 1/1 daemons up, 1 standby`),
then on pve4. Both printed "starting service 'ceph-mds@<node>.service'" with no errors.

**Re-check result:**

| Check | Result | OK? |
|-------|--------|-----|
| `ceph -s` health | `HEALTH_OK`, 97/97 PGs `active+clean` | Yes |
| MDS | `mds: 1/1 daemons up, 2 standby` | Yes |
| `ceph fs status` | pve1 `active`; STANDBY MDS: pve4, pve3 | Yes |

CephFS now keeps working if any one node goes down: a standby takes over as the active MDS.

### Step 2.2a: `cephfs` storage accepts backups. 21 Dec 2026. **Passed**

Command (pve1, read-only): `grep -A6 '^cephfs:' /etc/pve/storage.cfg`

| Setting | Result |
|---------|--------|
| path | `/mnt/pve/cephfs` |
| content | `snippets,iso,import,vztmpl,backup`: includes **backup** |
| fs-name | `cephfs` |

No change was needed. Next: create the nightly backup job (2.2b).

### Step 2.2b: Create the nightly backup job. 21 Dec 2026. **Passed**

Command (approved, pve1):
`pvesh create /cluster/backup --schedule 02:00 --storage cephfs --all 1 --mode snapshot --compress zstd --prune-backups keep-last=3 --enabled 1 --comment "Nightly backup to cephfs"`

(The first paste failed with `$'\E[200~pvesh': command not found`, a bracketed-paste marker from
the terminal; nothing was created. The second paste worked.)

Check: `pvesh get /cluster/backup` (exactly one job) and `cat /etc/pve/jobs.cfg`:

| Setting | Result |
|---------|--------|
| schedule | `02:00` daily |
| storage | `cephfs` |
| selection | `all 1` (every VM/CT on every node) |
| mode | `snapshot` |
| compress | `zstd` |
| retention | `keep-last=3` |
| enabled | `1` |

Undo: Datacenter → Backup → Remove, or `pvesh delete /cluster/backup/<job-id>`.

### Step 2.3a: Locate VM 101, check ID 901 is free. 21 Dec 2026. **Passed**

Command (pve1, read-only): `ls /etc/pve/nodes/*/qemu-server/`

| Node | VM configs |
|------|------------|
| pve1 | `101.conf` |
| pve3 | none |
| pve4 | none |

VM 101 runs on **pve1**, so the backup and restore test run there. No `901.conf` exists, so the
restore can't overwrite anything. The old Ubuntu VM 100 no longer exists.

### Step 2.3b: Manual backup of VM 101 to cephfs. 21 Dec 2026. **Passed**

Command (approved, pve1): `vzdump 101 --storage cephfs --mode snapshot --compress zstd`

| Item | Result |
|------|--------|
| VM | 101 `test-vm`, running; disk `scsi0` = `vmpool:vm-101-disk-0`, 32 GiB |
| Mode | snapshot (VM kept running; "skipping guest filesystem freeze - disabled in VM options") |
| Archive | `/mnt/pve/cephfs/dump/vzdump-qemu-101-2026_12_21-12_07_09.vma.zst` |
| Data | 32.00 GiB read, 28.31 GiB (88%) was empty (sparse) |
| Archive size | 2.03 GB |
| Duration | 8 min 26 s (12:07:09 → 12:15:35) |
| Result | `Backup job finished successfully` |

Observation: write speed to cephfs was mostly 5–14 MiB/s. Every write is stored 3 times, on HDDs,
over the shared 1 GbE management NIC. Fine for one small VM; worth revisiting (the nic1 storage
network) before many student VMs are backed up nightly.

Check (read-only): `ls -lh /mnt/pve/cephfs/dump/`: the `.vma.zst` archive (2.1G; `ls -h` rounds
up) and its `.log` (3.0K), both dated Dec 21 12:15.

### Step 2.3c: Restore VM 101's backup as VM 901. 21 Dec 2026. **Passed without login test (author's decision)**

Command (approved, pve1):
`qmrestore /mnt/pve/cephfs/dump/vzdump-qemu-101-2026_12_21-12_07_09.vma.zst 901 --storage vmpool --unique 1`

What happened: the command ran **twice**, most likely a double paste. The first run restored VM 901;
the second refused with `VM 901 already exists on node 'pve1'` and changed nothing.

Read-only checks on VM 901:

| Check | Result | Meaning |
|-------|--------|---------|
| `qm config 901` | `name: test-vm`, `scsi0: vmpool:vm-901-disk-0,...,size=32G`, `cpu: host`, 2 cores, 4096 MB, no `lock:` line | Complete restore, not in progress |
| `meta` | `rtime` = 21 Dec 2026 12:18:10 IST (`ctime` 17 Dec is VM 101's original creation, carried over) | Restored 3 minutes after the backup finished |
| `net0` | still present, new MAC (`--unique 1`) | To be removed next |
| `qm status 901` | `stopped` | A restore doesn't start the VM |
| `rbd ls vmpool` | `vm-101-disk-0`, `vm-901-disk-0` | The copy has its own disk; VM 101's disk is untouched |
| `grep -a qmrestore /var/log/pve/tasks/index` | `...:qmrestore:901:root@pam: 6B28CDEB OK`, one task only | Restore ran 12:18:10 → 12:27:47 (about 9.5 min) and finished **OK**. The refused second run never started a task |

Then (approved, pve1): `qm set 901 --delete net0` → `update VM 901: -delete net0`; `qm start 901`.

| Check | Result | OK? |
|-------|--------|-----|
| `qm status 901` | `status: running` | Yes |
| `qm config 901` | `boot: order=ide2;scsi0`, `scsi0: vmpool:vm-901-disk-0`, **no `net0`** | Yes |
| Console login + `hostname` | Skipped: VM 101's login password isn't remembered (the copy has the same one). The author decided the login test isn't required | Skipped |

Note: the plan's check "VM 901 booted and accepted a login" was only partly done. The restore
task, the disk and a running VM were verified, but no login. VM 101's password should be recovered
(rd.break reset) or recorded safely before VM 101 is needed again.

### Finding during 2.3c: console login showed a VM with a network card. 21 Dec 2026. **Open**

The author logged in as root on a console with hostname `rocky-vm`. `ip -br a` there showed
`ens18 UP` with an address on the **management subnet**. VM 901 has no network card, so this was
most likely **VM 101**, not the copy.

The address shown is **not one the admin assigned for VMs** (the VM IP range is still an open
question). That risks an IP conflict on the data-centre network. To check: where the address came
from, whether another device uses it, and whether VM 101 should be disconnected until the admin
assigns an IP.

Step 2.3d (delete VM 901) is on hold until it's clear which VM is which.

Follow-up checks:

| Check | Result |
|-------|--------|
| `qm config 101` on pve1 | **`Configuration file 'nodes/pve1/qemu-server/101.conf' does not exist`**. At 2.3a, VM 101 was on pve1 |
| `nmcli ... con show ens18` (inside the VM) | `ipv4.method: manual`, an address on the management subnet set **by hand**, gateway = the subnet gateway |
| `ip neigh show <address>` | not run yet |

**Stopped.** VM 101's config is no longer on pve1: it was either moved to another node or removed.
The VM 101 backup from 12:07 on cephfs is untouched, so VM 101 can be restored if needed.
Nothing is to be deleted (including VM 901) until it's clear what happened.

Where VM 101 is (read-only checks):

| Check | Result |
|-------|--------|
| `ls /etc/pve/nodes/*/qemu-server/` | pve1: `901.conf`; **pve3: `101.conf`**; pve4: none |
| `rbd ls vmpool` | `vm-101-disk-0`, `vm-901-disk-0`: both disks intact |
| Migrate/destroy tasks in pve1's task index | one `qmigrate:101 ... OK`, dated **17 Dec 15:23–15:24 IST** (the earlier live-migration test); no destroy tasks |
| `ip neigh show <address>` on pve1 | empty: pve1 hasn't talked to that address recently (doesn't prove it's free) |

**Result:** VM 101 is **not lost**. It's on pve3 with its disk intact, so it was moved, not
deleted. Open question: at 2.3a and during the backup (12:07) VM 101 was on pve1, so it was moved
again after 12:15 today. That move isn't in pve1's task index yet (to check: recent tasks in
`/var/log/pve/tasks/active`).

More checks:

| Check | Result |
|-------|--------|
| `grep -a qmigrate /var/log/pve/tasks/active` | only the same 17 Dec migration; **no migration task today** |
| VM 101 `net0` on pve3 | MAC `BC:24:11:09:FD:44` = the console where the author logged in as root, so **that console was VM 101** (its root password was reset, not VM 901's) |

Still open: VM 101 was on pve1 at 2.3a and during the backup, and is now listed on pve3, with no
migration task recorded today. Next check: which node actually runs VM 101's process (`kvm -id 101`),
to make sure it runs on exactly one node.

Process check (read-only):

| Node | `pgrep -af "kvm -id 101 "` | `qm status 101` |
|------|----------------------------|-----------------|
| pve1 | no output | n/a |
| pve3 | one `/usr/bin/kvm -id 101 -name test-vm ...` process (disk `vmpool/vm-101-disk-0`, MAC `BC:24:11:09:FD:44`) | `running` |

**Passed:** VM 101 runs on exactly one node (pve3), and its config is on the same node. No risk of
two copies writing to the same disk.

How it moved from pve1 (2.3a, re-checked from the screenshot) to pve3 is still unexplained: no
migration task today in pve1's task files. Optional: check the VM 101 task history on pve1 and pve3.

### VM 101 network disconnected until the admin assigns an IP. 21 Dec 2026. **Passed**

Change (approved, web UI): pve3 → VM 101 → Hardware → Network Device (net0) → Edit → **Disconnect**.

Check (pve1, read-only): `grep net0 /etc/pve/nodes/pve3/qemu-server/101.conf` →
`net0: virtio=BC:24:11:09:FD:44,bridge=vmbr0,firewall=1,link_down=1`

VM 101 keeps running, but it's off the network, so its hand-set address can't clash with another
device. Undo: untick Disconnect, once the admin has assigned a VM address and it has been set with
`nmcli` inside the VM.

### Step 2.3d: Delete the test copy VM 901. 21 Dec 2026. **Passed**

Commands (explicit approval, pve1): `qm stop 901`, `qm destroy 901 --purge`
(output included "purging VM 901 from related configurations").

| Check | Result |
|-------|--------|
| `ls /etc/pve/nodes/*/qemu-server/` | only `101.conf`, under pve3 |
| `rbd ls vmpool` | only `vm-101-disk-0` |

VM 101, its disk, the backup file and the nightly job are unchanged.

**Restore test summary (2.3):** backup taken (2.03 GB, 8.5 min), restored as a copy (about 9.5 min, task
OK), copy started without a network card, copy deleted. The login test on the copy was skipped.

### Step 2.4: One backup copy off the cluster. 21 Dec 2026. **Passed**

Copied with `scp` (run on the laptop; read-only on the server) into a `pve-backups` folder in the
author's Windows profile, **outside** the Git project: the VM 101 `.vma.zst` archive and its `.log`.

| Where | SHA256 of `vzdump-qemu-101-2026_12_21-12_07_09.vma.zst` |
|-------|-----------------------------------------------------------|
| pve1 (`sha256sum`) | `88c8ca2cdd25e8c7bc71bc5232af05d414c87a3bbc85df8767e4a79320675285` |
| laptop (`certutil -hashfile ... SHA256`) | `88c8ca2cdd25e8c7bc71bc5232af05d414c87a3bbc85df8767e4a79320675285` |

Identical, so the off-cluster copy is complete and undamaged.

### Shared base step 2 (Backups): **Done**

| Plan item | Status |
|-----------|--------|
| CephFS (with standby MDS) | Done (2.1) |
| Nightly job: 02:00, all VMs, snapshot, zstd, keep 3, to `cephfs` | Done (2.2) |
| Restore test | Done (2.3); restore and boot verified, login on the copy skipped |
| One copy off the cluster | Done (2.4) |

Open items from this step: VM 101 is on pve3 (how it moved there today is unexplained) and its
network is disconnected until the admin assigns a VM IP. VM 101's root password was reset; keep it
outside the repo.

## Shared base step 3: Network for PVMSS (VXLAN zone `pilot`, VNet `labnet`)

### Step 3.0: Pre-checks before the SDN change. 21 Dec 2026. **Passed on all three nodes**

| Check (pve1, read-only) | Result |
|-------------------------|--------|
| `pvesh get /cluster/sdn/zones` | empty, no zones yet |
| `pvesh get /cluster/sdn/vnets` | empty, no VNets yet |
| `grep -n "interfaces.d" /etc/network/interfaces` | line 29: `source /etc/network/interfaces.d/*` |
| `ifquery --check -a` | all `[pass]`: `lo`, `nic1` (static, private /24), `vmbr0` (bridge-ports `nic0`, management address) |

Finding: `nic1` already has a static private address, so a second network on nic1 exists on pve1.
The older notes said nic1 was "not set". To confirm on pve3 and pve4, and update the docs.

| Check (pve3, read-only) | Result |
|-------------------------|--------|
| `grep -n "interfaces.d" ...` | line 29: `source /etc/network/interfaces.d/*` |
| `ifquery --check -a` | all `[pass]`: `lo`, `nic1` (static, same private /24 as pve1), `vmbr0` (bridge-ports `nic0` + `fwpr101p0`) |

- `fwpr101p0` is VM 101's firewall port on `vmbr0`, which confirms again that VM 101 runs on pve3.
- pve3's management address answers the old open question about which of pve3/pve4 has which
  address (the mapping is recorded outside this file).

| Check (pve4, read-only) | Result |
|-------------------------|--------|
| `grep -n "interfaces.d" ...` | line 29: `source /etc/network/interfaces.d/*` |
| `ifquery --check -a` | all `[pass]`: `lo`, `nic1` (static, same private /24), `vmbr0` (bridge-ports `nic0`) |

All three nodes: no existing SDN config, the SDN include line is present, and the running network
matches the config files. Node-to-address mapping is now confirmed for all three nodes, and each
node has its own address on the nic1 network.

### Step 3.1: Create VXLAN zone `pilot` and VNet `labnet`. 21 Dec 2026. **Passed**

Commands (approved, pve1):
1. `pvesh create /cluster/sdn/zones --zone pilot --type vxlan --peers <the three management addresses> --mtu 1450`
2. `pvesh create /cluster/sdn/vnets --vnet labnet --zone pilot --tag 10001 --isolate-ports 1`
   (it succeeded, which needs the `pilot` zone to exist)
3. `pvesh set /cluster/sdn` → "reloading network config" on pve1, pve3, pve4; task `reloadnetworkall`

| Node | `ip -br link show labnet` |
|------|---------------------------|
| pve1 | `labnet UP ... <BROADCAST,MULTICAST,UP,LOWER_UP>` |
| pve3 | `labnet UP ... <BROADCAST,MULTICAST,UP,LOWER_UP>` |
| pve4 | `labnet UP ... <BROADCAST,MULTICAST,UP,LOWER_UP>` |

SSH and the web UI stayed up during the reload. No firewall change.

For later: when the Proxmox firewall is turned on, allow UDP 4789 (VXLAN) between the nodes.
Known limit (from the plan): VMs on different nodes can reach each other on `labnet`.

## Shared base step 4: Template 9000 for PVMSS

### Step 4.0: Pre-checks. 21 Dec 2026. **Passed (ISO missing; to upload next)**

| Check (pve1, read-only) | Result |
|-------------------------|--------|
| `ha-manager status` | quorum OK; CRM master pve4; LRM active on pve3; **`service vm:101 (pve3, started)`**: VM 101 is under HA |
| `ls /etc/pve/nodes/*/qemu-server/` | only `101.conf` (pve3), so IDs 9000 and 902 are free |
| `ls -lh /mnt/pve/cephfs/template/iso/` | empty, so the Rocky 10 DVD ISO still needs uploading |
| `df -h /mnt/pve/cephfs` | 11T size, 2.1G used, 11T free (1%) |

Findings:
- VM 101 is managed by **HA**, which is the likely reason it moved from pve1 to pve3 today without a
  migration task in pve1's log (HA starts or recovers it on the node it picks). Because of HA, VM 101
  must be stopped and started with `ha-manager set vm:101 --state stopped|started`, not `qm stop`.
  Otherwise HA starts it again.
- CephFS is mounted through the **nic1** addresses, so the Ceph public network already runs on the
  nic1 network, not on the management network. The older docs need updating.

### Step 4.1: Rocky DVD ISO for the template. 21 to 22 Dec 2026. **Passed**

| Check (read-only) | Result |
|-------------------|--------|
| `cat /etc/rocky-release` in VM 101 | `Rocky Linux release 10.3 (Red Quartz)` |
| `ls -lh /mnt/pve/cephfs/template/iso/` on pve1 | empty (`total 0`) before the upload |

Needed: `Rocky-10.3-x86_64-dvd1.iso` (same minor version as VM 101, so the DVD packages match the
installed system), checked against Rocky's published SHA256, uploaded to `cephfs` → ISO Images.

The author downloaded the ISO on the laptop and copied it to `cephfs` with `scp`. Checks on 22 Dec:

| Check (read-only) | Result |
|-------------------|--------|
| Rocky's published `CHECKSUM` | `de2e4426cd5177ff9f4760bfa2b5b4dea44f771dfef5daeffde1680d6223e1d0`, 10823598080 bytes |
| `certutil -hashfile ... SHA256` on the laptop | same SHA256 |
| `ls -l` on pve1 | 10823598080 bytes |
| `sha256sum` on pve1 | same SHA256 |

### Step 4.2: Copy VM 101 to VM 9000. 22 Dec 2026. **Blocked: Ceph network runs at 100 Mbit/s**

Before the copy: the first scheduled 02:00 backup ran (new 2.1 GB archive of VM 101 on `cephfs`).

| Attempt | Result |
|---------|--------|
| 1, 11:06 | `can't lock file ... lock-101.conf`: VM 101 was still shutting down |
| 2, 11:11 | `rbd create 'vm-9000-disk-0' error: 'storage-vmpool'-locked command timed out` |

Neither attempt left anything behind (no VM 9000, only `vm-101-disk-0` in `vmpool`).
VM 101 did not shut down in time and HA force-killed it at 11:07:37. See the health check below.

| Check | Result |
|-------|--------|
| `ceph -s`, `ceph health detail` | `HEALTH_OK`, 3 OSDs up/in, 97 PGs active+clean |
| `rados bench -p vmpool 10 write -t 4` on pve3 | 6.6 MB/s, average latency 2.4 s, max 3.8 s; test objects removed |
| `network` lines in `ceph.conf` | public and cluster network are both on nic1 |
| `ethtool nic1` on pve1, pve3, pve4 | **100Mb/s** on all three, although each port supports and advertises 1000baseT |
| nic0 speed on pve3 | 1000 Mbit/s |
| nic1 counters on pve3 | 0 errors, 594 dropped of about 48.7 million sent |
| Node uptimes | pve1 about 23 h, pve3 about 4 days, pve4 about 5.9 days |

- The 100 Mbit/s links explain the slow writes: the primary OSD sends two replica copies over a link that
  carries at most about 12 MB/s. All three nodes being the same points to the switch (not confirmed).
  Whether this also caused the `rbd create` timeout is not proven.
- Kernel log for nic1 on all three nodes: every link came up at 100 Mbps, with no "Link Speed was
  downgraded" message, so the switch is more likely than the cables (still not confirmed).
- On 18 Dec, pve4's nic1 link was down from 11:34:58 to 11:42:47, and pve3's came up at 11:42:46. The same
  moment on two nodes suggests both use one switch that was off or disconnected for about 8 minutes.
- pve1's current boot started on 21 Dec at about 12:43.
- Open: the switch's make and model.

### Finding: why pve1 restarted on 21 Dec. 22 Dec 2026. **Explained**

- pve1's previous log ends at 12:45:00 with `Forward time jump detected!`, `pve-ha-crm: loop took too long
  (199 seconds)` and `watchdog expired`. The next boot is stamped about 12:43, earlier than that last line.
- The author confirmed setting pve1's clock by hand at that time (and changing pve1's root password).
- Most likely cause: the forward clock change made the HA watchdog treat pve1 as frozen and reset it. HA then
  recovered VM 101 on pve3, which explains the move that had no migration task.
- Rule from now on: never set a node's clock by hand while HA is active.

### VM 101 health check after the force-stop. 22 Dec 2026. **Passed**

| Check (in VM 101's console) | Result |
|-----------------------------|--------|
| Boot and root login | normal |
| `systemctl --failed` | 0 loaded units |
| Kernel log, XFS on `dm-0` and `sda2` | `Starting recovery`, then `Ending recovery`; no I/O or corruption errors |

### Incident: pve3 shut down. 22 Dec 2026. **Resolved: pve3 is back, Ceph HEALTH_OK**

- pve3 itself shut down (`System is going down` in its SSH window). Most likely cause: `poweroff` typed in
  pve3's window instead of VM 101's console. VM 101 was already stopped.
- Ceph has run without pve3 since about 12:21 (`2 up (since 17m)`, seen at about 12:38).

| Check (pve1, read-only) | Result | OK? |
|-------------------------|--------|-----|
| `pvecm status` | `Quorate: Yes`, 2 of 3 votes (quorum is 2); members pve1 and pve4 | Yes |
| `ceph -s` health | `HEALTH_WARN`: 1/3 mons down, quorum pve1, pve4 | Expected |
| Placement groups | 79 `active+undersized+degraded`, 18 `active+undersized`; none inactive | Expected |
| OSDs | 2 up, 2 in; pve3's OSD was marked out about 10 minutes after it went down | Expected |
| MGR / MDS | pve4 active, pve1 standby / 1 up, 1 standby | Yes |
| `ping` to pve3's management address | 100% loss, `Destination Host Unreachable` | Fits pve3 being off |

- Data is available on two copies, but there is no spare: nothing may be restarted on pve1 or pve4.
- Next: confirm which BMC belongs to pve3 before any power action.
- Rule from now on: shut VMs down with the web UI's Shutdown button, never by typing `poweroff`.

#### Finding pve3's BMC. 22 Dec 2026. **Identified by elimination; power state still to check**

`ipmitool lan print 1` (read-only) on the two running nodes:

| Node | Result |
|------|--------|
| pve1 | static address, one of the three planned BMC addresses. It first printed `Get Device ID command failed: 0x19` and `unexpected ID 0 vs. 1`, then the settings |
| pve4 | static address, a different one of the three |

- The remaining planned address should be pve3's BMC (mapping recorded outside this file).
- Before any power action: that BMC's web page must show its server as **off**.

#### pve3's BMC shows its server off. 22 Dec 2026. **Passed**

The BMC web page shows `Host Offline`. pve1 and pve4 are both running, so this server is pve3, which agrees
with the elimination result. No power action taken yet. The page's address wasn't visible in the screenshot,
so the author is to check it before powering on.

#### pve3 powered on and rejoined. 22 Dec 2026. **Passed**

Powered on by the author from pve3's BMC web page (`Host Online` afterwards). Checks on pve1, read-only:

| Check | Result | OK? |
|-------|--------|-----|
| `ping` to pve3 | 100% loss: run first, probably while pve3 was still booting. Not repeated yet | To repeat |
| `pvecm status` (12:45:23) | 3 of 3 votes, `Quorate: Yes`; pve3 listed at its management address | Yes |
| `ceph time-sync-status` | skew 0 and `HEALTH_OK` for all three monitors | Yes |
| `ceph -s` | `HEALTH_OK`; 3 monitors in quorum; 3 OSDs up and in; 97 PGs `active+clean`; MGR pve4 active; MDS 1 up, 2 standby | Yes |

Ceph ran on two copies from about 12:21 until pve3 rejoined at about 12:45. pve3's OSD rejoined by itself.

### Step 4.2, pre-checks before the third copy attempt. 22 Dec 2026. **Passed**

| Check (pve1, read-only) | Result |
|-------------------------|--------|
| `ping` to pve3 (repeated) | 0% loss |
| `ha-manager status` | quorum OK; master pve4; `service vm:101 (pve1, stopped)` |
| `ls /etc/pve/nodes/*/qemu-server/` | only `101.conf`, now under **pve1**; no `9000.conf` |
| `rbd ls vmpool` | only `vm-101-disk-0`; nothing left over from the failed attempts |

VM 101 was on pve3 before the shutdown. HA most likely moved it to pve1 when pve3 went down.
So the copy has to run on pve1.

### Step 4.2: Copy VM 101 to VM 9000 and move it to `labnet`. 22 Dec 2026. **Passed on the third attempt**

Commands (approved, pve1): `qm clone 101 9000 --name rocky10-lab --full`, then
`qm set 9000 --net0 virtio,bridge=labnet`

| Check | Result | OK? |
|-------|--------|-----|
| Task index, `qmclone:101` | `OK`; 12:47:49 to 12:57:24, 9 min 35 s | Yes |
| `qm config 9000` | `name: rocky10-lab`, `scsi0: vmpool:vm-9000-disk-0,...,size=32G`, no `lock:` line | Yes |
| `ceph -s` after the copy | `HEALTH_OK`, 97 PGs `active+clean` | Yes |
| `net0` after the change | `bridge=labnet`; no `vmbr0`, `firewall=1` or `link_down=1` | Yes |

- VM 9000 hasn't been started. It still holds VM 101's hand-set address, to be cleared inside the copy.
- The cause of the earlier `rbd create` timeout is still not known.
- `firewall=1` was dropped from the card: revisit when the Proxmox firewall is set up.

### Step 4.3a: Attach the Rocky DVD to VM 9000. 22 Dec 2026. **Passed**

Command (approved, pve1): `qm set 9000 --ide2 cephfs:iso/Rocky-10.3-x86_64-dvd1.iso,media=cdrom --boot order=scsi0`

| Check | Result |
|-------|--------|
| `pvesm list cephfs --content iso` | the DVD ISO, 10823598080 bytes |
| `qm config 9000` | `boot: order=scsi0`; `ide2` = the DVD; `net0` on `labnet`; `scsi0` = `vm-9000-disk-0` |

The copied boot order tried the CD drive first. It's now the disk only, so the DVD can't start the Rocky
installer by accident.

### Step 4.3b: Start VM 9000 and identify it. 22 Dec 2026. **Passed**

`qm start 9000` on pve1, then read-only commands in VM 9000's console:

| Check | Result |
|-------|--------|
| Boot and root login | normal; it booted from its disk, not the installer |
| `ip -br link` | the MAC of `ens18` matches VM 9000's `net0`, not VM 101's |
| `ip -br a` | `ens18` has the hand-set address copied from VM 101 (on `labnet` only) |
| `nmcli con show` | the connection is named `ens18` |
| `lsblk` | `sda` 32G (LVM root 26.8G, swap 3.2G); `sr0` 10.1G is the DVD |

The copy still calls itself `rocky-vm`, the same as VM 101. Next: clear the address and rename it.

### Step 4.3c: Rename VM 9000's system and clear the copied address. 22 Dec 2026. **Passed**

Commands (approved, VM 9000's console): `hostnamectl set-hostname rocky10-lab`;
`nmcli con mod ens18 ipv4.method auto ipv4.addresses "" ipv4.gateway "" ipv4.dns ""`; `nmcli con down ens18`

| Check | Result |
|-------|--------|
| `hostname` | `rocky10-lab` |
| `nmcli -f ipv4 con show ens18` | method `auto`; addresses, gateway and DNS all empty |
| `ip -br a` | no address on `ens18` |

VM 101 was not changed: its network card stays disconnected and it still holds the hand-set address.

### Step 4.3d: DVD as a package source in VM 9000, install preview. 22 Dec 2026. **Passed**

In VM 9000's console: DVD mounted read-only on `/mnt/dvd`; `/etc/yum.repos.d/dvd.repo` created with `dvdb` (BaseOS)
and `dvda` (AppStream), `gpgcheck=1`, `enabled=0`. Preview:
`dnf --repo=dvdb,dvda --assumeno install git gcc gcc-c++ make python3 nodejs qemu-guest-agent`

| Check | Result |
|-------|--------|
| Transaction summary | install 90 packages; no upgrades or removals; no missing packages |
| Size | 137 M of packages, 527 M installed |
| Node.js version offered | 22.23.4 |
| End of the run | `Operation aborted`, as expected with `--assumeno`; nothing was installed |

To undo before templating: unmount the DVD, delete `dvd.repo`, and detach the ISO.

### Step 4.3e: Install the packages in VM 9000. 22 Dec 2026. **Passed on the second attempt**

Command (approved, VM 9000's console):
`dnf --repo=dvdb,dvda install git gcc gcc-c++ make python3 nodejs qemu-guest-agent`

- First attempt: stopped before installing, `Couldn't open file .../RPM-GPG-KEY-ROCKY-10`. The key name in `dvd.repo`
  had been typed as `ROCKY`; the file is `Rocky`. Fix: `sed -i 's/ROCKY/Rocky/' /etc/yum.repos.d/dvd.repo`.
- Second attempt: `Complete!`

| Tool | Version | Checked with |
|------|---------|--------------|
| git | 2.52.0 | `rpm -q`, `git --version` |
| gcc, gcc-c++ | 14.4.1 | `rpm -q`, `gcc --version` |
| make | 4.4.1 | `rpm -q` |
| python3 | 3.12.16 | `rpm -q`, `python3 --version` |
| Node.js | 22.23.4 | `node --version` |
| qemu-guest-agent | 10.1.0 | `rpm -q`; not tested with Proxmox yet |

### Step 4.3f: Switch on the QEMU guest agent for VM 9000. 22 Dec 2026. **Passed on the second attempt**

Command (approved, pve1): `qm set 9000 --agent enabled=1`, then a full shutdown and start.

- First attempt: the option was set while VM 9000 was still running, so it stayed pending
  (`qm pending`: `new agent: enabled=1`) and the ping said `No QEMU guest agent configured`. No shutdown task had
  been recorded, and `qm start` said `already running`.
- Second attempt: `qm shutdown 9000 --timeout 180` on pve1 (the author's one-time exception to the web UI
  Shutdown button rule), then `qm start 9000`.

| Check | Result |
|-------|--------|
| `qm status 9000` after the shutdown | `stopped`: the copy shuts down cleanly |
| `qm pending 9000` after the start | `cur agent: enabled=1` |
| `qm agent 9000 ping` | `QEMU guest agent is not running` just after the start, then OK on the second try |

### Step 4.3g: Remove the author's personal account from VM 9000. 22 Dec 2026. **Passed**

The copy contained the author's own account from VM 101, with admin rights (`wheel`). Left in the template, the
account and its password hash would have been in every student VM.

Command (explicit approval, VM 9000's console): `userdel -r <account>`. Its home folder held only shell
settings and history.

| Check | Result |
|-------|--------|
| Users with ID 1000 or higher | only the system user `nobody` |
| `ls /home` | empty |

VM 101 still has the original account.
To do before templating: make sure no old password hash remains in `/etc/shadow` or its backup `/etc/shadow-`
(root's included), and clear the shell history and logs.

### Step 4.3h: Create the `student` user in VM 9000. 22 Dec 2026. **Passed**

Commands (VM 9000's console): `useradd -m -G wheel student`, `passwd student`, `chage -d 0 student`.
The author chose to give students admin rights (`sudo`) in their own VM, because root will be locked. Separation
between student VMs must therefore be enforced by Proxmox, not by settings inside the VMs.

| Check | Result |
|-------|--------|
| `id student` | uid 1000, groups `student` and `wheel` |
| `chage -l student` | `password must be changed` |

- The starting password was set by the author (not recorded here). `passwd` warned that it is weak.
- Login, the forced change and `sudo` are still to be tested, on a copy.

### Step 4.4a: Copy VM 9000 to VM 9001 for PVE Panel. 22 Dec 2026. **Passed**

Command (pve1): `qm clone 9000 9001 --name rocky10-ci --full`. The copy was made before VM 9000 is locked and loses the
DVD, because VM 9001 still needs root and the DVD to install `cloud-init`.

The command ran twice. The first run made the copy; the second was refused with
`unable to create VM 9001: config file already exists` and changed nothing.

| Check (pve1, read-only) | Result |
|-------------------------|--------|
| Task index, `qmclone:9000` | one task, `OK`; 14:39:20 to 14:49:52, 10 min 32 s |
| `qm config 9001` | `name: rocky10-ci`, `boot: order=scsi0`, `agent: enabled=1`, `net0` on `labnet`, no `lock:` line |
| `rbd ls vmpool` | `vm-101-disk-0`, `vm-9000-disk-0`, `vm-9001-disk-0` |

Confirmed: VM 9000's shutdown finished `OK` at 14:39:11, 9 seconds before the copy started, so the copy is clean.

### Step 4.3i: Remove the DVD from VM 9000. 22 Dec 2026. **Passed**

Commands (pve1): `qm set 9000 --ide2 none,media=cdrom`, `qm set 9000 --boot order=scsi0`, `qm start 9000`.
In VM 9000's console: deleted `/etc/yum.repos.d/dvd.repo` and `/mnt/dvd`, then ran `dnf clean all`.

| Check | Result |
|-------|--------|
| `qm config 9000` | `boot: order=scsi0`; `ide2: none,media=cdrom` |
| `ls /etc/yum.repos.d` | only Rocky's own files |
| `sudo -l -U student` | `(ALL) ALL` |

- Emptying the CD drive had put `ide2` back in the boot order, so it was set again. VM 9000 was already running at
  that point: check with `qm pending 9000` after its next shutdown that nothing is still waiting.
- VM 9000's clock shows US Eastern time (EST), copied from VM 101.

### Step 4.3j: SSH off, time zone set, leftovers listed in VM 9000. 22 Dec 2026. **Passed**

Commands (VM 9000's console): `systemctl disable --now sshd`, `timedatectl set-timezone Asia/Kolkata`

| Check | Result |
|-------|--------|
| `systemctl is-enabled sshd` / `is-active sshd` | `disabled` / `inactive` |
| `date` | correct time, now shown as IST (only the display changed, not the clock) |
| `ls -A /root` | includes `anaconda-ks.cfg`, which can hold installer password hashes, and shell history |
| `ls -A /root/.ssh` | empty, no SSH keys |
| `ls /var/log/anaconda` | installer logs are present |

Next: delete the leftovers, lock root, clear the unique IDs, and shut down.

### Step 4.3k: Final clean-up inside VM 9000. 22 Dec 2026. **Passed**

Done as root in VM 9000's console: deleted `anaconda-ks.cfg`, `/var/log/anaconda`, root's shell history, the
password-file backups, the SSH host keys and NetworkManager's `secret_key`; emptied the logs; locked root;
emptied `/etc/machine-id`.

| Check | Result |
|-------|--------|
| `passwd -S root` | `L` (locked) |
| `passwd -S -a`, accounts with a usable password | only `student` |
| `chage -l student` | `password must be changed` |
| `ls /root /etc/shadow-` | `/root` empty; no `shadow-` |
| `ls /etc/ssh` | no `ssh_host_*` files |
| `wc -c /etc/machine-id` | 0 |

- VM 9000 must not be booted again before it becomes a template, or it gets a new machine ID.
- VM 9001 was copied before this clean-up, so it still has root's password, the installer files, the logs and the
  same machine ID. It needs its own clean-up before it becomes a template.

### Step 4.3l: Turn VM 9000 into a template. 22 Dec 2026. **Passed; login test on a copy still to do**

Shut down first, then (pve1): `qm template 9000`

| Check | Result |
|-------|--------|
| `qm status 9000` before converting | `stopped` |
| `qm pending 9000`, lines starting `new` or `del` | none; the waiting boot-order change was applied |
| `qm config 9000` | `template: 1`, `boot: order=scsi0`, `agent: enabled=1`, `net0` on `labnet`, `scsi0: vmpool:base-9000-disk-0` |
| `rbd ls vmpool` | `base-9000-disk-0`, `vm-101-disk-0`, `vm-9001-disk-0` |

Next: make test copy 902, then check `student`'s login, the forced password change, `sudo` and the new machine ID.

### Step 4.3m: Test template 9000 with a copy, VM 902. 22 Dec 2026. **Passed, with one known issue**

Commands (pve1): `qm clone 9000 902 --name student-test` (a linked copy), `qm start 902`. Then a login as `student` in
VM 902's console.

| Check | Result | OK? |
|-------|--------|-----|
| First login as `student` | a new password was required; a too-simple one was refused, a stronger one accepted | Yes |
| `sudo whoami` | `root` | Yes |
| `/etc/machine-id` | filled in on first boot | Yes |
| `systemctl is-enabled sshd` | `disabled` | Yes |
| `qm agent 902 ping` | OK | Yes |
| `systemctl --failed` | `NetworkManager-wait-online.service` failed | **Known issue** |

**Known issue:** the service waited 1 minute at boot and gave up; `ens18` was `disconnected`, with no address. This fits
`labnet` having no service that hands out addresses (DHCP). The effect seen is a slower boot.

- **Open, needed before the pilot:** how student VMs on `labnet` get their addresses. The fix for the slow boot
  depends on that. It doesn't block testing PVMSS's create, start, stop and console functions.
- For the student instructions: Rocky refuses short or simple passwords at the first login.

#### Test copy VM 902 deleted. 22 Dec 2026. **Passed**

`qm destroy 902 --purge` on pve1, after VM 902 was shut down.
Left on the cluster: VMs 101, 9000 (template) and 9001; disks `base-9000-disk-0`, `vm-101-disk-0`, `vm-9001-disk-0`.

**Shared base step 4 (template 9000 for PVMSS): done.** VM 9001 for PVE Panel still needs `cloud-init` and its own clean-up.

## Track A: PVMSS

### Step A.1: PVMSS demo running on the laptop. 23 Dec 2026. **Passed**

- Docker Desktop for Windows on ARM (Early Access) installed on the author's laptop. Client version 29.10.2.
- Version: the author chose PVMSS **1.1.0** (released 21 Dec 2026) instead of the planned 1.0.0. The image supports ARM.
- Started with `PVMSS_CLUSTER_SOURCE=fake` (built-in demo data, no link to the cluster), reachable only from the laptop.
  The session key was generated on the laptop and is not recorded.

| Check | Result |
|-------|--------|
| `docker ps` | `pvmss-demo` is `Up`, port 50000 on the laptop only |
| `docker logs pvmss-demo` | `version=1.1.0`, `clusterSource=fake`, `server ready` |
| One `ERROR` in the log | `cluster unreachable` for `offline-demo`, one of three demo clusters; by its name, meant to be offline |

Findings from the README and docs, to settle before connecting PVMSS to the real cluster:
- Its service account gets rights on the whole cluster (`/`), including `Permissions.Modify`. A stolen token could
  probably be used to gain full control.
- It doesn't support VMs managed by HA, so it can't manage VM 101. Template 9000 is not under HA.

### Step A.2: PVMSS demo used as administrator and as a student. 23 Dec 2026. **Passed**

All on the laptop, with demo data only.

| Check | Result |
|-------|--------|
| Log in as the demo administrator | Passed |
| Approve one bridge | `vmbr0` enabled, `vmbr1` and `vmbr2` disabled (on the real cluster: `labnet` only, never `vmbr0`) |
| Create a demo student and log in | Passed; only My machines, Activity and Help are shown |
| Student creates `web1` | Passed; it is on `vmbr0`, the approved bridge |
| Open the console page | Opens; the demo has no operating system behind it, so a real login is still to be tested |
| Student opens `/admin/policy` | Passed: sent back to the dashboard |
| Student login asks for the admin list of bridges | Passed: `Action forbidden` |
| Student asks for 4 cores (limit 2) | Passed: refused, `CPU cores (4) exceeds the configured maximum (2)` |
| Student asks for 8 GB memory (limit 4) | Passed: refused |
| Student asks for a 100 GB disk (limit 40) | Passed: refused |
| Student asks for a second disk (limit 1) | Passed: refused |
| Third VM (limit 2) | Passed: `You've reached your machine allowance` |
| Raise an existing VM to 4 cores | Passed: the form refuses it (`Enter a value between 1 and 2`); the server check was read in the code, not tested |
| Student deletes their own VM | Works, and frees a place in the 2-VM limit |

Part of the PVMSS 1.1.0 source code was also read. This doesn't replace the A and B tests on the real cluster:
- The administrator's machine list shows every pool's VMs that carry the `pvmss` tag. A student's list shows only their own pool.
- Opening the console checks that the VM belongs to the student's pool. A console ticket works once, for 30 seconds,
  and only for the user and VM it was issued for.
- The VM quota counts creations still in progress, so simultaneous requests should not get past it.
- Gap: a refused attempt to open someone else's console is not written to the audit log by that check.
- An open console can stay connected for up to about 30 seconds after a login is revoked. The plan says "at once".

For the real cluster: students are offered every VM size, even one over the limits, so offer only sizes that fit.

### Step A.3: Can PVMSS use `labnet`? 23 Dec 2026. **Stopped before creating any account**

From the code only; the two read-only checks on pve1 have not been run yet.

- PVMSS 1.1.0 lists only networks of type `bridge` (`cluster/proxmox_catalog.go:74`). `labnet` is an SDN VNet, so it
  should not appear, and it could not be approved. That would leave `vmbr0`, which the plan forbids.
- No service account, role or token for PVMSS was created on the cluster.

## Track B: PVE Panel

### Step B.0: PVE Panel's code read for SDN support. 23 Dec 2026. **SDN supported, with conditions**

Version read: 1.17.0. Code and README only; nothing was run or installed.

| Question | Finding |
|----------|---------|
| Works with SDN? | Yes. It creates its own zone (type `simple`) and one VNet per user (`cu0001`, `cu0002`, ...), with DHCP |
| Uses `labnet`? | Not in that mode. With `CUSTOMER_NETWORKS=false`, a VM keeps its template's network, without the panel's isolation or DHCP |
| Several nodes? | New VMs go on the node that holds the template. A `simple` zone is local to each node, so one user's VMs on different nodes can't reach each other |
| Limits | Totals per user (VMs, cores, memory, disk), with one creation at a time per user |
| Access to another user's VM or console | Refused with "not found"; every VM and console request checked looks up the owner first |
| Rights | On the pools `customers` and `templates`, the disk storage and `/sdn`. No `Permissions.Modify` or `User.Modify` |

Conditions and open points:
- The isolation works only with the Proxmox datacenter firewall on. Until then, users' VMs are not separated.
- `SDN.Allocate` on `/sdn` also covers `labnet`. Applying its network changes applies every pending SDN change too.
- It gives VMs a route out through the node (NAT). Ask the admin whether that is allowed.
- The default address range (`10.100.x.x`) may clash with IIT's `10.x` ranges; choose a private range outside them.
- It needs a cloud-init template (9001), and `dnsmasq` on the nodes.
- It has no demo mode. Its own tests use a simulated Proxmox, which could serve for a laptop trial.
- The README says most of the code was written with AI help and asks users to test the isolation themselves.

### Step B.1: PVE Panel 1.17.0 tried against its simulated Proxmox. 23 Dec 2026. **Passed in Claude's cloud container; laptop trial next**

No real server was involved. Limits for users A and B: 2 VMs, 4 cores, 8 GB memory, 80 GB disk each.

| Check | Result |
|-------|--------|
| The project's own unit and API tests | 112 of 112 passed |
| 5 cores, 16 GB memory, 100 GB disk | each refused, with the right limit named |
| 3 creations sent at the same moment | 1 accepted, 2 refused |
| Third VM | refused: `servers (2 allowed)` |
| A opens B's VM, its console, or deletes it | refused: `Server not found` |
| A's login used on the administrator page's API | refused |
| Networks | A on `cu0001`, B on `cu0002`, both with `firewall=1` |

- The simulation doesn't carry network traffic, so whether VMs can reach each other is **not** tested.
- No "disable account" setting was found, only deleting a user. The plan's test for disabled accounts needs a decision.
- The published image could not be downloaded in the cloud container; the same code was run directly instead.

### Step B.2: PVE Panel 1.17.0 trial on the laptop. 23 Dec 2026. **Passed**

The published ARM image ran against PVE Panel's simulated Proxmox; no real server was involved.
Students A and B each had limits of 2 servers, 4 cores, 8 GB memory and 80 GB disk.

| Check | Result |
|-------|--------|
| Administrator login, one template offered, two students created | Passed |
| A and B each create a server | Passed |
| A's list | only A's own server |
| A opens B's server data by changing the address | `Server not found` |
| A opens B's console by changing the address | `Server not found`, no connection |
| A asks for 4 cores with 2 left | the form refuses it (`must be less than or equal to 2`) |
| A creates a second server | allowed |
| A creates a third server | refused: `you already have 2 of 2 servers` |

Still to test on the real cluster: real consoles, traffic between students' VMs, access to the nodes, port 8006 and the BMCs,
and losing access when an account is removed.

### Step 4.4b: Checks before finishing VM 9001. 23 Dec 2026, 12:12. **Passed**

Read-only checks on pve1.

| Check | Result |
|-------|--------|
| `ceph -s` | `HEALTH_OK`, 3 of 3 OSDs up, 97 PGs `active+clean` |
| `pvecm status` | quorate, 3 of 3 votes |
| `pvesm list cephfs --content backup` | the 02:00 job on 23 Dec saved VMs 101, 9000 and 9001 (about 2.2 GB each) |
| `qm status 9001` | `stopped` |
| `qm config 9001` | `net0` on `labnet`, DVD on `ide2`, `boot: order=scsi0`, no `lock:` line |

The 9001 backup is the way back if the cloud-init work goes wrong. This closes the open item about the 23 Dec backup;
its contents were not test-restored.

### Step 4.4d: Install cloud-init in VM 9001. 23 Dec 2026. **Passed**

VM 9001 started from pve1; its network card's address was checked in the console before any change.
Command (VM 9001's console, after a preview): `dnf --repo=dvdb,dvda install cloud-init cloud-utils-growpart`

| Check | Result |
|-------|--------|
| Packages | 20 installed from the DVD (25 MB); none removed or replaced |
| `cloud-init --version` | 24.4-7.el10_2.1.rocky.0.1 |
| `cloud-init-local`, `cloud-init`, `cloud-config`, `cloud-final` | all `enabled` |

VM 9001 must not be restarted before its clean-up and its cloud-init drive are ready.

### Step 4.4e and 4.4f: First part of VM 9001's clean-up. 23 Dec 2026. **Passed**

In VM 9001's console: unmounted the DVD; `systemctl disable --now sshd`; `timedatectl set-timezone Asia/Kolkata`.
Then, with explicit approval: `userdel -r student` and `rm /etc/yum.repos.d/dvd.repo`. PVE Panel gives each VM its
own user, so a shared `student` account with a weak starting password is not wanted here. Template 9000 keeps its own.

| Check | Result |
|-------|--------|
| `date` | correct, shown as IST |
| `systemctl is-enabled sshd` | `disabled` |
| `/etc/cloud/cloud.cfg` | `disable_root: true`, `ssh_pwauth: false`, `preserve_hostname: false`, default user `cloud-user` |
| `id student`, `ls /home` | no such user; empty |
| `ls /etc/yum.repos.d` | only Rocky's own files |
| Accounts with a usable password | only `root` |

Left for the final clean-up: `anaconda-ks.cfg`, installer logs, shell history, SSH host keys, machine ID, root's password.

### Step 4.4g: Final clean-up of VM 9001. 23 Dec 2026. **Check failed: `/etc/group` deleted by mistake; repair pending**

Done with explicit approval in VM 9001's console: installer files, history and logs removed, root locked, SSH host keys
deleted, machine ID emptied. VM 9001 was then shut down.

- **Mistake:** the command to delete the old password-file backups was typed with `/etc/group` instead of `/etc/group-`,
  so the real group file was deleted. The name after it (`gshadow` or `gshadow-`) is cut off in the screenshot.
- The planned checks did not cover `/etc/group`, so they passed. It was noticed from the screenshot, after the shutdown.
- Only VM 9001 is affected. The nodes, template 9000 and VM 101 are not.
- **Do not start VM 9001 from its own disk** until `/etc/group` is back.

| Check | Result |
|-------|--------|
| `passwd -S root` | `L` (locked) |
| Accounts with a password in `/etc/shadow` | none |
| `ls /etc/ssh` | no `ssh_host_*` files |
| `wc -c /etc/machine-id` | number cut off in the screenshot; check again |

Ways back: repair the disk from the Rocky DVD's rescue mode, using the backup file `/etc/group-` if it is still there; or
restore the backup of 23 Dec 02:16 and repeat steps 4.4c to 4.4g.

### Step 4.4h: Repair of VM 9001 from the DVD. 23 Dec 2026. **Failed: the installer overwrote VM 9001's disk**

Approved plan: start VM 9001 from the Rocky DVD, open its disk read-only in rescue mode and put `/etc/group` back.
The graphical installer ran instead of rescue mode, and its installation started (`Creating lvmpv on /dev/sda3`).

- `/dev/sda` there is VM 9001's own virtual disk, not the nodes' boot disk. The nodes, template 9000 and VM 101 are not
  affected.
- VM 9001's earlier contents, including today's cloud-init work, are lost.
- Way back: the backup of VM 9001 from 23 Dec 02:16, then steps 4.4c to 4.4g again.
- Lesson: take a snapshot before each risky step, so that a mistake can be undone in seconds.

### Step 4.4i: Restore VM 9001 from its backup. 23 Dec 2026. **Passed**

With explicit approval: VM 9001 stopped in the web UI, then the 23 Dec 02:16 backup restored over it (web UI, `cephfs`).

| Check | Result |
|-------|--------|
| Backup log | `Finished Backup of VM 9001`, no errors |
| `zstd -t` on the backup file | whole file read without damage, before anything was overwritten |
| Restore task | `TASK OK`; 32 GiB in 601 s |
| `qm status 9001` | `stopped` |
| `qm config 9001` | `boot: order=scsi0`, same network card address as before, `net0` on `labnet`, 32G disk on `vmpool`, no `lock:` line |

VM 9001 is back to its state before steps 4.4c to 4.4h. It has not been started yet, so its files are still to be checked.
The restore ran from the web UI because it continues on the server if the laptop's SSH connection drops.
Next: snapshot `before-cloudinit`, then repeat the cloud-init install and the clean-up. Delete the snapshot before templating.

### Steps 4.4j and 4.4k: Snapshot, then cloud-init installed again in VM 9001. 23 Dec 2026. **Passed**

Commands: `qm snapshot 9001 before-cloudinit` (pve1, VM stopped), `qm start 9001`, then in VM 9001's console the same
install as step 4.4d.

| Check | Result |
|-------|--------|
| `qm listsnapshot 9001` | `before-cloudinit`, 15:15 |
| Restored VM starts, root can log in | Yes |
| `/etc/group`, `/etc/gshadow`, `/etc/passwd`, `/etc/shadow` | all four present |
| `id student` | present, in `wheel` (to be deleted again) |
| `cloud-init --version` | 24.4-7.el10_2.1.rocky.0.1 |
| `cloud-init-local`, `cloud-init`, `cloud-config`, `cloud-final` | all `enabled` |

### Step 4.4l: First part of VM 9001's clean-up, repeated. 23 Dec 2026. **Passed; second snapshot still to confirm**

Same commands as steps 4.4e and 4.4f, with explicit approval for deleting `student` and `dvd.repo`.

| Check | Result |
|-------|--------|
| `id student`, `ls /home` | no such user; empty |
| `ls /etc/yum.repos.d` | only Rocky's own files |
| `systemctl is-enabled sshd` | `disabled` |
| `date` | correct, shown as IST |
| `/etc/group`, `/etc/gshadow`, `/etc/passwd`, `/etc/shadow` | all four present |

Decision: no shared admin account inside student VMs. Each user has `sudo` in their own VM, so they could read a shared
account's password hash or remove the account. VMs are managed from Proxmox and PVE Panel's admin page instead.

### Step 4.4m: Final clean-up of VM 9001, repeated. 23 Dec 2026. **Passed; shutdown still to do**

Snapshot `before-final-clean` taken first (15:28, VM running, file systems frozen by the guest agent). Then, in VM 9001's
console: installer files, history, package cache and logs cleared; root locked; old account-file backups deleted one at a
time; SSH host keys and NetworkManager's `secret_key` deleted; machine ID emptied.

| Check | Result |
|-------|--------|
| `/etc/group`, `/etc/gshadow`, `/etc/passwd`, `/etc/shadow` | all four present; no backups ending in `-` |
| `passwd -S root` | `L` (locked) |
| Accounts with a password | none |
| `ls /etc/ssh` | no `ssh_host_*` files |
| `wc -c /etc/machine-id` | 0 |
| `ls /var/log` | no files ending in `-20261220` |

- `/var/log/secure` was deleted instead of an empty misspelled file. It was already empty; check on the test copy that
  Rocky creates it again.
- The clean-up list used on VM 9000 missed the rotated logs (`/var/log/*-20261220`), which hold old logins. Here they were
  deleted. **Template 9000 probably still contains them: fix before any student uses it.**

### Step 4.4n: VM 9001 shut down, cloud-init drive added. 23 Dec 2026. **Passed**

Shut down with the web UI, then (pve1): `qm set 9001 --ide2 vmpool:cloudinit`, `qm set 9001 --ciupgrade 0`

| Check | Result |
|-------|--------|
| `qm status 9001` before the change | `stopped` |
| `ide2` | `vmpool:vm-9001-cloudinit,media=cdrom`; the Rocky DVD is no longer attached |
| `ciupgrade` | 0, so new VMs do not look for updates at first start (they have no internet) |
| `boot`, `agent`, `net0`, `scsi0` | unchanged |

Next: test cloud-init on a full copy (VM 903) **before** deleting the two snapshots and converting 9001 to a template,
so that a problem can still be fixed by going back to a snapshot.

### Steps 4.4o and 4.4p: cloud-init tested on a copy, VM 903. 23 Dec 2026. **Passed**

VM 903 (`ci-test`) is a full copy of 9001's current state, made in the web UI. First start: no username or address had
been saved, so the test user did not exist. After a shutdown, `ciuser`, a password (entered by the author) and a private
test address on `labnet` were set, and VM 903 was started again.

| Check in VM 903 | Result |
|-----------------|--------|
| Name | `ci-test`, set by cloud-init |
| Login as the cloud-init user | works, with the password set in Proxmox |
| `cloud-init status --wait` | `done` |
| Network | the test address is set; cloud-init names the card `eth0` instead of `ens18` |
| `sudo` | works |
| `wc -c /etc/machine-id` | 33: the copy made its own ID |
| `passwd -S root` | `L` (locked) |
| `/var/log/secure` | created again by Rocky |
| `systemctl is-enabled sshd` | `disabled` |
| `systemctl --failed` | 0 units |

- `qm guest passwd` reached VM 903 and failed only because the user did not exist, so password resets from Proxmox are
  not blocked. A successful reset is still to be tested.
- Not tested: getting an address by DHCP (`labnet` has no DHCP). Test it on PVE Panel's own network.
- `ciuser`, `cipassword` and `ipconfig0` are not set on 9001.

### Step 4.4q: Turn VM 9001 into a template. 23 Dec 2026. **Passed**

With explicit approval (pve1): both snapshots deleted with `qm delsnapshot`, then `qm template 9001`.

| Check | Result |
|-------|--------|
| `qm status 9001` before converting | `stopped`; not started since its clean-up |
| `qm listsnapshot 9001`, `qm pending 9001` | only `current`; nothing waiting |
| `qm config 9001` | `template: 1`, `scsi0: vmpool:base-9001-disk-0` (32G), cloud-init drive on `ide2`, `ciupgrade: 0`, no user or password set |
| `rbd ls vmpool` | `base-9000-disk-0`, `base-9001-disk-0`, `vm-101-disk-0`, `vm-9001-cloudinit`, `vm-903-cloudinit`, `vm-903-disk-0` |

**Shared base step 4 (template 9001 for PVE Panel): done.** Test VM 903 is still running; delete it after the password-reset test.

### Step 4.4r: Password reset tested on VM 903; server hardware noted. 23 Dec 2026. **Passed**

- `qm guest passwd 903 tester` (pve1) set a new password through the guest agent, and the login with it worked. A user's
  forgotten password can therefore be reset from Proxmox, without a shared admin account in the VMs.
- The author approved deleting VM 903; the deletion is still to be done and checked.

Hardware, read on pve1. The author reports that pve3 and pve4 are the same (not read there).

| Part | Per server |
|------|------------|
| Model | Tyrone Systems DIT400TR-28RL |
| Processor | 2 x Intel Xeon Silver 4214R, 24 cores, 48 threads |
| Memory | 503 GiB |
| Disks | 2 x 10.9 TiB Toshiba hard disks (no SSD): one for Proxmox, one for Ceph |

- Likely bottlenecks for students: one hard disk per server for Ceph, and `nic1` last seen at 100 Mbit/s. Not memory or CPU.
- Student networks: the 172.16 private range is planned, because IIT uses 10.x and pve1 has no route for 172.16.
  Still to be confirmed by the admin, together with NAT, a campus-reachable address for the portal, and the pilot.

### Step 4.4s: Delete test VM 903. 23 Dec 2026. **Passed**

With explicit approval (pve1): `qm destroy 903`, after a shutdown.

| Check | Result |
|-------|--------|
| `qm list` | 101, 9000 and 9001, all stopped; no 903 |
| `rbd ls vmpool` | `base-9000-disk-0`, `base-9001-disk-0`, `vm-101-disk-0`, `vm-9001-cloudinit` |
| `ethtool nic1` | **100 Mb/s**: the Ceph link is still slow (open item) |

Next: PVE Panel's limited Proxmox account.

### Step B.3: PVE Panel's limited Proxmox account. 23 Dec 2026. **Passed**

On pve1: user `panel@pve` (no password, no token yet), pools `customers` and `templates` (VM 9001), and three roles.

| Role | Where | Rights |
|------|-------|--------|
| `PanelCustomer` | `/pool/customers` | create, run, change, snapshot and delete student VMs |
| `PanelTemplate` | `/pool/templates` | only `VM.Audit` and `VM.Clone` |
| `PanelStorage` | `/storage/vmpool` | `Datastore.AllocateSpace`, `Datastore.Audit` |

| Check | Result |
|-------|--------|
| `pveum acl list` | three entries for `panel@pve`, as above |
| `pveum user permissions panel@pve` | rights only on the two pools, `/storage/vmpool` and `/vms/9001`; none on `/` or VM 101 |

- Stricter than the README, which gives the panel `PanelCustomer` on the template too, so it could change or delete it.
- Not needed for Linux VMs and not given: `VM.GuestAgent.Unrestricted`.
- Rights to create student networks wait for the admin's answer about NAT.

### Step B.4: PVE Panel's account may use `labnet`. 23 Dec 2026. **Passed**

On pve1: role `PanelLabnet` (`SDN.Use`) for `panel@pve`, only on `/sdn/zones/pilot/labnet`. Copying template 9001 needs it.

| Check | Result |
|-------|--------|
| `pveum user permissions panel@pve` | `SDN.Use` on `labnet` and no other SDN right |
| pve1's web certificate against `pve-root-ca.pem` | verified, so the panel can keep certificate checking on |

Next: run the panel on the laptop against the real cluster, with test accounts only and without student networks.

### Step B.5: PVE Panel's token and private settings file. 23 Dec 2026. **Passed**

- Token `panel@pve!panel` created on pve1. The author saved it in a settings file on the laptop, outside this repository.
  The token, the panel's admin password and the session key are not recorded here.
- pve1's public certificate copied to the laptop, so certificate checking stays on.

| Check (nothing secret shown) | Result |
|------------------------------|--------|
| Settings in the file | 12 |
| Token has the right shape (36 characters) | Yes, on the third try; the first copies missed one character |
| Admin password has at least 12 characters | Yes |

The simulated trial (`panel-demo`) was stopped. Next: start the panel against the real cluster, reachable only from the laptop.

### Step B.6: PVE Panel 1.17.0 connected to the real cluster. 23 Dec 2026, 16:55. **Passed**

Container `pve-panel` on the author's laptop; ports 3000 and 3001 only on the laptop itself; data in the volume `panel_data`.

| Check | Result |
|-------|--------|
| Container | `Up`, healthy |
| Setup check | 6 OK, 3 warnings, no errors |
| Proxmox 9.3.1 reached, certificate verified, clocks agree | OK |
| Rights on the pool `customers` | OK |
| Servers list | 0 servers: the panel cannot see VM 101 |

The 3 warnings are accepted for this trial only, and must be fixed before the pilot: cookies are also sent over plain http
(`COOKIE_SECURE=false`), the administrator signs in with a password alone, and `INITIAL_ADMIN_PASSWORD` is still set.

### Steps B.7 and B.8: First real VM created by a student account. 23 Dec 2026. **Passed; two points to check**

- Template 9001 offered as `Rocky Linux 10`. The panel lists only 9001, not template 9000 or VM 101. Setup check: 9 OK, no errors.
- Accounts A and B: 2 servers, 4 cores, 8 GB memory and 80 GB disk each. New accounts cannot create servers until the
  administrator ticks `Can create servers` under Limits.
- Students log in on port 3000. The administrator page (3001) refuses them with the same message as a wrong password.

| Check | Result |
|-------|--------|
| A creates `a1` with the panel's limited account | works; VM 100, running |
| Size | 4 cores, 8 GB, 80 GB: A's whole allowance in one VM |
| Console through the panel | opens; login as the user chosen in the panel works |

To check: whether the VM's file system grew to 80 GB (the template uses LVM), and why the panel shows
`Install the QEMU guest agent to show addresses` although the agent is installed.

### Step B.9: Disk size check in the first student VM. 23 Dec 2026. **Check failed: extra disk space is not usable**

| Check in `a1` (VM 100) | Result |
|------------------------|--------|
| `lsblk` | disk `sda` 80G, but partition `sda3` still 30G and the LVM root volume 26.8G |
| `df -h /` | 27G usable, 25G free |

- Cause: the template's root file system is on LVM, and cloud-init did not enlarge the partition or the LVM volume.
- Effect: a student is charged for 80 GB in the limits but can use only 27 GB.
- Plan: test the three grow commands by hand in `a1`, then build them into a corrected template so it happens at start.
- The `Install the QEMU guest agent` message only means that the VM has no IP address (`labnet` has no DHCP).

### Step B.10: Disk grown by hand in `a1`. 23 Dec 2026. **Passed**

In `a1`'s console: `growpart /dev/sda 3`, `pvresize /dev/sda3`, `lvextend -r -l +100%FREE /dev/rlm/root`, after a dry run.

| Check | Before | After |
|-------|--------|-------|
| `sda3` | 30G | 78G |
| LVM root volume | 26.8G | 74.8G |
| `df -h /` | 27G | 75G, 72G free |

It worked while the VM was running, without a restart. Planned permanent fix: give template 9001 a small cloud-init
snippet (`cicustom`, vendor data) that runs these commands at every start, so the template's disk need not be opened again.
Still to be tested on a new VM.

### Step B.11: Limits test with A's allowance used up. 23 Dec 2026. **Passed**

| Check | Result |
|-------|--------|
| A's plan after `a1` | 1 of 2 servers, 0 cores, 0 GB memory and 0 GB disk left |
| A opens `New server` | refused: no cores, memory or disk space left |
| `cephfs` content types | already includes `snippets`, so the disk-grow snippet needs no storage change |

This was the page's own check. The server's check of a request sent directly was tested only in the simulated run (step B.1).

### Step B.12: Disk-grow snippet linked to template 9001. 23 Dec 2026. **Passed; test on a new VM still to do**

File `grow-disk.yaml` in the snippets folder of `cephfs` (cloud-init `bootcmd`: `growpart`, `pvresize`, `lvextend -r`; runs
inside each VM at every start). Then (pve1): `qm set 9001 --cicustom "vendor=cephfs:snippets/grow-disk.yaml"`

| Check | Result |
|-------|--------|
| `md5sum` of the file | matches the checked copy |
| `qm config 9001` | `cicustom` set, still `template: 1`, disk unchanged |

- Every VM made from 9001 now needs this file at start: do not rename or delete it.
- It assumes the disk layout of template 9001 (`sda3`, volume group `rlm`). A template with another layout needs its own file.

### Paused, 23 Dec 2026. Where to continue

1. On the laptop: open Docker Desktop, then `docker start pve-panel` (not `docker run`).
2. On pve1: `ceph -s`, `pvecm status`, and check that the 02:00 backup ran.
3. Step B.13: student B creates `b1` (1 core, 2 GB, 40 GB). Expect about 35G in `df -h /` without any manual command.
4. Then: A must not be able to open `b1` or its console; a deleted account must lose access at once.

Waiting for the admin: is the 172.16 private range free, may student VMs use NAT through the nodes, one campus-reachable
address for the portal (HTTPS), and approval for a pilot with 2-3 students.
Also open: old logs in template 9000, the 100 Mb/s Ceph link, and the three setup-check warnings before the pilot.

### Checks at the start of the day. 24 Dec 2026. **Passed**

| Check (pve1, read-only) | Result |
|-------------------------|--------|
| `ceph -s` | `HEALTH_OK`, 3 of 3 OSDs up, 97 PGs `active+clean` |
| `pvecm status` | quorate, 3 of 3 votes |
| Backups from 24 Dec 02:00 | VMs 100 (`a1`), 101, 9000 and 9001, about 2.2 GB each |

New student VMs are included in the nightly backup automatically. The four backups took over 25 minutes in all, so the
night's work grows with every student VM (open item with the slow Ceph link).

### Step B.13: Student B creates `b1`; automatic disk growth tested. 24 Dec 2026. **Passed**

| Check | Result |
|-------|--------|
| B creates `b1` (40 GB disk) through the panel | works, running |
| Login as the user chosen in the panel | works |
| `cloud-init status` | `done` |
| `df -h /` with no manual command | 35G: the snippet from step B.12 grew the disk by itself |

The extra disk space problem from step B.9 is fixed for new VMs made from template 9001.

### Step B.14: Student A tries to reach student B's VM through the portal. 24 Dec 2026. **Passed**

Logged in as A, with B's VM `b1` (ID 102) running on the real cluster:

| A's attempt | Result |
|-------------|--------|
| Look at the server list | only `a1` |
| Open `a1`'s own data (control test) | works |
| Open `b1`'s data by its ID | `Server not found` |
| Open `b1`'s console page by its ID | `Server not found`, no screen |
| Send a shutdown command for `b1` directly | 404 `Server not found`; `b1` stayed `running` |

A first round with the placeholder text instead of the number did not count and was repeated.
This tests the portal only. Network traffic between student VMs is a separate test.

### Note: ending a student's access in PVE Panel 1.17.0 (from its code). 24 Dec 2026

- There is no "disable" button. **Deleting a customer also deletes every VM they created.**
- After a deletion, the next request with an old login is refused, because the account is checked on every request.
- Resetting a password does **not** end a login that is already open; it lasts until it expires.
- To lock someone out and keep their VMs: reset the password, then restart the panel with a new `JWT_SECRET`. That logs
  everyone out and closes open consoles. To be tested before the pilot.

### Step B.15: Delete student B while B is logged in. 24 Dec 2026. **Passed; open console not reported**

With explicit approval: account B and its VM `b1` (102) deleted from the panel's administrator page.

| Check | Result |
|-------|--------|
| B presses F5 | back at the login page: access lost at once |
| B logs in again | refused, `Email or password is incorrect` |
| `qm list` | 100 (`a1`), 101, 9000 and 9001 remain; 102 is gone |
| `rbd ls vmpool` | no disk of 102 left; the other VMs' disks are all there |
| Panel's rights on VMs | only 100 and 9001; nothing on 101 or 9000 |

Not reported by the author: how quickly `b1`'s open console closed. Check it again in the next test with an open console.

### Step C.1: Are the two new management addresses in use? 24 Dec 2026. **No answer from either; assignment still to be confirmed**

The author has one address for the portal's web page (port 443) and one marked "cluster" (purpose not clear yet).
The addresses themselves are not written here.

| Check (pve1) | Result |
|--------------|--------|
| `ping -c 3` to each | `Destination Host Unreachable` reported by pve1 itself, 100% loss: no machine answered on the local network |

A machine that is switched off would look the same, so the admin's confirmation is needed before either address is used.

The author reports that the admin confirmed the portal's address (24 Dec). The other address, meant for student internet
access, stays unused until the admin has answered the NAT question.

## Track C: The portal on its own VM

Approved plan, 24 Dec 2026: C.2 create VM 110 `portal`; C.3 first start and SSH; C.4 Docker; C.5 panel image 1.17.0 (amd64);
C.6 move the data and settings; C.7 HTTPS; C.8 clear the setup check's warnings; C.9 final test without laptop or internet.
Closed to real students until the firewall and safety tests have passed.

### Step C.2: Create VM 110 from template 9001. 24 Dec 2026. **Stopped: Ceph does not answer in time**

| Check (pve1) | Result |
|--------------|--------|
| `pvesh get /cluster/nextid --vmid 110` | 110 is free |
| `qm clone 9001 110 ...` | failed on the small cloud-init drive: `'storage-vmpool'-locked command timed out` |
| `qm list` | no VM 110 |
| `rbd ls vmpool` | **no answer; stopped with Ctrl+C.** The same command worked earlier today |
| `ethtool nic1` | 100 Mb/s, link detected |

Not yet known: Ceph's own state, and whether the failed copy left `vm-110-cloudinit` behind. No retry until this is clear.

### Step C.2a: Why Ceph does not answer. 24 Dec 2026. **Finding: two of three OSDs are down; cause still open**

| Check (pve1, read-only) | Result |
|-------------------------|--------|
| `ceph -s` | `HEALTH_WARN`, 1 of 3 OSDs up, all 97 PGs inactive, 3 of 3 monitors in quorum |
| `ceph osd tree` | `osd.0` (pve1) and `osd.1` (pve3) down; `osd.2` (pve4) up |
| Manager and MDS | only pve4's manager is listed (up 2 days), no standbys; pve1's and pve3's are missing |
| pve1's kernel log | disk detection at 16:11:32, network links up at 16:34:55: **pve1 was restarted today**, and the 23-minute gap points to a clock jump or a long wait |

- `vmpool` needs 2 copies (`min_size` 2) before it reads or writes, so Ceph stopped all access to protect the data.
- `osd.2` is up and holds the remaining copy. **Do not restart pve4, and do not lower `min_size`.**
- To find out: did pve3 restart too, why, and why the OSDs did not start again.

### Step C.2b: Why pve1 and pve3 restarted and their OSDs stayed down. 24 Dec 2026. **Finding**

| Check (read-only) | pve1 | pve3 | pve4 |
|-------------------|------|------|------|
| Running since | today 16:11:20 | today 16:11:28 | 16 Dec |
| End of the previous run | `crash` (no clean shutdown) | `crash` | - |
| Clock | agrees with the others | agrees | agrees |
| OSD service | failed 16:27:16, `failed to fetch mon config` | failed 16:27:23, same message | up |

- pve1's log shows both network links coming up only at about 16:35. The OSDs could not reach the monitors before that,
  and systemd stopped trying at 16:27. There is no sign of a disk fault. The clock-jump idea from C.2a is dropped.
- Most likely cause of the restarts, not proven: the network went down, pve1 and pve3 lost quorum, and the HA watchdog
  reset both within 8 seconds of each other. pve4 was not reset. To confirm from the logs, and with the admin (switch).

### Step C.2c: Start the OSDs again. 24 Dec 2026. **Passed; managers, MDS and the cephfs mount still to do**

With approval: `systemctl reset-failed` and `systemctl start` for `ceph-osd@1` on pve3; `osd.0` on pve1 is up as well.

| Check | Result |
|-------|--------|
| Ceph network, pve1 to pve3 and pve4 | 0% packet loss |
| `ceph -s` | 3 of 3 OSDs up and in; all 97 PGs `active+clean`, some being scrubbed; no degraded objects |
| `rbd ls vmpool` | answers again; every VM's disk is there and nothing is left of VM 110 |
| Still failed on pve1 | `ceph-mds@pve1`, `ceph-mgr@pve1`, mount of `cephfs` |
| Still failed on pve3 | `ceph-mds@pve3`, `ceph-mgr@pve3` |

### Step C.2d: Start the managers and MDS again. 24 Dec 2026. **Passed**

With approval: `systemctl reset-failed` and `start` for `ceph-mds` and `ceph-mgr` on pve1 and pve3.

| Check (pve1) | Result |
|--------------|--------|
| `ceph -s` | `HEALTH_OK`; manager on pve4 with standbys pve3 and pve1; MDS 1 up, 2 standby; 97 PGs `active+clean` |
| `pvesm status` | `cephfs`, `local`, `local-lvm` and `vmpool` all `active`; `cephfs` was mounted again by itself |
| Snippets folder | `grow-disk.yaml` is there |

Lesson: after a network outage during start-up, the Ceph services do not try again by themselves. Check `ceph -s` after
every restart of a node, and start any failed Ceph service. Next: the cause of the restarts, then retry step C.2.

### Step C.2e: Logs around the restart. 24 Dec 2026. **Cause narrowed down; new finding about pve1's boot disk**

| Log (read-only) | Result |
|-----------------|--------|
| pve4 | 16:05:06 both network links down at the same moment; 16:05:12 quorum lost |
| pve1, pve3 (previous run) | last lines at 15:43, nothing unusual about a shutdown; no quorum or watchdog message |
| `ha-manager status` (17:21) | quorum OK; VM 101 stopped; all three nodes' HA agents idle, watchdog on standby |

- The switch stopped at 16:05 and came back at about 16:35. Both the management and the Ceph network depend on it.
- **Corrects C.2b:** the HA watchdog is now less likely, because no HA VM was running and the nodes' agents are idle.
  A power cut that hit the switch, pve1 and pve3, but not pve4, fits better. Not proven: check the BMC event logs.
- The last minutes of a log can be missing after a hard stop, so the missing messages prove nothing by themselves.
- **pve1's log, 15:43:14: `smartd: /dev/sda, 16 Currently unreadable (pending) sectors`.** `sda` is pve1's Proxmox
  system disk. It was reported before the outage. Check `sda` and `sdb` on all three nodes before going on.
- Alert mails from the nodes are not delivered, because the servers have no internet.

### Step C.2f: Disk health on all three nodes. 24 Dec 2026. **One disk to watch: pve1's system disk**

`smartctl -H -A` (read-only) on `sda` (Proxmox) and `sdb` (Ceph) of each node:

| Disk | Overall | Pending | Reallocated | Uncorrectable | Cable errors (CRC) | Hours |
|------|---------|---------|-------------|---------------|--------------------|-------|
| pve1 `sda` | PASSED | **16** | 0 | 0 | 0 | 23083 |
| pve1 `sdb` | PASSED | 0 | 0 | 0 | 0 | 24665 |
| pve3 `sda` | PASSED | 0 | 0 | 0 | 0 | 24114 |
| pve3 `sdb` | PASSED | 0 | 0 | 0 | 0 | 23720 |
| pve4 `sda` | PASSED | 0 | 0 | 0 | 0 | 25236 |
| pve4 `sdb` | PASSED | 0 | 0 | 0 | 0 | 23037 |

- The VMs' data is on the `sdb` disks, which show no problem. All disks have run for about 2.7 years.
- pve1's `sda`: check weekly. Plan a replacement if the number rises, or if reallocated or uncorrectable sectors appear.
- Change to the plan: VM 110 goes on **pve4**, which has a healthy system disk and stayed up during today's outage.

### Step C.2, second try: VM 110 created on pve4. 24 Dec 2026. **Passed except the login, which is still to be set**

| Check (pve4) | Result |
|--------------|--------|
| `qm list` | 110 `portal`, stopped, 4096 MiB, 40 GiB disk |
| `net0` | on `vmbr0` |
| `ipconfig0` | the portal's confirmed address and the network's gateway |
| `cicustom` | `grow-disk.yaml` |
| Ping to the portal's address before the first start | no answer, so no running machine uses it |
| `ciuser` | **missing**: set the user and password on the Cloud-Init page before the first start |

### Step C.3a: First start of VM 110. 24 Dec 2026. **Passed; SSH from the laptop still to do**

The login user is `portalname` (set by the author; the plan said `portaladmin`). It stays as it is.

| Check (VM 110's console) | Result |
|--------------------------|--------|
| Login | works |
| `cloud-init status` | `done` |
| `ip -br addr` | `eth0` is up with the portal's address |
| `df -h /` | 35G: the disk grew by itself |
| `date` | right time and time zone |

### Step C.3b: SSH from the laptop to VM 110. 24 Dec 2026. **The network works; login refused**

- The laptop reaches the VM's SSH service, so nothing on the campus network blocks the portal's address on port 22.
- `Permission denied (publickey,...)`: the VM accepts no password over SSH, only keys. The password itself is fine.
- Decision: keep password login off and use an SSH key, added on the Cloud-Init page. A key cannot be guessed.
