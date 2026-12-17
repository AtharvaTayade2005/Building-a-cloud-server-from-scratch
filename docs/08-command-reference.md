# 08 – Command reference

All commands from this project in one place, in the order used. Example IPs/names:
`pve1/2/3 = 192.168.1.101/102/103`, gateway `192.168.1.1`, pool `vm-pool`, VM `100`.

## Stage 1 – USB installer (on my laptop)

| Command | Meaning |
|---------|---------|
| `sha256sum proxmox-ve_*.iso` | Verify the ISO checksum (Linux) |
| `Get-FileHash <iso> -Algorithm SHA256` | Same on Windows PowerShell |
| `lsblk` | Find the USB device name |
| `sudo dd if=<iso> of=/dev/sdX bs=4M status=progress conv=fsync` | Write ISO to USB (erases it) |
| `sync` | Flush writes before unplugging |

## Stage 2 – first login

| Command / URL | Meaning |
|---------------|---------|
| `https://192.168.1.101:8006` | Proxmox web UI (user `root`, realm Linux PAM) |
| `ssh root@192.168.1.101` | Terminal on the node from my laptop |

## Stage 3 – post-install (every node)

| Command | Meaning |
|---------|---------|
| `pveversion` / `pveversion -v` | Proxmox version / all package versions |
| `hostname -f` | FQDN, must be e.g. `pve1.lab.local` |
| `hostname -I` | Node IP(s) |
| `ip a` | Interfaces and IPs |
| `ip r` | Routes; default gateway |
| `ping -c 3 <ip/name>` | Reachability test |
| `cat /etc/hosts` | Name → IP mapping |
| `cat /etc/network/interfaces` | Network config (vmbr0) |
| `ifreload -a` | Apply network config changes |
| `nano /etc/apt/sources.list.d/<file>` | Edit repo files |
| `sed -i 's/^deb/#deb/' <file>` | Comment out repo lines (PVE 8) |
| `echo "Enabled: no" >> <file>.sources` | Disable a repo (PVE 9) |
| `apt update` | Refresh package lists |
| `apt full-upgrade -y` | Install all updates |
| `reboot` | Restart the node |
| `timedatectl` / `chronyc tracking` | Time sync status |

## Stage 4 – cluster

| Command | Run on | Meaning |
|---------|--------|---------|
| `pvecm create lab-cluster` | pve1 | Create the cluster |
| `pvecm add 192.168.1.101` | pve2, pve3 | Join the cluster via pve1 |
| `pvecm status` | any | Quorum and membership |
| `pvecm nodes` | any | List nodes |
| `systemctl status corosync pve-cluster` | any | Cluster services running? |
| `corosync-cfgtool -s` | any | Corosync link status |
| `journalctl -u corosync -b` | any | Corosync logs |
| `pvecm expected 1` | lab emergency | Force quorum with one node |
| `pvecm delnode <name>` | remaining node | Remove a dead node |

## Stage 5 – Ceph

| Command | Run on | Meaning |
|---------|--------|---------|
| `lsblk`, `lsblk -f` | each | Find empty disks |
| `pveceph install --repository no-subscription` | each | Install Ceph packages |
| `pveceph init --network 192.168.1.0/24` | pve1 | Create Ceph config with public network |
| `pveceph mon create` | each | Create a monitor |
| `pveceph mgr create` | pve2, pve3 | Create standby managers |
| `ceph-volume lvm zap /dev/sdb --destroy` | where needed | Wipe an old disk |
| `wipefs -a /dev/sdb` | where needed | Remove disk signatures |
| `pveceph osd create /dev/sdb` | each | Make the disk an OSD |
| `ceph -s` / `pveceph status` | any | Cluster health |
| `ceph health detail` | any | Why it isn't HEALTH_OK |
| `ceph osd tree` | any | OSD layout and up/down |
| `ceph osd df` / `ceph df` | any | Space per OSD / per pool |
| `ceph mon stat` | any | Monitor quorum |
| `ceph osd set noout` / `unset noout` | any | Maintenance mode on/off |

## Stage 6 – pool and storage

| Command | Meaning |
|---------|---------|
| `pveceph pool create vm-pool --add_storages` | Create pool and register it as Proxmox storage |
| `pveceph pool ls` | List pools |
| `ceph osd pool ls detail` | Pool details (size, min_size, PGs) |
| `ceph osd pool autoscale-status` | PG autoscaler view |
| `pvesm status` | All Proxmox storages and whether active |
| `cat /etc/pve/storage.cfg` | Storage definitions |
| `pvesm add rbd vm-pool --pool vm-pool --content images,rootdir` | Add pool as storage manually |
| `rbd ls vm-pool` | Disk images inside the pool |

## Stage 7 – VMs

| Command | Meaning |
|---------|---------|
| `wget <iso-url>` in `/var/lib/vz/template/iso/` | Download an ISO to the node |
| `qm create 100 ...` | Create a VM (see [07](07-virtual-machines.md#3-create-the-same-vm-from-the-cli-qm)) |
| `qm start / shutdown / stop / reboot 100` | Power control |
| `qm list` / `qm config 100` | List VMs / show config |
| `qm set 100 --memory 4096` | Change settings |
| `qm resize 100 scsi0 +10G` | Grow disk |
| `qm snapshot 100 <name>` / `qm rollback 100 <name>` | Snapshots |
| `qm clone 100 101 --full` | Clone |
| `qm migrate 100 pve2 --online` | Live migration |
| `qm destroy 100 --purge` | Delete VM |
| `apt install qemu-guest-agent` (inside VM) | Guest agent |

## General Linux commands used along the way

| Command | Meaning |
|---------|---------|
| `cat <file>` | Print a file |
| `nano <file>` | Simple text editor (Ctrl+O save, Ctrl+X exit) |
| `ls -l <dir>` | List files |
| `systemctl status <service>` | Is a service running? |
| `systemctl restart <service>` | Restart a service (e.g. `pveproxy`) |
| `journalctl -xe` | Recent system logs with errors |
| `df -h` | Disk space of mounted filesystems |
| `free -h` | RAM usage |
| `htop` | Live CPU/RAM/process monitor |
| `ss -tulpn` | Listening ports |
