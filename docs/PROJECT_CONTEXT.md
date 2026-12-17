# Project context: Proxmox private cloud at the IIT data centre

As of 17 Dec 2026. Source of truth for anyone (human or AI) continuing this work.

## 1. Goal

Build a private cloud that works like AWS (instances, block storage, networking, users, API, self-service) on 3 lab servers provided by the professor. Proxmox VE is the hypervisor layer; the cloud layer is built on top.

## 2. Current status

| Part | Status | Detail |
| --- | --- | --- |
| Installer USB | Done | Proxmox VE ISO written with Rufus in DD image mode |
| Proxmox VE on 3 servers | Done | 9.3.1, kernel 7.0.14-30-pve |
| Management IPs | Done | 10.195.162.106 / .107 / .108 on vmbr0 |
| BMC IPs | Done | 10.195.162.116 / .117 / .118 |
| Web UI | Works | https://<server-ip>:8006 from the campus network (realm Linux PAM, user root) |
| Cluster | Done | `labcloud`: pve1, pve3, pve4 |
| Time sync | Done | pve1 = chrony time server; pve3/pve4 follow it |
| Ceph | Done | 21.2.0; osd.0 pve1, osd.1 pve3, osd.2 pve4 (10.91 TiB HDD each); HEALTH_OK |
| Pool vmpool | Done | size 3, min_size 2, added as storage |
| First VM | Done | VM 101 test-vm, Rocky Linux 10.3, kernel 6.12; hostname and IP not set yet |
| nic1 storage network | Not set (optional) | suggested 172.16.10.0/24 |
| Internet for servers | Blocked | SSH tunnel to laptop proxy only |
| VM IP range | Open | waiting for the admin |
| Cloud layer | Next | AWS-lite plan (section 11) |

## 3. Hardware

| Item | Value |
| --- | --- |
| Server model | TP12XH-L2I |
| BIOS | AMI Aptio V8.104 (2021). Keys: Del = setup, F11 = boot menu, F4 = save & exit |
| RAM | 512 GB, 2400 MT/s |
| CPU arch | x86-64 |
| Disks | Toshiba MG07ACA1 12 TB HDD (10.9 TiB), presented individually (not hardware RAID) |
| NICs | 2 x Intel igb, pinned as nic0 / nic1, plus a BMC port |
| Boot disk (sda) | sda1 BIOS boot, sda2 EFI 1 GB, sda3 LVM: pve-root 96 GB, swap 8 GB, pve-data thin pool 10.8 TiB (local-lvm) |
| Disks per node | pve1: 2 (sda + 1 data); pve3: 3 (sda + 2 data); pve4: 4 (sda + 3 data). One data disk per node is an OSD; the rest are unused |

Laptop: Samsung Galaxy Book4 Edge (Snapdragon ARM, Windows). Used for the USB, the web UI, SSH and the proxy. It cannot run the x86-64 Proxmox build. Always download **x86_64** images/ISOs for the servers.

## 4. IP plan and who decides

| Item | Value | Purpose | Decided by |
| --- | --- | --- | --- |
| Management IPs (vmbr0) | 10.195.162.106 / .107 / .108 | web UI, SSH, cluster | Admin |
| BMC IPs | 10.195.162.116 / .117 / .118 | remote power/console/health | Admin |
| Subnet | 10.195.162.0/24 | local network | Admin |
| Gateway | 10.195.162.250 | router | Admin |
| DNS | 10.200.1.11 (dnscache.iitb.ac.in), backup 8.8.8.8 | name resolution | Admin |
| IIT proxy | 10.201.23.19:80 (tp19.iitb.ac.in) | blocked from servers | Admin |
| VM IPs on vmbr0 | e.g. 10.195.162.120+ | VM addresses | Admin (still to request) |
| Storage network (nic1) | 172.16.10.1/.2/.3, /24, no gateway (suggested) | Ceph traffic | Author |
| Private VM network | 192.168.100.0/24 (suggested) | VPC-style, SNAT | Author |
| Tunnel proxy | 127.0.0.1:8899 | apt through laptop | Author |

