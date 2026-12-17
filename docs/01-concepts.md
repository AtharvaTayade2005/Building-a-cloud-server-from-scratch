# 01 – Concepts: cloud, virtualization and Proxmox

## 1. What is a cloud?

A **cloud** is software that pools many physical servers so people can ask for
**compute (VMs), storage and networks on demand** — through a web page or an API —
without caring which physical machine they land on.

| Term | Meaning |
|------|---------|
| **Public cloud** | Someone else's servers, rented (AWS, Azure, Google Cloud) |
| **Private cloud** | Your own servers, run by you — **this project** |
| **Hybrid cloud** | A mix of both |
| **IaaS** | Infrastructure as a Service: you get VMs, disks, networks (what Proxmox gives) |
| **PaaS** | Platform: you give code, it runs it (Heroku, App Engine) |
| **SaaS** | Finished software (Gmail, Office 365) |

The key properties of a cloud:

1. **Pooling** – many servers act as one big resource pool.
2. **Self-service** – create a VM in minutes from a web UI.
3. **Elasticity** – add/remove resources easily.
4. **Resilience** – if one server dies, workloads keep running (or restart) elsewhere.
5. **Shared storage** – data is not tied to one machine.

My project builds a small version of this: **Proxmox cluster (compute) + Ceph (storage) + Linux bridges (network)**.

## 2. Virtualization

**Virtualization** = running many isolated "virtual computers" (VMs) on one physical computer.

| Term | Meaning |
|------|---------|
| **Host** | The physical machine (a Proxmox node) |
| **Guest / VM** | A virtual machine running on the host |
| **Hypervisor** | Software that creates and runs VMs and shares CPU/RAM/disk among them |
| **Type 1 hypervisor** | Runs directly on hardware ("bare metal"): Proxmox VE, VMware ESXi, Hyper-V, Xen |
| **Type 2 hypervisor** | Runs as an app on a normal OS: VirtualBox, VMware Workstation |
| **vCPU** | A virtual CPU given to a VM; mapped to a host CPU thread |
| **Overcommit** | Giving VMs more vCPUs in total than the host has threads (fine for CPU, risky for RAM) |

### Hardware support (must be ON in BIOS)

- **Intel VT-x / AMD-V (SVM)** – lets the CPU run VM code directly. Without it, KVM VMs will not start.
- **Intel VT-d / AMD-Vi (IOMMU)** – needed only to pass a physical device (GPU, NIC) into a VM.

### VM vs container

| | VM (KVM/QEMU) | Container (LXC) |
|-|---------------|-----------------|
| Has own kernel | Yes | No – shares host kernel |
| Can run Windows | Yes | No (Linux only) |
| Overhead | Higher | Very low |
| Isolation | Strong | Good, weaker than VM |
| Proxmox command | `qm` | `pct` |

## 3. What is Proxmox VE?

**Proxmox Virtual Environment (PVE)** is a free, open-source **Type 1 hypervisor platform**
built on **Debian Linux**. One install gives you:

| Component | What it does |
|-----------|--------------|
| **Debian Linux** | The base operating system on each node |
| **KVM + QEMU** | Runs full virtual machines |
| **LXC** | Runs lightweight Linux containers |
| **Web UI (port 8006)** | Manage everything from a browser: `https://<node-ip>:8006` |
| **Corosync** | Cluster communication – keeps nodes in sync and decides quorum |
| **pmxcfs** (`/etc/pve`) | Cluster file system – config replicated to every node |
| **Ceph (optional)** | Built-in distributed storage |
| **HA manager** | Restarts VMs on another node if one fails |
| **Firewall, backups, SDN** | Built-in extras |

Main CLI tools:

| Tool | Used for |
|------|----------|
| `pveversion` | Show version |
| `pvecm` | **P**roxmox **VE** **c**luster **m**anager |
| `pveceph` | Proxmox wrapper for Ceph setup |
| `qm` | Manage VMs (**Q**EMU **m**anager) |
| `pct` | Manage containers (**P**roxmox **c**ontainer **t**oolkit) |
| `pvesm` | Manage storage (**PVE** **s**torage **m**anager) |
| `ha-manager` | High availability |
| `vzdump` | Backups |

Subscription: Proxmox is free. The paid subscription gives the "enterprise" (most tested)
update repository and support. Without it you use the **no-subscription** repository and
see a "No valid subscription" popup at login — this is normal in a lab.

## 4. What is a cluster?

A **Proxmox cluster** joins several nodes so they are managed as **one system**:

- One web UI shows all nodes (log in to any node).
- VM configs are shared through `/etc/pve`, so any node knows every VM.
- VMs can be **migrated** between nodes (live, if storage is shared).
- With **HA**, VMs restart on a surviving node if a node dies.

### Quorum

Nodes **vote**. The cluster only allows changes when **more than half** the votes are present
(**quorum**). This stops a "split brain" where two halves both think they are in charge.

| Nodes | Votes needed | Nodes that can fail |
|-------|--------------|---------------------|
| 2 | 2 | 0 (needs a QDevice to tolerate 1) |
| **3** | **2** | **1** |
| 4 | 3 | 1 |
| 5 | 3 | 2 |

This is why **3 nodes** is the common minimum: one can fail and the cluster keeps working.

## 5. What is Ceph?

**Ceph** is distributed storage: it joins disks from **all nodes** into one big pool and keeps
**multiple copies** of every piece of data on **different nodes**.

| Ceph part | Role | Where in my lab |
|-----------|------|-----------------|
| **MON** (monitor) | Holds the cluster map, decides who is healthy. Odd number (3) for quorum | 1 per node |
| **MGR** (manager) | Metrics, dashboard, extra services. One active, others standby | 1 per node |
| **OSD** (object storage daemon) | One per disk; stores data and replicates it | 1+ per node |
| **Pool** | A logical bucket of storage with its own rules (copies, PGs) | e.g. `vm-pool` |
| **PG** (placement group) | Groups of objects; Ceph moves PGs, not single objects | auto-managed |
| **CRUSH** | Algorithm that decides which OSDs hold each PG, spreading copies across hosts | automatic |
| **RBD** | RADOS Block Device – virtual disks for VMs | VM disks |
| **CephFS** | Shared file system (e.g. for ISOs) | optional |

Why Ceph matters for a cloud:

- A VM's disk is **not** on one machine, so if that node dies the VM can start on another.
- **Live migration** is fast — only RAM is copied, the disk is already shared.
- Default **3 copies** (`size=3`): any one node can die with no data loss.
- Usable space ≈ **raw space ÷ 3** (e.g. 3 × 1 TB disks ≈ 1 TB usable).

## 6. How it all fits together

```
  [ Web browser ] --https:8006--> any node
                                     |
  +-----------------------  Proxmox Cluster (corosync, /etc/pve)  -----------------------+
  |   pve1                         pve2                          pve3                    |
  |   KVM VMs                      KVM VMs                       KVM VMs                 |
  |   vmbr0 (bridge)               vmbr0                         vmbr0                   |
  |   MON MGR OSD                  MON MGR OSD                   MON MGR OSD             |
  +--------------------------------  Ceph pool "vm-pool" (3 copies) ---------------------+
```

- **Compute** = KVM on each node
- **Storage** = Ceph pool spread across all nodes
- **Network** = Linux bridge `vmbr0` connects VMs to the physical LAN
- **Management** = Proxmox web UI / CLI, cluster-wide
