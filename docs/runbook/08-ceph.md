# 08 – Ceph

**Result:** Ceph **21.2.0**, 3 MONs, 3 MGRs, 3 OSDs (one 10.91 TiB HDD per node), **HEALTH_OK**.

## 1. Find the disks

```bash
lsblk -d -o NAME,SIZE,MODEL,SERIAL     # disks with model and serial number
ceph-volume lvm list                   # any Ceph data already on the disks?
```

`sda` is always the Proxmox disk: **never wipe it**.

## 2. Install Ceph (each node, one at a time, with the tunnel up)

Web UI: **node → Ceph → Install Ceph** → choose the version → repository **No-Subscription**.

```bash
pveceph install --repository no-subscription
```

Problems met and their fixes:

| Error | Cause | Fix |
|-------|-------|-----|
| "no installation candidate" | apt couldn't reach the Ceph repo | Fix DNS, add the Ceph No-Subscription repo, use the tunnel proxy |
| "Could not get lock /var/lib/dpkg/lock" | Another install was running | Wait or stop that task; install on **one node at a time** |

## 3. Configure (on pve1, the first time)

In the install wizard's configuration step on pve1:

| Field | Value |
|-------|-------|
| Public network | `10.195.162.0/24` (only nic0 is configured) |
| Cluster network | same |
| Replicas / minimum replicas | **3 / 2** |

CLI equivalent: `pveceph init --network 10.195.162.0/24`. The config goes to `/etc/pve/ceph.conf`,
which is shared by every node.

If `ceph` commands fail with a `conf_read_file` error, the local link to the config is missing:

```bash
ln -s /etc/pve/ceph.conf /etc/ceph/ceph.conf
```

## 4. Monitors and managers (each node)

**node → Ceph → Monitor → Create** (Monitor and Manager), or:

```bash
pveceph mon create
pveceph mgr create
```

## 5. The old Ceph cluster on the data disks

The data disks still had LVM volumes from a **previous Ceph cluster**:

| | fsid |
|-|------|
| Old cluster on the disks | `6aac11ca-…` |
| New cluster `labcloud` | `10783f8d-…` |

The **fsid** is a Ceph cluster's unique ID. Because it didn't match, those OSDs could never join
the new cluster, and Proxmox didn't offer the disks as free. With approval, they were wiped:

```bash
ceph-volume lvm list                       # shows the old osd fsid / cluster fsid on /dev/sdX
ceph-volume lvm zap /dev/sdX --destroy     # wipe Ceph LVM + partitions on sdX. NEVER sda
```

## 6. Moving a disk physically to pve1

pve1 had no free data disk ("No Disks unused"), while pve3 and pve4 had spares, so a disk was
moved (with the admin's approval).

On the server losing the disk, detach it cleanly before pulling it:

```bash
echo 1 > /sys/block/sdX/device/delete      # tell the kernel the disk is going away
```

On the server receiving it, rescan the SATA/SAS buses (no reboot needed):

```bash
for h in /sys/class/scsi_host/host*/scan; do echo "- - -" > $h; done
lsblk -d -o NAME,SIZE,MODEL,SERIAL         # the new disk appears
```

`"- - -"` means "scan all channels, all targets, all LUNs".

## 7. Create one OSD per node

**node → Ceph → OSD → Create: OSD** → choose the data disk, or:

```bash
pveceph osd create /dev/sdX
```

| OSD | Node | Disk |
|-----|------|------|
| osd.0 | pve1 | 10.91 TiB HDD |
| osd.1 | pve3 | 10.91 TiB HDD |
| osd.2 | pve4 | 10.91 TiB HDD |

Unused disks remain (pve3: 1, pve4: 2). They could become extra OSDs, but then the nodes would
be unbalanced (pve1 has only one data disk). Ask the admin for spare disks first.

## 8. Check

```bash
ceph -v          # ceph version 21.2.0
ceph -s          # health: HEALTH_OK, mon: 3 daemons, osd: 3 up, 3 in, pgs active+clean
ceph osd tree    # one host per node, one OSD under each, all "up"
ceph df          # raw ~32.7 TiB
```

When `ceph -s` showed **clock skew** → see [07 – Time sync](07-time-sync-chrony.md).

## Notes for the future

- All Ceph traffic currently shares `nic0` (1 GbE) with management. The planned improvement is to
  move Ceph to `nic1` on `172.16.10.0/24` (subnet and switch to be confirmed with the admin).
- Before rebooting a node for maintenance: `ceph osd set noout`; afterwards `ceph osd unset noout`.
