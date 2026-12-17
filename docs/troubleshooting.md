# Troubleshooting: every problem met so far

| # | Symptom | Cause | Fix |
|---|---------|-------|-----|
| 1 | Installer rejects the hostname | Needs an FQDN | Use `pveN.lab.local` |
| 2 | "Login incorrect" | Wrong username | User is `root`, realm Linux PAM |
| 3 | Web UI times out from a phone | `10.195.162.x` is a private campus network | Use a device on the campus network |
| 4 | A server on the wrong IP (.106 instead of .108) | Entered during install | Edit `/etc/network/interfaces` + `/etc/hosts`, `ifreload -a` (only **before** clustering) |
| 5 | `apt update`: 401 Unauthorized | Enterprise repo needs a subscription | Disable enterprise, add No-Subscription (PVE + Ceph) |
| 6 | "Temporary failure in name resolution" | No working DNS | DNS `10.200.1.11`, backup `8.8.8.8` |
| 7 | IPv6 "Network is unreachable" | No IPv6 route out | `Acquire::ForceIPv4 "true";` |
| 8 | Connection timed out to the internet and to the IIT proxy | Data-centre firewall | SSH reverse tunnel to proxy.py on the laptop ([05](runbook/05-internet-via-ssh-tunnel.md)) |
| 9 | Ceph: "no installation candidate" | Repo not reachable/added | Fix DNS, repos, proxy |
| 10 | "Could not get lock /var/lib/dpkg/lock" | Another apt/dpkg running | Wait/stop it, `dpkg --configure -a`; one node at a time |
| 11 | `ceph`: `conf_read_file` error | `/etc/ceph/ceph.conf` link missing | `ln -s /etc/pve/ceph.conf /etc/ceph/ceph.conf` |
| 12 | Old `ceph-…` volume groups on the data disks | Disks from an old Ceph cluster (fsid `6aac11ca-…` ≠ `10783f8d-…`) | `ceph-volume lvm zap /dev/sdX --destroy` after approval |
| 13 | "No Disks unused" on pve1 | pve1 had no data disk (only the boot disk) | Physically move a disk in (delete → move → rescan) |
| 14 | `HEALTH_WARN clock skew` (6.75 s / 2.46 s) | No NTP reachable; clocks drifted | pve1 as chrony server, others sync from it ([07](runbook/07-time-sync-chrony.md)) |
| 15 | chrony won't start | Typo `startum` | `stratum` |
| 16 | VM reboot times out | No guest agent; in the installer | Reboot inside the VM or Stop/Start; install `qemu-guest-agent` |
| 17 | `Booting from Hard Disk...` and nothing else | OS install not finished (VM 100) | Reinstall fully, or delete the VM |
| 18 | Installer starts again after the install | ISO still attached and first in boot order | CD/DVD → no media; boot order `scsi0` first |
| 19 | Rocky installer: not enough space | Leftover partitions on the virtual disk | Reclaim space → Delete all |
| 20 | Rocky 10 won't boot/install | Needs x86-64-v3; default vCPU type lacks it | CPU type `host` |

## General debugging order

1. **Link**: `ip -br link`, `ethtool nic0`
2. **IP**: `ip -br a`
3. **Gateway**: `ip route`, `ping 10.195.162.250`
4. **DNS**: `getent hosts download.proxmox.com`
5. **Internet**: through the tunnel, `curl -I -x http://127.0.0.1:8899 http://download.proxmox.com`
6. **Cluster**: `pvecm status`
7. **Ceph**: `ceph -s`, `ceph health detail`
8. **Logs**: `journalctl -xe`, web UI → Tasks (double-click a failed task)
