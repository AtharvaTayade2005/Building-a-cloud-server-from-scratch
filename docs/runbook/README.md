# Runbook

The steps, in the order they were done, with the exact commands and the reason for each.

| # | Step | Status |
|---|------|--------|
| 01 | [Installer USB](01-usb-installer.md) | Done |
| 02 | [BIOS and BMC](02-bios-and-bmc.md) | Done |
| 03 | [Proxmox install](03-proxmox-install.md) | Done |
| 04 | [Post-install: network, repos, DNS](04-post-install-network-and-repos.md) | Done |
| 05 | [Internet via SSH tunnel proxy](05-internet-via-ssh-tunnel.md) | Workaround in use |
| 06 | [Cluster `labcloud`](06-cluster.md) | Done |
| 07 | [Time sync with chrony](07-time-sync-chrony.md) | Done |
| 08 | [Ceph](08-ceph.md) | Done |
| 09 | [Pool `vmpool` and storage](09-pool-and-storage.md) | Done |
| 10 | [First VM (Rocky Linux 10.3)](10-first-vm.md) | Done, IP pending |
| 11 | [Template and cloud-init](11-template-and-cloud-init.md) | Next |

Golden rules: never touch `sda`; one node at a time; never two nodes down; ask the admin before
using any IP, wiping any disk or moving any hardware.
