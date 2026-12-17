# 06 – Ceph pools and Proxmox storage

## 1. What a pool is

A **pool** is a named, logical slice of the Ceph cluster with its own rules:

| Setting | Example | Meaning |
|---------|---------|---------|
| **size** | 3 | Number of copies of every object (replicas) |
| **min_size** | 2 | Minimum copies that must be available to accept writes |
| **pg_num** | 32 / 128 (auto) | Number of placement groups data is split into |
| **PG autoscale** | on | Ceph adjusts pg_num automatically as data grows |
| **CRUSH rule** | `replicated_rule` | Where copies go (default: different hosts) |
| **Application** | `rbd` | What the pool is used for (block devices for VMs) |

### size and min_size

- `size 3 / min_size 2` (recommended): survives 1 node down while still writing.
- `size 2 / min_size 1`: more usable space but **risky** – one more failure can lose data. Avoid.

### Capacity

```
usable ≈ raw capacity ÷ size  × ~0.8 (keep under ~80% full)
example: 3 nodes × 1 TB = 3 TB raw -> ÷ 3 = 1 TB -> ~800 GB comfortable
```

Ceph warns at 85% (`nearfull`) and stops writes at 95% (`full`). Don't fill it.

## 2. Create the pool

### GUI

Node → **Ceph → Pools → Create**:

| Field | Value |
|-------|-------|
| Name | `vm-pool` |
| Size | 3 |
| Min. Size | 2 |
| Crush Rule | replicated_rule |
| PG Autoscale Mode | on |
| **Add as Storage** | ✔ (creates the Proxmox storage entry automatically) |

### CLI

```bash
pveceph pool create vm-pool --add_storages
# explicit:
# pveceph pool create vm-pool --size 3 --min_size 2 --pg_autoscale_mode on --add_storages
```

| Part | Meaning |
|------|---------|
| `pveceph pool create vm-pool` | Make a new Ceph pool named `vm-pool` |
| `--add_storages` | Also add it to Proxmox storage (`/etc/pve/storage.cfg`) as RBD |
| `--size 3 --min_size 2` | Replication settings |

Check:

```bash
pveceph pool ls                      # pools with size, min_size, PGs, usage
ceph osd pool ls detail              # raw Ceph view
ceph osd pool get vm-pool size       # 3
ceph osd pool autoscale-status       # PG autoscaler view
ceph df                              # space per pool
pvesm status                         # Proxmox storages, vm-pool should be "active"
cat /etc/pve/storage.cfg             # storage definitions
```

The `.mgr` pool you may also see is created automatically for the Ceph manager – leave it.

## 3. The resulting Proxmox storage entry

In `/etc/pve/storage.cfg`:

```
rbd: vm-pool
        content images,rootdir
        krbd 0
        pool vm-pool
```

| Line | Meaning |
|------|---------|
| `rbd: vm-pool` | Storage type RBD (Ceph block), storage ID `vm-pool` |
| `content images,rootdir` | Can hold VM disks (`images`) and container root disks (`rootdir`) |
| `krbd 0` | Use QEMU's librbd (0) instead of the kernel RBD driver (1) for VMs |
| `pool vm-pool` | The Ceph pool name |

Because Proxmox manages Ceph itself, no monitor IPs or keyring need to be typed in.

If the pool was created without `--add_storages`:

GUI: **Datacenter → Storage → Add → RBD** → ID `vm-pool`, Pool `vm-pool`, Content *Disk image, Container*.

```bash
pvesm add rbd vm-pool --pool vm-pool --content images,rootdir
```

## 4. Proxmox storage types – overview

| Storage | Shared? | Holds | Notes |
|---------|---------|-------|-------|
| `local` (Directory) | No | ISOs, templates, backups | `/var/lib/vz` |
| `local-lvm` (LVM-thin) | No | VM/CT disks | Fast, but tied to one node |
| ZFS (local) | No | VM/CT disks | Checksums, snapshots; replication between nodes possible |
| **Ceph RBD** | **Yes** | VM/CT disks | Live migration + HA, my `vm-pool` |
| CephFS | Yes | ISOs, templates, backups | Shared files across nodes |
| NFS / SMB | Yes | Anything | External NAS |
| Proxmox Backup Server | Yes | Backups | Dedup, incremental |

**Shared storage** = every node sees the same disks, so a VM can run on any node.

## 5. Optional: CephFS for shared ISOs

So I don't have to upload an ISO to every node:

```bash
pveceph mds create                       # on 1–3 nodes: metadata server(s) for CephFS
pveceph fs create --name cephfs --add-storage
```

Then upload ISOs once to the `cephfs` storage; every node can use them.

## 6. Editing a pool later

```bash
pveceph pool set vm-pool --size 3 --min_size 2
ceph osd pool set vm-pool pg_autoscale_mode on
pveceph pool destroy vm-pool              # DELETES all data in it (must remove VMs/storage first)
```
