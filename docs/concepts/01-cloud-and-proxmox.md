# Concepts 1: Cloud, virtualization, Proxmox, cluster, Ceph

This page explains the ideas behind the project. The examples come from this lab
(`labcloud`, nodes pve1/pve3/pve4, pool `vmpool`).

## 1. What is a cloud?

A **cloud** is software that pools many physical servers so users can request
**compute (VMs), storage and networks on demand** from a web page or an API, without caring
which physical machine they get.

| Term | Meaning |
|------|---------|
| Public cloud | Rented from a provider: AWS, Azure, GCP |
| **Private cloud** | Own servers, run by you. **This project** |
| IaaS | Infrastructure as a Service: VMs, disks, networks. Proxmox provides this level |
| PaaS / SaaS | Platform (you give code) / finished software (Gmail) |

What makes something a cloud and not just "some servers":

1. **Pooling**: 3 servers act as one pool of CPU, RAM and disk.
2. **Self-service**: users create their own VMs (planned: a web portal on the Proxmox API).
3. **Resilience**: if a server dies, VMs and data survive (Ceph + HA).
4. **Shared storage**: a VM's disk isn't tied to one machine.
5. **API / automation**: everything can be scripted (API tokens, Terraform).

### This project compared with AWS

| AWS | This lab |
|-----|----------|
| EC2 instance | Proxmox VM (KVM) |
| EBS volume | VM disk on Ceph `vmpool` (RBD) |
| AMI | VM template + cloud-init |
| Availability / auto-recovery | Proxmox cluster + HA |
| VPC, subnets, security groups | Proxmox SDN VNet + SNAT + firewall |
| IAM | Proxmox users, groups, roles, pools |
| AWS CLI / CloudFormation | Proxmox API tokens, Terraform |
| Management console | Proxmox web UI now; own portal later |
| S3 | Ceph RGW (later) |
| CloudWatch / Backup | Prometheus + Grafana / Proxmox backup |

## 2. Virtualization

**Virtualization** runs many isolated virtual computers (VMs) on one physical computer.

| Term | Meaning |
|------|---------|
| Host | The physical server (pve1, pve3, pve4) |
| Guest / VM | A virtual machine running on a host (VM 101) |
| Hypervisor | Software that creates VMs and shares CPU/RAM/disk among them |
| Type 1 hypervisor | Runs directly on hardware: **Proxmox VE**, ESXi, Hyper-V |
| Type 2 hypervisor | Runs as an app on a normal OS: VirtualBox, VMware Workstation |
| vCPU | A virtual CPU given to a VM, mapped to a host CPU thread |
| Overcommit | Handing out more vCPUs than physical threads. Fine for CPU, risky for RAM |

**CPU features that must be enabled in the BIOS:** Intel VT-x or AMD-V, so that KVM can run
VMs; and VT-d or AMD-Vi (IOMMU), which is needed only to pass a physical device into a VM.

**CPU type `host`:** the VM sees the server's real CPU model and all its features. Rocky Linux
10 needs the **x86-64-v3** feature level (AVX2 and others). The default generic virtual CPU
doesn't advertise those features, so VM 101 had to use `host`. The trade-off is that live
migration needs the same CPU on every node. That's fine here, because all three servers are
the same model.

**VM vs container (LXC):** a VM has its own kernel and can run any OS. A container shares the
host's Linux kernel, so it's lighter but Linux only. In Proxmox, `qm` manages VMs and `pct`
manages containers.

## 3. What is Proxmox VE?

**Proxmox Virtual Environment** is a free, open-source Type 1 hypervisor platform built on
**Debian Linux**. This lab runs 9.3.1, which is Debian 13 "trixie".

| Component | Role |
|-----------|------|
| Debian Linux | The base OS on each node |
| KVM + QEMU | Run full VMs |
| LXC | Run containers |
| Web UI and REST API, port **8006** | `https://10.195.162.106:8006` |
| Corosync | Cluster messaging, heartbeats, quorum |
| pmxcfs (`/etc/pve`) | Cluster file system: configs replicated to all nodes |
| Ceph | Built-in distributed storage |
| HA manager, firewall, SDN, backup | Built-in cloud features |

| CLI tool | Purpose |
|----------|---------|
| `pveversion` | Version |
| `pvecm` | Cluster manager |
| `pveceph` | Ceph setup wrapper |
| `qm` | VMs |
| `pct` | Containers |
| `pvesm` | Storage |
| `ha-manager` | High availability |
| `vzdump` | Backups |

**Repositories and subscription:** Proxmox is free. The paid subscription unlocks the
*enterprise* repository, which returns **401 Unauthorized** without a key. That's why the
lab uses the **No-Subscription** repositories for both Proxmox and Ceph. The "No valid
subscription" popup at login is expected.

