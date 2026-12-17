# 00 – Lab inventory (my real values)

This is the single place for **my** lab's real details. Every other document uses
**example values** (the "Example" column). Replace the `TODO` cells with the real values
from my setup / the Claude chat, and the rest of the docs will make sense with them.

> Do **not** commit real passwords to GitHub. Write *where* the password is stored
> (e.g. "password manager, entry 'pve root'"), not the password itself.

## 1. Network

| Item | Example | My value | Meaning |
|------|---------|----------|---------|
| LAN subnet | `192.168.1.0/24` | TODO | The range of addresses on my home/lab network |
| Subnet mask | `255.255.255.0` | TODO | Same as `/24`: first 3 numbers = network, last = host |
| Gateway (router) | `192.168.1.1` | TODO | Where nodes send traffic that leaves the LAN (internet) |
| DNS server | `192.168.1.1` or `8.8.8.8` / `1.1.1.1` | TODO | Turns names (download.proxmox.com) into IPs |
| DHCP range of router | `192.168.1.2 – .99` | TODO | Addresses the router hands out automatically. Static node IPs must be **outside** this |
| Ceph network (if separate) | `10.10.10.0/24` | TODO / same as LAN | Network Ceph uses for storage traffic |
| Domain used in hostnames | `lab.local` | TODO | Gives FQDNs like `pve1.lab.local` |

## 2. Nodes

| Hostname (FQDN) | Management IP | Web UI | Hardware / model | CPU / RAM | Boot disk | Ceph OSD disk(s) | NIC name |
|-----------------|---------------|--------|------------------|-----------|-----------|------------------|----------|
| `pve1.lab.local` | `192.168.1.101/24` | `https://192.168.1.101:8006` | TODO | TODO | TODO (`/dev/sda`) | TODO (`/dev/sdb`) | TODO (`enp3s0`) |
| `pve2.lab.local` | `192.168.1.102/24` | `https://192.168.1.102:8006` | TODO | TODO | TODO | TODO | TODO |
| `pve3.lab.local` | `192.168.1.103/24` | `https://192.168.1.103:8006` | TODO | TODO | TODO | TODO | TODO |

If my lab has a different number of nodes, add or remove rows.

## 3. Cluster and storage

| Item | Example | My value |
|------|---------|----------|
| Cluster name | `lab-cluster` | TODO |
| Node that created the cluster | `pve1` | TODO |
| Proxmox VE version (`pveversion`) | `9.x` | TODO |
| Ceph version (`ceph -v`) | `Squid 19.2.x` | TODO |
| Ceph monitors on | `pve1, pve2, pve3` | TODO |
| Ceph managers on | `pve1, pve2, pve3` | TODO |
| Ceph pool name | `vm-pool` | TODO |
| Pool size / min_size | `3 / 2` | TODO |
| Proxmox storage ID for the pool | `vm-pool` | TODO |

## 4. Virtual machines

| VM ID | Name | Node | OS | vCPU | RAM | Disk (storage) | IP |
|-------|------|------|----|------|-----|----------------|----|
| `100` | `ubuntu-test` | `pve1` | Ubuntu Server 24.04 | 2 | 2 GB | 32 GB (`vm-pool`) | `192.168.1.150` (DHCP or static) |
| TODO | | | | | | | |

## 5. Where credentials are kept

| Account | Where it is stored |
|---------|--------------------|
| `root@pam` on Proxmox | TODO |
| VM user accounts | TODO |

## 6. Reserved IP plan (recommended)

Keeping a simple plan avoids IP conflicts:

| Range | Used for |
|-------|----------|
| `.1` | Router / gateway |
| `.2 – .99` | Router DHCP (phones, laptops) |
| `.100 – .109` | Proxmox nodes (static) |
| `.110 – .149` | Reserved (switches, BMC/iDRAC/iLO, printers) |
| `.150 – .199` | VMs with static IPs |
| `.200 – .254` | Free / future |
