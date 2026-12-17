# 10 – Next steps

Ideas to make the lab more "cloud-like", roughly in order.

## 1. High Availability (HA)

VMs automatically restart on another node if their node dies (needs shared storage – Ceph ✔ – and quorum).

```bash
ha-manager add vm:100 --state started
ha-manager status
```

GUI: **Datacenter → HA → Add**. Test by powering off the node running the VM.

## 2. Backups

- Datacenter → **Backup** → Add a schedule (`vzdump`), target a storage with `backup` content.
- Better: install **Proxmox Backup Server** on another machine (deduplicated, incremental).
- Manual: `vzdump 100 --storage local --mode snapshot --compress zstd`
- Rule: **RAID/Ceph replication is not a backup.** 3-2-1: 3 copies, 2 media, 1 off-site.

## 3. Templates and cloud-init

Create VMs in seconds instead of installing an OS every time:

```bash
wget https://cloud-images.ubuntu.com/noble/current/noble-server-cloudimg-amd64.img
qm create 9000 --name ubuntu-template --memory 2048 --cores 2 --net0 virtio,bridge=vmbr0
qm importdisk 9000 noble-server-cloudimg-amd64.img vm-pool
qm set 9000 --scsihw virtio-scsi-single --scsi0 vm-pool:vm-9000-disk-0
qm set 9000 --ide2 vm-pool:cloudinit --boot order=scsi0 --serial0 socket --vga serial0
qm set 9000 --ciuser admin --sshkeys ~/.ssh/id_rsa.pub --ipconfig0 ip=dhcp --agent enabled=1
qm template 9000
qm clone 9000 110 --name web1 --full
qm resize 110 scsi0 +20G
qm start 110
```

## 4. Networking upgrades

- Second NIC + switch for Ceph traffic (10 GbE if possible).
- VLAN-aware `vmbr0` to separate lab/VM networks.
- **SDN** (Datacenter → SDN): zones/VNets, VXLAN between nodes.
- Firewall: enable at Datacenter → Firewall with rules for 22/8006 only from the LAN.
- Remote access via WireGuard/Tailscale VPN – never port-forward 8006.

## 5. Monitoring

- Built-in graphs per node/VM.
- Metric server → InfluxDB + Grafana (Datacenter → Metric Server).
- Ceph dashboard / Prometheus module.

## 6. Users and permissions (multi-tenant feel)

Datacenter → Permissions: create users/groups, **pools** (resource pools group VMs), and roles
(e.g. `PVEVMUser`) so a user only sees their own VMs.

## 7. Automation (infrastructure as code)

- Proxmox API (`pvesh`, or REST at `https://<node>:8006/api2/json`) with API tokens.
- **Terraform** (bpg/proxmox provider) to create VMs from code.
- **Ansible** to configure them.
- Later: **Kubernetes** (k3s) on VMs, or **OpenStack** to learn a full cloud platform.
