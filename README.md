# Building a Cloud Server from Scratch

A hands-on project to build a small **private cloud** on physical servers using
**Proxmox VE**, with a **cluster**, shared **Ceph** storage and **virtual machines**.

This repository is my learning log: what a cloud is, what I installed, every command I ran,
what each IP address in my lab means, and the networking ideas behind it.

---

## Progress so far

| # | Stage | Status | Notes |
|---|-------|--------|-------|
| 0 | Learn server hardware basics | Done | [Revision notes (PDF)](./Server%20Hardware%20for%20Cloud%20Infrastructure%20Revision%20Notes.pdf) |
| 1 | Make a Proxmox bootable USB | Done | [02 – USB and installation](docs/02-usb-and-installation.md) |
| 2 | Install Proxmox VE on each node | Done | [02 – USB and installation](docs/02-usb-and-installation.md) |
| 3 | Post-install setup (repos, updates, network, hosts) | Done | [03 – Post-install setup](docs/03-post-install-setup.md) |
| 4 | Create the Proxmox cluster and join nodes | Done | [04 – Cluster](docs/04-cluster.md) |
| 5 | Install and configure Ceph (MON, MGR, OSD) | Done | [05 – Ceph](docs/05-ceph.md) |
| 6 | Create a Ceph pool and add it as VM storage | Done | [06 – Pools and storage](docs/06-pools-and-storage.md) |
| 7 | Create virtual machines | Done | [07 – Virtual machines](docs/07-virtual-machines.md) |
| 8 | Next: HA, backups, templates, monitoring | To do | [10 – Next steps](docs/10-next-steps.md) |

> Edit the Status column if any stage is not finished yet.

---

## Documentation

| File | What it covers |
|------|----------------|
| [00 – Lab inventory](docs/00-lab-inventory.md) | **My** nodes, IPs, disks, passwords location — fill this in first |
| [01 – Concepts: cloud, virtualization, Proxmox](docs/01-concepts.md) | What a cloud is, hypervisors, KVM, LXC, Proxmox, clusters, Ceph |
| [01b – Networking and IPs explained](docs/01b-networking-and-ips.md) | IP, subnet, CIDR, gateway, DNS, bridges, VLANs, ports, what every IP in the lab means |
| [02 – USB and installation](docs/02-usb-and-installation.md) | Download ISO, make USB, BIOS settings, installer screens |
| [03 – Post-install setup](docs/03-post-install-setup.md) | Repos, updates, `/etc/network/interfaces`, `/etc/hosts`, time sync |
| [04 – Cluster](docs/04-cluster.md) | `pvecm create`, `pvecm add`, quorum, corosync |
| [05 – Ceph](docs/05-ceph.md) | Install Ceph, monitors, managers, OSDs, health checks |
| [06 – Pools and storage](docs/06-pools-and-storage.md) | Ceph pools, replication, PGs, Proxmox storage types |
| [07 – Virtual machines](docs/07-virtual-machines.md) | Upload ISO, create VM (GUI and `qm`), guest agent, migration |
| [08 – Command reference](docs/08-command-reference.md) | Every command in one place, grouped by stage, with meaning |
| [09 – Troubleshooting](docs/09-troubleshooting.md) | Common problems and fixes |
| [10 – Next steps](docs/10-next-steps.md) | HA, backups, templates, cloud-init, monitoring |

---

## Lab architecture (summary)

```
                    Internet
                       |
                 [ Home/ISP router ]  <- gateway, e.g. 192.168.1.1
                       |
                 [ Network switch ]
          _____________|_____________
         |             |             |
     [ pve1 ]      [ pve2 ]      [ pve3 ]     <- Proxmox nodes (physical servers/PCs)
   .101           .102          .103          <- management IPs (web UI on :8006)
         \_____________|_____________/
                Proxmox cluster (corosync)
                Ceph storage (MON + MGR + OSDs on every node)
                       |
              VMs run on any node, their disks live in Ceph,
              so a VM can move between nodes.
```

Example IPs are shown. My real values are in [docs/00-lab-inventory.md](docs/00-lab-inventory.md).
