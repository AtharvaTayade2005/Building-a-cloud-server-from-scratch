# 09 – Pool `vmpool` and Proxmox storage

## Create

**node → Ceph → Pools → Create**

| Field | Value | Meaning |
|-------|-------|---------|
| Name | `vmpool` | |
| Size | **3** | 3 copies of every object, one per node |
| Min. size | **2** | Writes keep working while 1 node is down |
| PG autoscale | on | Ceph picks the number of placement groups |
| Add as Storage | ✔ | Creates the Proxmox storage `vmpool` (type RBD) |

CLI equivalent:

```bash
pveceph pool create vmpool --size 3 --min_size 2 --add_storages
```

Set or check the replication afterwards:

```bash
ceph osd pool set vmpool size 3
ceph osd pool set vmpool min_size 2
ceph osd pool get vmpool size
ceph osd pool ls detail
pvesm status                  # vmpool  rbd  active
cat /etc/pve/storage.cfg
```

The storage entry it creates:

```
rbd: vmpool
        content images,rootdir
        krbd 0
        pool vmpool
```

## Capacity

```
raw       3 × 10.91 TiB  ≈ 32.7 TiB
usable    32.7 ÷ 3       ≈ 10.9 TiB
safe      × 0.8          ≈ 8.7 TiB  (Ceph warns at 85% full and stops writes at 95%)
```

## Why size 3 / min_size 2

- 3 nodes and 3 copies, with CRUSH placing one copy per host. Any single node can die with **no data loss**.
- `min_size 2`: with one node down, 2 copies remain, so VMs keep writing.
- Two nodes down leaves 1 copy, which is below min_size, so I/O pauses to protect the data.
  This is one more reason never to shut down two nodes at once.

## Storage overview after this step

| ID | Type | Shared | Use |
|----|------|--------|-----|
| `local` | Directory | No | ISOs (uploaded per node), templates, backups |
| `local-lvm` | LVM-thin (10.8 TiB on `sda3`) | No | Not used for VMs that should migrate |
| **`vmpool`** | Ceph RBD | **Yes** | **All VM disks** |