## 4. Cluster and quorum

The **cluster** `labcloud` joins pve1, pve3 and pve4 so they are managed as **one system**:

- Logging in to any node's web UI shows all three nodes.
- VM configurations live in `/etc/pve/qemu-server/<id>.conf` and are visible from every node.
- VMs can be **live-migrated** between nodes, because their disks are on shared Ceph storage.
- With **HA**, a VM restarts on another node if its node dies.

**Quorum:** each node has 1 vote. The cluster can only make changes while **more than half**
the votes are present (2 of 3). This prevents "split brain", where two halves of a cut network
both act as the cluster.

| Nodes online | Quorate? | Effect |
|--------------|----------|--------|
| 3 | Yes | Normal |
| 2 | Yes | Works; one node can be down for maintenance |
| 1 | **No** | `/etc/pve` becomes read-only; VMs can't be started or changed |

This is the reason behind the rule **never shut down two nodes at once**.

## 5. Ceph

**Ceph** joins disks from all nodes into one storage system and keeps **3 copies** of
every piece of data on **3 different nodes**.

| Part | Role | In this lab |
|------|------|-------------|
| **MON** (monitor) | Keeps the cluster map and health; needs a majority (quorum) like the cluster | pve1, pve3, pve4 |
| **MGR** (manager) | Metrics, dashboard, modules. One active, the others on standby | pve1, pve3, pve4 |
| **OSD** | One daemon per disk; stores data and replicates it | osd.0 (pve1), osd.1 (pve3), osd.2 (pve4) |
| **Pool** | Logical storage area with its own rules | `vmpool` |
| **size / min_size** | Copies kept / copies needed to keep accepting writes | 3 / 2 |
| **PG** (placement group) | Data is split into PGs; Ceph places and moves PGs | autoscaled |
| **CRUSH** | Algorithm that picks which OSDs hold each PG, one copy per host | default rule |
| **RBD** | Block device: a VM disk stored in Ceph | `vm-101-disk-0` |
| **fsid** | Unique ID of a Ceph cluster | new: `10783f8d-…`, old disks had `6aac11ca-…` |
| **BlueStore** | OSD storage format written straight to the raw disk | used by every OSD |

Why Ceph matters for a cloud:
- A VM's disk exists on all 3 nodes, so the VM can run on, or move to, any node.
- One node can fail with no data loss, and writes continue because `min_size` is 2.
- Capacity: 3 × 10.91 TiB raw ÷ 3 copies ≈ **10.9 TiB usable**.

**HEALTH_OK, HEALTH_WARN, HEALTH_ERR:** healthy, something needs attention (for example
the clock skew seen in this lab), and data at risk.

## 6. Storage in Proxmox

| Storage ID | Type | Shared | Holds |
|------------|------|--------|-------|
| `local` | Directory `/var/lib/vz` | No | ISOs, templates, backups |
| `local-lvm` | LVM-thin on `sda3` (10.8 TiB) | No | VM disks tied to one node |
| `vmpool` | Ceph RBD | **Yes** | VM disks that can move between nodes |

Use `vmpool` for VM disks. A disk on `local-lvm` can't be live-migrated without copying the whole disk.

## 7. BMC (baseboard management controller)

The BMC is a small separate computer on the motherboard with its **own network port and IP**
(here .116, .117 and .118). It works even when the server is powered off, and it gives:

- remote power on, off and reset
- a remote console (KVM-over-IP), so the BIOS screen is visible from a browser
- virtual media: mount an ISO remotely, with no USB stick needed
- hardware health: fans, temperatures, power supply, event log

Protocols: IPMI (`ipmitool`) and Redfish (an HTTPS/JSON API). Vendor names for the same
idea include iDRAC (Dell) and iLO (HPE).

## 8. Putting it together

```
 Laptop browser --https://10.195.162.10x:8006--> any node
 +---------------------- Proxmox cluster "labcloud" (corosync, /etc/pve) ----------------------+
 |  pve1 (.106)                   pve3                          pve4                           |
 |  KVM VMs  vmbr0(nic0)          KVM VMs  vmbr0(nic0)          KVM VMs  vmbr0(nic0)           |
 |  MON MGR osd.0  chrony server  MON MGR osd.1  chrony client  MON MGR osd.2  chrony client   |
 +----------------------- Ceph pool "vmpool": 3 copies, 1 per node ----------------------------+
```

- Compute: KVM on each node
- Storage: Ceph `vmpool`
- Network: Linux bridge `vmbr0` on `nic0` connecting to the campus LAN
- Management: web UI, CLI and API, cluster-wide
