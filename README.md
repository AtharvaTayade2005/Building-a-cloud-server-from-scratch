# Building a Cloud Server from Scratch

An internship project: building a **private, AWS-like cloud** on 3 lab servers in the
**IIT data centre**. The base is **Proxmox VE 9.3.1** with a 3-node cluster (`labcloud`) and
**Ceph** shared storage. The cloud layer (templates, VPC-style networks, users, API,
self-service portal) is built on top.

This repository records what was done, every command used, what each IP address means, and
the cloud and networking ideas behind each step.

> **Source of truth:** [docs/PROJECT_CONTEXT.md](docs/PROJECT_CONTEXT.md).
> For AI assistants: [CLAUDE.md](CLAUDE.md).

---

## Status (17 Dec 2026)

| # | Part | Status | Runbook |
|---|------|--------|---------|
| 1 | Installer USB (Rufus, DD mode) | Done | [01](docs/runbook/01-usb-installer.md) |
| 2 | BIOS + BMC static IPs (.116/.117/.118) | Done | [02](docs/runbook/02-bios-and-bmc.md) |
| 3 | Proxmox VE 9.3.1 on 3 servers | Done | [03](docs/runbook/03-proxmox-install.md) |
| 4 | Management IPs .106/.107/.108, repos, DNS, IPv4 | Done | [04](docs/runbook/04-post-install-network-and-repos.md) |
| 5 | Internet for servers via SSH tunnel proxy | Workaround | [05](docs/runbook/05-internet-via-ssh-tunnel.md) |
| 6 | Cluster `labcloud` (pve1, pve3, pve4) | Done | [06](docs/runbook/06-cluster.md) |
| 7 | Time sync (pve1 = chrony server) | Done | [07](docs/runbook/07-time-sync-chrony.md) |
| 8 | Ceph 21.2.0, 3 OSDs, HEALTH_OK | Done | [08](docs/runbook/08-ceph.md) |
| 9 | Pool `vmpool` (size 3 / min 2) as storage | Done | [09](docs/runbook/09-pool-and-storage.md) |
| 10 | First VM: VM 101 `test-vm`, Rocky Linux 10.3 | Done (no IP yet) | [10](docs/runbook/10-first-vm.md) |
| 11 | Template + cloud-init ("AMI") | Next | [11](docs/runbook/11-template-and-cloud-init.md) |
| — | nic1 storage network, VM IP range, internet access | Waiting for the admin | [Lab inventory](docs/lab-inventory.md#open-questions-for-the-admin) |

## Documentation

**Self-service console (v1, tested only against a simulator)**: users create and use their own VMs in the browser. Code in [console/](console/)
- [Design](docs/console/design.md), [how the code works](docs/console/how-it-works.md), [install guide](docs/console/install.md), [user guide](docs/console/user-guide.md), [what is and isn't tested](docs/console/testing.md)

**Concepts (the "why")**
- [What a cloud is, virtualization, Proxmox, cluster, Ceph](docs/concepts/01-cloud-and-proxmox.md)
- [Networking and every IP in this lab explained](docs/concepts/02-networking-and-ips.md)

**Runbook (the "how", in the order it was done)**: [docs/runbook/](docs/runbook/)

**Reference**
- [Lab inventory: hardware, IPs, disks, open questions](docs/lab-inventory.md)
- [Command reference: every command used](docs/command-reference.md)
- [Troubleshooting: every problem met and its fix](docs/troubleshooting.md)
- [Roadmap: AWS-lite on Proxmox](docs/roadmap.md)
- [Progress report for the professor](docs/progress-report.md)
- [Server hardware revision notes (PDF)](./Server%20Hardware%20for%20Cloud%20Infrastructure%20Revision%20Notes.pdf)

**Scripts**: [scripts/create-rocky-template.sh](scripts/create-rocky-template.sh)

## Lab at a glance

```
            Campus network / IIT core            DNS 10.200.1.11   IIT proxy 10.201.23.19:80
                         |                                    (servers can't reach the proxy yet)
               Gateway 10.195.162.250
                         |
        ------------- 10.195.162.0/24 (management LAN) -----------------------------
          |                 |                 |                  |
     pve1 .106          pve3 .107*        pve4 .108*        Laptop (Windows ARM)
     BMC  .116          BMC  .117*        BMC  .118*        web UI :8006, SSH,
     nic0 -> vmbr0      nic0 -> vmbr0     nic0 -> vmbr0     proxy.py on :8899
     chrony server      chrony client     chrony client
     MON MGR osd.0      MON MGR osd.1     MON MGR osd.2
          \_________________|_________________/
           Proxmox cluster "labcloud" + Ceph pool "vmpool" (3 copies)
                      VM 101 test-vm (Rocky Linux 10.3)

   nic1 on each node: unused for now (suggested Ceph network 172.16.10.0/24)
   * which of pve3/pve4 is .107 vs .108 is still to be confirmed with `pvecm status`
```

## Rules

- Never wipe or partition `sda` (the Proxmox boot disk) on any node.
- Never change a clustered node's hostname or IP. Never shut down two nodes at once.
- Install packages and updates on one node at a time.
- Ask the admin before using any 10.195.162.x address, wiping disks or moving hardware.
- Keep passwords, tokens and BMC credentials out of this repository.