Node-to-IP mapping: pve1 = .106 (cluster created there). pve3 and pve4 = .107/.108 (to confirm with `pvecm status`).

## 5. What was done

1. **USB**: Proxmox ISO checked with `certutil -hashfile <file>.iso SHA256`, written with Rufus (DD mode, "No" to GRUB download).
2. **BIOS/BMC**: Server Mgmt → BMC network configuration → Static, Station IP, mask 255.255.255.0, gateway .250, F4. One BMC was changed from an old .111.
3. **Install** (per server): Graphical installer; disk sda (ext4); India / Asia/Kolkata / US keyboard; root password; interface nic0; FQDN `pveN.lab.local` (bare names rejected); IP /24; gateway .250; advanced options left default (name pinning on, no bond, no VLAN).
4. **Network fix**: one server's IP changed from .106 to .108 by editing /etc/network/interfaces and /etc/hosts + `ifreload -a`; later reinstalled to fix its hostname.
5. **Web access**: 10.195.162.x is private; not reachable from mobile data. Works from the campus network.
6. **Cluster**: `pvecm create labcloud` on pve1; `pvecm add 10.195.162.106` on the others, one at a time. Node names ended up pve1, pve3, pve4 (left as is; renaming clustered nodes is risky).
7. **Internet/updates**: enterprise repos (401) disabled, No-Subscription + Ceph No-Subscription added; DNS fixed; apt forced to IPv4; direct internet and the IIT proxy both time out from the servers; final method = SSH reverse tunnel to proxy.py on the laptop.
8. **Ceph**: installed per node (No-Subscription), configured on pve1 (replicas 3/min 2). Data disks held an **old Ceph cluster** (fsid 6aac11ca-…) vs the new one (fsid 10783f8d-…); wiped with `ceph-volume lvm zap --destroy`. pve1 had no data disk, so disks were moved physically between servers. One OSD created per node.
9. **Time sync**: HEALTH_WARN clock skew (pve3 6.75 s, pve4 2.46 s, limit 0.05 s). No reachable NTP, so pve1 became the time server (`allow 10.195.162.0/24`, `local stratum 10`); pve3/pve4 use `server 10.195.162.106 iburst`. Synced to microseconds; HEALTH_OK.
10. **First VM**: ISOs uploaded from the laptop. Ubuntu attempt (VM 100) was interrupted (Reboot during installer → timeout → "Booting from Hard Disk..." with no OS). Rocky Linux 10.3 installed as VM 101: CPU type host (Rocky 10 needs x86-64-v3), Reclaim space → Delete all, then ISO removed and boot order set to scsi0 first.

## 6. Internet access method (SSH tunnel proxy)

One-time, on each server:
```bash
echo 'Acquire::http::Proxy "http://127.0.0.1:8899";' > /etc/apt/apt.conf.d/80proxy
echo 'Acquire::https::Proxy "http://127.0.0.1:8899";' >> /etc/apt/apt.conf.d/80proxy
echo 'Acquire::ForceIPv4 "true";' > /etc/apt/apt.conf.d/99force-ipv4
```
Plus Datacenter → Options → HTTP proxy = `http://127.0.0.1:8899`.

Each time downloads are needed, on the laptop (one window each, keep open):
```text
pip install proxy.py            (once)
python -m proxy --hostname 127.0.0.1 --port 8899
ssh -R 8899:127.0.0.1:8899 root@10.195.162.106
ssh -R 8899:127.0.0.1:8899 root@10.195.162.107
ssh -R 8899:127.0.0.1:8899 root@10.195.162.108
```
Test inside an SSH window: `curl -I -x http://127.0.0.1:8899 http://download.proxmox.com` → HTTP/1.1 200, then `apt update`.
Long-term: ask the admin to allow the servers to reach 10.201.23.19:80.

## 7. Command reference

