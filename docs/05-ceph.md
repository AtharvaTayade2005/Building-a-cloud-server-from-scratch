# 05 – Ceph: shared storage for the cluster

Goal: turn one spare disk in each node into a single replicated storage pool for VM disks.
Concepts are in [01-concepts.md §5](01-concepts.md#5-what-is-ceph).

## 1. Requirements

- Cluster created and **quorate** ([04](04-cluster.md))
- At least **3 nodes**, each with at least **one empty disk** (not the boot disk) — no partitions, no data
- Disks connected through an HBA / plain SATA, **not** a hardware RAID volume
- At least 1 GbE network (10 GbE recommended); a separate Ceph network is better
- RAM: ~4 GB extra per OSD plus ~1–2 GB for MON/MGR

Check disks on each node:

```bash
lsblk                       # list disks; the OSD disk (e.g. sdb) must have no partitions/mountpoints
lsblk -f                    # also show filesystems on them
fdisk -l /dev/sdb           # details of one disk
```

## 2. Install Ceph packages (on every node)

### GUI

Click a node → **Ceph** → "Ceph is not installed" → **Install Ceph** → choose version
(e.g. **Squid 19.2**) and repository **No-Subscription** → Start installation → **Next**.

On the **first** node the wizard then asks for the networks:

| Field | Example | Meaning |
|-------|---------|---------|
| **Public Network** | `192.168.1.0/24` (or `10.10.10.0/24`) | Network clients (nodes, VMs) use to talk to Ceph |
| **Cluster Network** | same as public, or `10.10.11.0/24` | Network OSDs use to replicate data to each other |
| Number of replicas | 3 | Default copies per object |
| Minimum replicas | 2 | Copies needed to still allow writes |

Repeat **Install Ceph** on pve2 and pve3 (the config already exists, so no network question).

### CLI

```bash
# on every node
pveceph install --repository no-subscription

# on the first node only: write /etc/pve/ceph.conf with the network(s)
pveceph init --network 192.168.1.0/24
# with a dedicated replication network:
# pveceph init --network 10.10.10.0/24 --cluster-network 10.10.11.0/24
```

| Command | Meaning |
|---------|---------|
| `pveceph install` | Install Ceph packages from the Proxmox Ceph repo |
| `--repository no-subscription` | Use the free repo |
| `pveceph init --network X` | Create the Ceph config, set the **public network** |
| `--cluster-network Y` | Separate network for OSD replication traffic |

Config ends up in `/etc/pve/ceph.conf` (shared by all nodes via the cluster file system).

## 3. Create monitors (MON) – one per node

GUI: node → **Ceph → Monitor → Create** → choose the host → repeat for each node.

```bash
pveceph mon create      # run on pve1, pve2 and pve3
```

3 monitors = quorum survives 1 failure (same majority idea as the Proxmox cluster).

## 4. Create managers (MGR)

The first node gets a manager automatically. Add standbys:

GUI: **Ceph → Monitor → Manager → Create**.

```bash
pveceph mgr create      # on pve2 and pve3
```

One MGR is active, the others take over if it fails.

## 5. Create OSDs – one per data disk

GUI: node → **Ceph → OSD → Create: OSD** → select the disk (`/dev/sdb`) → **Create**. Repeat on each node.

```bash
pveceph osd create /dev/sdb
```

If the disk was used before (old partitions/LVM), wipe it first – **this destroys its data**:

```bash
ceph-volume lvm zap /dev/sdb --destroy   # remove old Ceph/LVM data
# or
wipefs -a /dev/sdb                        # remove filesystem/partition signatures
sgdisk --zap-all /dev/sdb                 # clear GPT/MBR partition tables
```

GUI equivalent: node → **Disks** → select disk → **Wipe Disk**.

| Option | Meaning |
|--------|---------|
| `--db_dev /dev/nvme0n1` | Put the OSD's metadata DB on a faster SSD/NVMe (for HDD OSDs) |
| `--encrypted 1` | Encrypt the OSD |
| `--crush-device-class ssd` | Tag the OSD as ssd/hdd/nvme for placement rules |

Ceph stores data on the raw disk with **BlueStore** (no filesystem needed).

## 6. Check Ceph health

```bash
ceph -s                 # overall status
ceph health detail      # explanation of any warning
ceph osd tree           # OSDs per host and whether they are up/in
ceph osd df             # usage per OSD
ceph df                 # usage per pool
ceph mon stat           # monitors and quorum
ceph -v                 # Ceph version
pveceph status          # same as ceph -s through Proxmox
```

Healthy `ceph -s` (shortened):

```
  cluster:
    id:     1a2b3c...
    health: HEALTH_OK

  services:
    mon: 3 daemons, quorum pve1,pve2,pve3
    mgr: pve1(active), standbys: pve2, pve3
    osd: 3 osds: 3 up, 3 in

  data:
    pools:   2 pools, 33 pgs
    usage:   ... used, ... / ... avail
    pgs:     33 active+clean
```

| Field | Meaning |
|-------|---------|
| `HEALTH_OK` / `HEALTH_WARN` / `HEALTH_ERR` | Fine / something to look at / data at risk |
| `quorum pve1,pve2,pve3` | All 3 monitors agree |
| `3 up, 3 in` | **up** = daemon running; **in** = included in data placement |
| `active+clean` | All placement groups have all their copies – the goal state |

`ceph osd tree`:

```
ID  CLASS  WEIGHT   TYPE NAME      STATUS  REWEIGHT
-1         2.72910  root default
-3         0.90970      host pve1
 0    ssd  0.90970          osd.0      up   1.00000
-5         0.90970      host pve2
 1    ssd  0.90970          osd.1      up   1.00000
-7         0.90970      host pve3
 2    ssd  0.90970          osd.2      up   1.00000
```

WEIGHT = disk size in TiB. CRUSH places each copy on a **different host**.

## 7. Ceph dashboard in Proxmox

**Datacenter → Ceph** (or node → Ceph) shows health, MONs, OSDs, usage and performance graphs.

## 8. What happens when a node dies

1. Its OSD goes **down**; PGs become `degraded` (only 2 of 3 copies). `HEALTH_WARN`.
2. Data is still readable/writable because `min_size = 2`.
3. After 10 minutes the OSD is marked **out** and Ceph re-creates the third copy on the
   remaining OSDs (only possible if there is space / enough hosts).
4. When the node returns, Ceph **recovers/backfills** back to `active+clean`.

For planned maintenance (reboot one node), stop this re-balancing:

```bash
ceph osd set noout     # before maintenance
ceph osd unset noout   # after the node is back
```
