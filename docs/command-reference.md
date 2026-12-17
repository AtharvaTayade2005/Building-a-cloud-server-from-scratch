# Command reference

Every command used so far, grouped by topic, with what it does. IPs are the real lab values.

## Laptop (Windows)

| Command | Meaning |
|---------|---------|
| `certutil -hashfile <file>.iso SHA256` | Checksum of the Proxmox ISO |
| `ssh root@10.195.162.106` | Shell on pve1 |
| `pip install proxy.py` | Install the small HTTP proxy (once) |
| `python -m proxy --hostname 127.0.0.1 --port 8899` | Run the proxy on the laptop |
| `ssh -R 8899:127.0.0.1:8899 root@10.195.162.10x` | Reverse tunnel: the server's port 8899 → the laptop's proxy |
| `scp <file> root@10.195.162.106:/root/` | Copy a file (e.g. a cloud image) to pve1 |
| `https://10.195.162.10x:8006` | Proxmox web UI (campus network only) |

## Network and basics (nodes)

| Command | Meaning |
|---------|---------|
| `hostname -f`, `hostname -I` | FQDN (`pve1.lab.local`), IPs |
| `ip -br a` | Brief list of interfaces and IPs |
| `ip route` | Routing table: `default via 10.195.162.250` |
| `ip -br link show nic1` | Is nic1 UP or DOWN |
| `ethtool nic1 \| grep "Link detected"` | Is a cable/link present |
| `ping -c 3 <ip>` | Reachability |
| `cat /etc/network/interfaces` | Network config (vmbr0 on nic0) |
| `ifreload -a` | Apply network config changes |
| `cat /etc/hosts` | Hostname ↔ IP |
| `cat /etc/resolv.conf` | DNS servers |
| `getent hosts download.proxmox.com` | Test DNS resolution |
| `timedatectl` | Time, time zone, sync status |
| `pveversion` | Proxmox version (9.3.1) |
| `curl -k https://localhost:8006 \| head -5` | Is the web UI answering |

## Updates, repos and proxy

| Command | Meaning |
|---------|---------|
| `echo 'Acquire::http::Proxy "http://127.0.0.1:8899";' > /etc/apt/apt.conf.d/80proxy` | apt HTTP through the tunnel |
| `echo 'Acquire::https::Proxy "http://127.0.0.1:8899";' >> /etc/apt/apt.conf.d/80proxy` | apt HTTPS through the tunnel |
| `echo 'Acquire::ForceIPv4 "true";' > /etc/apt/apt.conf.d/99force-ipv4` | apt uses IPv4 only |
| `curl -I -x http://127.0.0.1:8899 http://download.proxmox.com` | Test the tunnel (expect `200`) |
| `apt update` | Refresh package lists |
| `apt full-upgrade -y` | Install all updates |
| `apt-cache policy ceph` | Which Ceph version is available |
| `ps aux \| grep -E "apt\|dpkg" \| grep -v grep` | Find a running/stuck install |
| `dpkg --configure -a` | Finish an interrupted install |

## BMC

| Command | Meaning |
|---------|---------|
| `ipmitool lan print 1` | BMC IP, mask, gateway, MAC |
| `ipmitool lan set 1 ipaddr 10.195.162.11x` | Set BMC IP |

## Cluster

| Command | Run on | Meaning |
|---------|--------|---------|
| `pvecm create labcloud` | pve1 | Create the cluster |
| `pvecm add 10.195.162.106` | pve3, pve4 | Join via pve1 |
| `pvecm status` | any | Quorum, votes, member IPs |
| `pvecm nodes` | any | Members |
| `grep -E "name:\|ring0_addr" /etc/pve/corosync.conf` | any | Node names and their IPs |

## Disks and Ceph

