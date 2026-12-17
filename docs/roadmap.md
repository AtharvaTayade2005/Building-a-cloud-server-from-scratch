# Roadmap: AWS-lite on Proxmox

| Step | AWS service | Equivalent here | Status |
|------|-------------|-----------------|--------|
| 0 | EC2 / EBS | VMs with disks on Ceph `vmpool` | Done |
| 0b | Auto-recovery | Proxmox HA (`ha-manager add vm:101`) | To test |
| 1 | AMI | Template + cloud-init (Rocky 10 GenericCloud x86_64) | Next ([runbook 11](runbook/11-template-and-cloud-init.md)) |
| 2 | VPC / security groups | SDN VNet `192.168.100.0/24` + SNAT, Proxmox firewall | Planned |
| 3 | IAM | Users, groups, resource pools, roles (`PVEVMUser`) | Planned |
| 4 | CLI / CloudFormation | API tokens, Terraform Proxmox provider | Planned |
| 5 | Console | Self-service web portal on the Proxmox API (MERN) | Planned |
| 6 | Backup / CloudWatch | Backup jobs or Proxmox Backup Server; Prometheus + Grafana | Planned |
| 7 | S3 | Ceph RGW (object storage) | Planned |

## Immediate next steps

1. VM 101: hostname, static IP (from the admin), `qemu-guest-agent`, test `qm migrate 101 pve3 --online`.
2. Remove VM 100 if it exists.
3. Confirm the pve3/pve4 ↔ .107/.108 mapping with `pvecm status`.
4. Build the Rocky 10 template ([scripts/create-rocky-template.sh](../scripts/create-rocky-template.sh)).
5. Ask the admin the [open questions](lab-inventory.md#open-questions-for-the-admin).

## Notes on step 2 (VPC)

- Create an SDN **Simple zone** with a **VNet** `192.168.100.0/24`, gateway `192.168.100.1`, and
  **SNAT** on. VMs get private IPs and reach outside through the node's IP, so they don't use up
  admin-assigned `10.195.162.x` addresses.
- Security groups = Proxmox firewall rules per VM, or groups of rules.