### Network and basics
| Command | Purpose |
| --- | --- |
| `hostname -f`, `hostname -I` | name, IPs |
| `ip -br a`, `ip route` | interfaces, gateway |
| `ip -br link show nic1`, `ethtool nic1 \| grep "Link detected"` | link state |
| `ping -c 3 <ip>` | reachability |
| `cat /etc/network/interfaces`, `ifreload -a` | network config, apply |
| `cat /etc/hosts`, `cat /etc/resolv.conf` | hosts, DNS |
| `getent hosts download.proxmox.com` | DNS test |
| `timedatectl`, `pveversion` | time, version |
| `curl -k https://localhost:8006 \| head -5` | web UI running |

### Updates
| Command | Purpose |
| --- | --- |
| `apt update`, `apt full-upgrade -y` | updates |
| `apt-cache policy ceph` | Ceph available? |
| `ps aux \| grep -E "apt\|dpkg" \| grep -v grep` | stuck installs |
| `dpkg --configure -a` | finish interrupted install |

### BMC
| Command | Purpose |
| --- | --- |
| `ipmitool lan print 1` | BMC network settings |
| `ipmitool lan set 1 ipaddr X` | set BMC IP |

### Cluster
| Command | Purpose |
| --- | --- |
| `pvecm create labcloud`, `pvecm add 10.195.162.106` | create, join |
| `pvecm status`, `pvecm nodes` | quorum, members |
| `grep -E "name:\|ring0_addr" /etc/pve/corosync.conf` | node names and IPs |

### Disks and Ceph
| Command | Purpose |
| --- | --- |
| `lsblk -d -o NAME,SIZE,MODEL,SERIAL` | disks with serials |
| `for h in /sys/class/scsi_host/host*/scan; do echo "- - -" > $h; done` | rescan disks |
| `echo 1 > /sys/block/sdX/device/delete` | detach before pulling |
| `ceph-volume lvm list` | Ceph data on disks |
| `ceph-volume lvm zap /dev/sdX --destroy` | wipe (never sda) |
| `ln -s /etc/pve/ceph.conf /etc/ceph/ceph.conf` | fix missing link |
| `pveceph install --repository no-subscription` | install Ceph |
| `pveceph osd create /dev/sdX` | create OSD |
| `ceph -s`, `ceph osd tree`, `ceph -v` | health, layout, version |
| `ceph osd pool set vmpool size 3` / `min_size 2` | copies |

### Time (chrony)
| Command | Purpose |
| --- | --- |
| `chronyc sources`, `chronyc tracking` | sync state (`^*` = synced) |
| `chronyd -Q 'server IP iburst'` | test an NTP source |
| `systemctl restart chronyd`, `chronyc makestep` | apply, step clock |
| `journalctl -xeu chrony.service \| tail -15` | why chrony failed |
| `systemctl restart ceph-mon@<node>` | restart a monitor |

### VMs
| Command | Purpose |
| --- | --- |
| `qm list`, `qm start/stop 101`, `qm unlock 101` | basics |
| `qm migrate 101 pve3 --online` | live migration |
| `qm importdisk 9000 <file>.qcow2 vmpool` | import cloud image |
| `qm template 9000`, `qm clone 9000 201 --name web1 --full` | template, clone |
| `qm set 201 --ciuser USER --ipconfig0 ip=...` | cloud-init |
| Inside Rocky: `sudo hostnamectl set-hostname rocky-vm`, `nmcli con show`, `sudo nmcli con mod ens18 ipv4.method manual ipv4.addresses IP/24 ipv4.gateway 10.195.162.250 ipv4.dns 10.200.1.11` + `sudo nmcli con up ens18` | VM network |

## 8. Web UI map

| Task | Where |
| --- | --- |
| Network / DNS / time | node → System → Network / DNS / Time |
| Repositories, updates | node → Updates → Repositories / Refresh / Upgrade |
| Disks | node → Disks |
| Cluster | Datacenter → Cluster |
| Proxy | Datacenter → Options → HTTP proxy |
| Users, pools, tokens | Datacenter → Permissions |
| HA, Backup, SDN | Datacenter → HA / Backup / SDN |
| Ceph status, config, monitors, OSDs, pools | node → Ceph → … |
| ISO upload | node → local → ISO Images → Upload |
| VM console, hardware, options, migrate | select VM → Console / Hardware / Options; right-click → Migrate |

