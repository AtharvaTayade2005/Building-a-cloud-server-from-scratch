# Progress report: Private cloud on Proxmox VE

**Date:** 17 Dec 2026  **Location:** IIT data centre, 3 lab servers

## Objective

Build a private cloud that works like AWS (instances, block storage, networking, users, API,
self-service) on 3 servers. Proxmox VE is the virtualization layer; the cloud layer is built on top.

## Completed

| Area | Result |
|------|--------|
| Installation | Proxmox VE 9.3.1 (kernel 7.0.14) installed on all 3 servers (TP12XH-L2I, 512 GB RAM each) |
| Networking | Static management IPs 10.195.162.106–108, BMC IPs .116–.118, gateway .250, IIT DNS |
| Cluster | 3-node cluster `labcloud` (pve1, pve3, pve4), quorate |
| Time sync | No external NTP reachable; pve1 serves time to the other nodes over chrony; offsets now microseconds |
| Storage | Ceph 21.2.0 with 3 × 10.9 TiB HDD OSDs, one per node; HEALTH_OK |
| Block storage | Pool `vmpool`, 3 replicas (min 2), ≈ 10.9 TiB usable; survives the loss of one server |
| Compute | First VM (Rocky Linux 10.3) running with its disk on Ceph |

## Problems solved

- Servers have no internet access: built an SSH reverse tunnel to a proxy on the laptop for package installs.
- Data disks held an old Ceph cluster: identified by fsid and wiped (with approval). One disk was
  moved so that every node has an OSD.
- Ceph clock-skew warning: set up an internal NTP server on pve1.
- Rocky Linux 10 needs x86-64-v3: used CPU type `host`.

## Next

1. VM templates with cloud-init (the equivalent of AWS AMIs).
2. Private VM networks (VPC) with Proxmox SDN and SNAT; firewall rules as security groups.
3. Users, roles and quotas (IAM); API tokens and Terraform.
4. A self-service web portal on the Proxmox API.
5. Backups, monitoring (Prometheus/Grafana), object storage (Ceph RGW).

## Needed from the admin

1. An IP range (or DHCP) for VMs.
2. Internet/proxy access for 10.195.162.106–108.
3. A subnet/VLAN for the second NIC (dedicated Ceph network).
4. The institute's NTP server.
5. Spare disks to balance storage across nodes.
