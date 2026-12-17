# Lab inventory

Real values of the lab as of 17 Dec 2026. Anything marked **ask the admin** is decided by the
data centre admin and must not be guessed.

## Servers

| Item | Value |
|------|-------|
| Model | TP12XH-L2I (x86-64) |
| BIOS | AMI Aptio V8.104 (2021). **Del** = setup, **F11** = boot menu, **F4** = save & exit |
| RAM | 512 GB per server, DDR4 2400 MT/s |
| Disks | Toshiba MG07ACA1 12 TB HDD (shown as 10.9 TiB), each presented individually (no hardware RAID) |
| NICs | 2 × Intel `igb` (1 GbE), pinned as `nic0` / `nic1`, plus a separate BMC port |
| OS | Proxmox VE 9.3.1 (Debian 13 "trixie"), kernel 7.0.14-30-pve |

> 12 TB (decimal, 12 × 10¹² bytes) = 10.9 TiB (binary, 2⁴⁰ bytes). Same disk, different units.

## Nodes

| Node | Management IP (vmbr0 on nic0) | BMC IP | Web UI | Disks | Ceph |
|------|-------------------------------|--------|--------|-------|------|
| `pve1.lab.local` | `10.195.162.106/24` | `10.195.162.116` | https://10.195.162.106:8006 | 2: `sda` + 1 data | MON, MGR, `osd.0` |
| `pve3.lab.local` | `.107` or `.108` (confirm) | `.117` or `.118` (confirm) | https://10.195.162.107:8006 | 3: `sda` + 2 data | MON, MGR, `osd.1` |
| `pve4.lab.local` | `.107` or `.108` (confirm) | `.117` or `.118` (confirm) | https://10.195.162.108:8006 | 4: `sda` + 3 data | MON, MGR, `osd.2` |

Confirm the mapping with:

```bash
pvecm status                                         # lists member IPs
grep -E "name:|ring0_addr" /etc/pve/corosync.conf    # node name next to its IP
```

The node names are pve1, pve3 and pve4 (there is no pve2), because of how the reinstalls went.
They were left as they are, because renaming a node after it has joined a cluster is risky.

### Boot disk layout (`sda`, same on every node; never touch it)

| Partition | Size | Purpose |
|-----------|------|---------|
| `sda1` | ~1 MB | BIOS boot |
| `sda2` | 1 GB | EFI system partition (bootloader) |
| `sda3` | rest | LVM: `pve-root` 96 GB (OS), `swap` 8 GB, `pve-data` thin pool 10.8 TiB (= `local-lvm`) |

## Network / IP plan

| Item | Value | Purpose | Decided by |
|------|-------|---------|------------|
| Management subnet | `10.195.162.0/24` | Nodes, BMCs, (later) VMs | Admin |
| Gateway | `10.195.162.250` | Router out of the subnet | Admin |
| DNS | `10.200.1.11` (dnscache.iitb.ac.in), backup `8.8.8.8` | Name resolution | Admin |
| IIT proxy | `10.201.23.19:80` (tp19.iitb.ac.in) | Internet access; **blocked from the servers** | Admin |
| Node IPs | `.106` / `.107` / `.108` | Web UI, SSH, cluster | Admin |
| BMC IPs | `.116` / `.117` / `.118` | Remote power/console | Admin |
| VM IPs on vmbr0 | e.g. `.120+` | VMs on the campus LAN | **ask the admin** |
| Storage network (nic1) | `172.16.10.1/.2/.3` /24, no gateway | Ceph traffic | Suggested by me, not set |
| Private VM network | `192.168.100.0/24` + SNAT | VPC-style network | Suggested by me, not set |
| Tunnel proxy | `127.0.0.1:8899` on each node | apt through the laptop | Me |

## Cluster and storage

| Item | Value |
|------|-------|
| Cluster name | `labcloud` (created on pve1) |
| Ceph version | 21.2.0 |
| Ceph fsid | `10783f8d-…` (the old, wiped cluster was `6aac11ca-…`) |
| OSDs | `osd.0` pve1, `osd.1` pve3, `osd.2` pve4, each 10.91 TiB HDD |
| Raw capacity | 3 × 10.91 TiB ≈ 32.7 TiB |
| Pool | `vmpool`, size 3, min_size 2, added as Proxmox storage |
| Usable in `vmpool` | ≈ 32.7 ÷ 3 ≈ 10.9 TiB (keep below ~80% ≈ 8.7 TiB) |
| Unused data disks | pve3: 1, pve4: 2 (possible future OSDs) |
| Time source | pve1 runs the chrony server; pve3 and pve4 sync from it |

## VMs

| ID | Name | Node | OS | Status |
|----|------|------|----|--------|
| 100 | (Ubuntu attempt) | — | Ubuntu | Install interrupted, no OS; **delete if it still exists** |
| 101 | `test-vm` | — | Rocky Linux 10.3 (kernel 6.12), CPU type `host` | Installed; hostname and IP not set yet |
| 9000 | `rocky10-template` | — | Rocky 10 GenericCloud | Planned |

## Laptop

Samsung Galaxy Book4 Edge: Snapdragon (**ARM**), Windows. It is used to write the USB, open
the web UI, SSH into the nodes and run the proxy. It cannot run the x86-64 Proxmox build, so
any ISO or cloud image for the servers must be the **x86_64** version, even when downloaded on this laptop.

## Open questions for the admin

1. VM IP range on 10.195.162.0/24, or is there DHCP?
2. Can 10.195.162.106–108 be allowed to reach the IIT proxy 10.201.23.19:80 (or the internet)?
3. Is `nic1` on a private switch/VLAN? Which subnet should it use?
4. Institute DNS and NTP servers to use officially.
5. Spare disks to balance the OSDs (pve1 has only one data disk).