## 9. Problems and fixes

| Problem | Fix |
| --- | --- |
| FQDN error in installer | use pveN.lab.local |
| "Login incorrect" | username is `root` |
| Web UI timeout from phone | private network; use campus network |
| Ceph "no installation candidate" | fix DNS, repos, proxy |
| "Could not get lock" | stop running tasks; install one node at a time |
| "Temporary failure in name resolution" | working DNS (10.200.1.11 / 8.8.8.8) |
| IPv6 "Network is unreachable" | force IPv4 in apt |
| 401 enterprise repo | No-Subscription repos |
| connection timed out to internet / IIT proxy | SSH tunnel proxy |
| `ceph` conf_read_file error | link /etc/ceph/ceph.conf → /etc/pve/ceph.conf |
| old ceph-… volume groups on disks | different fsid; zap after approval |
| "No Disks unused" on pve1 | move a physical disk in |
| clock skew | chrony with pve1 as server |
| chrony won't start | typo `startum` → `stratum` |
| VM reboot timeout | reboot inside VM or Stop/Start; install guest agent |
| "Booting from Hard Disk..." stuck | install incomplete; reinstall fully |
| Installer loops after reboot | remove ISO; boot order scsi0 first |
| Rocky: not enough space | Reclaim space → Delete all |

## 10. Rules

- Never wipe or partition `sda` (Proxmox) on any node.
- Never change a clustered node's hostname or IP; never shut down two nodes at once.
- Install packages/updates one node at a time.
- Ask the admin before using any 10.195.162.x address, wiping disks or moving hardware.
- Keep passwords, tokens and BMC credentials out of the repo.

## 11. Roadmap (AWS-lite on Proxmox)

| AWS | Equivalent | Step |
| --- | --- | --- |
| EC2 / EBS | VMs on Ceph vmpool | done |
| Auto-recovery | Proxmox HA | test |
| AMI | template + cloud-init (Rocky 10 GenericCloud x86_64 .qcow2) | 1 |
| VPC / security groups | SDN VNet 192.168.100.0/24 + SNAT, firewall | 2 |
| IAM / accounts | users, groups, pools, roles (PVEVMUser) | 3 |
| CLI / CloudFormation | API tokens, Terraform Proxmox provider | 4 |
| Console | self-service web portal on the Proxmox API (MERN) | 5 |
| Backup / CloudWatch | backup jobs or PBS; Prometheus + Grafana | 6 |
| S3 | Ceph RGW | 7 |

Immediate next steps:
1. VM 101: set hostname, static IP (from admin), test `qm migrate 101 pve3 --online`; remove VM 100 if it exists.
2. Template: on laptop download Rocky 10 GenericCloud x86_64 qcow2; `scp` to pve1:/root; then
```bash
qm create 9000 --name rocky10-template --memory 2048 --cores 2 --cpu host \
  --net0 virtio,bridge=vmbr0 --scsihw virtio-scsi-single --agent enabled=1
qm importdisk 9000 /root/<image>.qcow2 vmpool
qm set 9000 --scsi0 vmpool:vm-9000-disk-0 --boot order=scsi0
qm set 9000 --ide2 vmpool:cloudinit --serial0 socket --vga serial0
qm template 9000
qm clone 9000 201 --name web1 --full
qm set 201 --ciuser atharva --cipassword 'CHANGE_ME' --ipconfig0 ip=dhcp
qm resize 201 scsi0 +20G
qm start 201
```

Open questions for the admin: VM IP range or DHCP; internet/proxy access for 10.195.162.106–108; whether nic1 is on a private switch/VLAN and which subnet; institute DNS and NTP servers; spare disks to balance OSDs.