| Command | Meaning |
|---------|---------|
| `lsblk -d -o NAME,SIZE,MODEL,SERIAL` | Whole disks with serial numbers |
| `for h in /sys/class/scsi_host/host*/scan; do echo "- - -" > $h; done` | Rescan for a newly inserted disk |
| `echo 1 > /sys/block/sdX/device/delete` | Detach a disk before pulling it out |
| `ceph-volume lvm list` | Ceph OSD data on disks (shows fsid) |
| `ceph-volume lvm zap /dev/sdX --destroy` | Wipe a data disk. **Never `sda`; needs approval** |
| `ln -s /etc/pve/ceph.conf /etc/ceph/ceph.conf` | Fix a missing Ceph config link |
| `pveceph install --repository no-subscription` | Install Ceph |
| `pveceph mon create`, `pveceph mgr create` | Monitor / manager on this node |
| `pveceph osd create /dev/sdX` | Make the disk an OSD |
| `ceph -s` | Health summary |
| `ceph osd tree` | OSDs per host, up/down |
| `ceph -v` | Version (21.2.0) |
| `ceph df` | Space |
| `ceph osd pool set vmpool size 3` / `min_size 2` | Replication |
| `ceph osd set noout` / `ceph osd unset noout` | Before/after node maintenance |
| `systemctl restart ceph-mon@<node>` | Restart a monitor |

## Time (chrony)

| Command | Meaning |
|---------|---------|
| `nano /etc/chrony/chrony.conf` | pve1: `allow 10.195.162.0/24`, `local stratum 10`; others: `server 10.195.162.106 iburst` |
| `systemctl restart chronyd` | Apply |
| `chronyc makestep` | Step the clock right away |
| `chronyc sources` | Sources; `^*` = synced |
| `chronyc tracking` | Current offset |
| `chronyd -Q 'server IP iburst'` | Test an NTP source without changing the clock |
| `journalctl -xeu chrony.service \| tail -15` | Why chrony failed |

## VMs

| Command | Meaning |
|---------|---------|
| `qm list` | VMs on this node |
| `qm start 101`, `qm stop 101` | Power on / hard off |
| `qm unlock 101` | Remove a stuck lock |
| `qm migrate 101 pve3 --online` | Live migration |
| `qm destroy 100 --purge` | Delete the failed VM 100 |
| `qm importdisk 9000 <file>.qcow2 vmpool` | Import a cloud image into Ceph |
| `qm template 9000` | Make a template |
| `qm clone 9000 201 --name web1 --full` | New VM from the template |
| `qm set 201 --ciuser USER --ipconfig0 ip=...` | cloud-init settings |
| `qm resize 201 scsi0 +20G` | Grow a disk |

## Inside Rocky Linux VMs

| Command | Meaning |
|---------|---------|
| `sudo hostnamectl set-hostname rocky-vm` | Set hostname |
| `nmcli con show` | Network connections (`ens18`) |
| `sudo nmcli con mod ens18 ipv4.method manual ipv4.addresses IP/24 ipv4.gateway 10.195.162.250 ipv4.dns 10.200.1.11` | Static IP |
| `sudo nmcli con up ens18` | Apply |
| `sudo dnf install -y qemu-guest-agent && sudo systemctl enable --now qemu-guest-agent` | Guest agent |

## Web UI map

| Task | Where |
|------|-------|
| Network / DNS / time / hosts | node → System → Network / DNS / Time / Hosts |
| Repositories, updates | node → Updates → Repositories / Refresh / Upgrade |
| Disks, wipe | node → Disks |
| Cluster | Datacenter → Cluster |
| HTTP proxy | Datacenter → Options → HTTP proxy |
| Users, pools, API tokens | Datacenter → Permissions |
| HA, backup, SDN | Datacenter → HA / Backup / SDN |
| Ceph | node → Ceph → Status / Configuration / Monitor / OSD / Pools |
| ISO upload | node → local → ISO Images → Upload |
| VM console, hardware, options, migrate | select the VM → Console / Hardware / Options; right-click → Migrate |
