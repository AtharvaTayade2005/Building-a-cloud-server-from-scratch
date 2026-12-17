# 09 – Troubleshooting

| Problem | Likely cause | Fix |
|---------|--------------|-----|
| USB does not boot | Written in ISO mode (Rufus), wrong boot mode | Rewrite in **DD mode** / Etcher; use boot menu (F11/F12); try UEFI vs Legacy |
| Installer: "No support for KVM virtualization detected" | VT-x / AMD-V off | Enable virtualization in BIOS |
| Can't open `https://<ip>:8006` | Wrong IP/subnet, laptop on other network, typed `http` | Use `https://` and `:8006`; `ping` the node; check `ip a` on the console |
| Browser "Not secure" warning | Self-signed certificate | Normal – Advanced → Proceed |
| `apt update` → `401 Unauthorized` for enterprise.proxmox.com | Enterprise repo without subscription | Disable enterprise repos, add no-subscription ([03](03-post-install-setup.md#2-switch-to-the-free-no-subscription-repositories)) |
| `apt update` → "Temporary failure resolving" | DNS or gateway wrong | `ping 8.8.8.8` (gateway ok?) then `cat /etc/resolv.conf` (DNS) |
| No internet on node | Wrong `gateway` in `/etc/network/interfaces` | Fix it, `ifreload -a`; `ip r` must show `default via 192.168.1.1` |
| Two devices fighting over one IP | Static IP inside router's DHCP range | Move node IP outside DHCP range or reserve it in router |
| Join cluster fails | Joining node has VMs, hostname/IP mismatch, versions differ, time off | Empty node, fix `/etc/hosts`, update all nodes, check `timedatectl` |
| Cluster "not quorate", `/etc/pve` read-only | Too many nodes down / network to them broken | Bring nodes back; check `pvecm status`; lab-only: `pvecm expected 1` |
| Nodes randomly drop out of cluster | Corosync latency – network saturated (Ceph/backup on same link) | Separate network/link for corosync or Ceph |
| Ceph OSD create: disk not listed | Disk has partitions/LVM or is the boot disk | Wipe it: GUI Disks → Wipe Disk, or `ceph-volume lvm zap /dev/sdX --destroy` |
| `HEALTH_WARN clock skew detected` | Node clocks differ | `systemctl restart chrony`, check `chronyc sources` |
| `HEALTH_WARN ... pgs degraded / undersized` | An OSD/node is down | Bring it back; wait for `active+clean` |
| `HEALTH_WARN 1 pool(s) have no replicas configured` | size=1 | `pveceph pool set <pool> --size 3 --min_size 2` |
| `HEALTH_WARN mons are allowing insecure global_id reclaim` | Older clients setting | `ceph config set mon auth_allow_insecure_global_id_reclaim false` |
| Ceph `nearfull` / `full` | Pool too full | Delete data, add OSDs; keep usage < 80% |
| VM won't start: "KVM virtualisation configured, but not available" | VT-x off, or Proxmox itself is in a VM without nested virt | Enable in BIOS / enable nested virtualisation |
| VM has no network | Wrong bridge, no DHCP, firewall | NIC on `vmbr0`; check IP inside VM; temporarily disable VM firewall |
| VM IP not shown in Summary | No guest agent | Install & start `qemu-guest-agent`, tick "QEMU Guest Agent" in Options |
| Migration fails: "can't migrate local disk" | Disk on `local-lvm` | Move disk to `vm-pool` (VM → Hardware → Disk Action → Move Storage) |
| Migration fails with CPU errors | CPU type `host` and nodes have different CPUs | Use a generic CPU type like `x86-64-v2-AES` |

## Where to look for logs

```bash
journalctl -xe                       # recent errors
journalctl -u pve-cluster -u corosync -b
journalctl -u pveproxy -b            # web UI
cat /var/log/ceph/ceph.log           # Ceph cluster log
ceph health detail
tail -f /var/log/syslog              # if present
```

Web UI: **Datacenter → Tasks** (bottom panel) – each failed task has a log; double-click it.
