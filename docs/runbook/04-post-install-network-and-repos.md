# 04 – Post-install: network, hosts, repositories, DNS, IPv4

Do this on every node, **one node at a time**.

## 1. Check the identity and network

```bash
hostname -f          # pve1.lab.local
hostname -I          # 10.195.162.106
ip -br a             # vmbr0 UP 10.195.162.106/24
ip route             # default via 10.195.162.250 dev vmbr0
ping -c 3 10.195.162.250
cat /etc/hosts       # 10.195.162.106 pve1.lab.local pve1
```

## 2. The IP change (.106 → .108) on one server

One server was installed with .106 and had to be moved to **.108**, its planned address
(pve1 keeps .106). The IP has to change in **two** places:

```bash
nano /etc/network/interfaces     # vmbr0: address 10.195.162.108/24
nano /etc/hosts                  # 10.195.162.108 pveN.lab.local pveN
ifreload -a                      # apply the network config without a reboot
ip -br a                         # check
```

| File | Why it must change |
|------|--------------------|
| `/etc/network/interfaces` | The IP the node actually uses |
| `/etc/hosts` | The IP its own hostname resolves to. Proxmox services (and later the cluster) use it |

The web UI also lets you edit both: **node → System → Network** and **node → System → Hosts**.
That server was later reinstalled anyway, to fix its hostname.

> After a node joins the cluster, **never** change its IP or hostname.

## 3. Repositories (No-Subscription)

`apt update` failed with **401 Unauthorized** on `enterprise.proxmox.com`, because the enterprise
repo needs a paid key.

Fix in the web UI: **node → Updates → Repositories**
1. Select each `enterprise` entry (PVE and Ceph) → **Disable**.
2. **Add** → **No-Subscription** (PVE).
3. **Add** → **Ceph No-Subscription** (pick the Ceph version you'll install).

Proxmox 9 stores these in deb822 format under `/etc/apt/sources.list.d/*.sources`:

```bash
ls /etc/apt/sources.list.d/
cat /etc/apt/sources.list.d/*.sources     # disabled entries show "Enabled: no"
```

## 4. DNS

The error "Temporary failure in name resolution" means no working DNS.
Set it under **node → System → DNS** (or in `/etc/resolv.conf`):

```
search lab.local
nameserver 10.200.1.11     # IIT dnscache
nameserver 8.8.8.8         # backup
```

Test it:

```bash
getent hosts download.proxmox.com     # prints an IP if DNS works
```

## 5. Force apt to use IPv4

When apt tried IPv6 it failed with "Network is unreachable", because there's no IPv6 route out:

```bash
echo 'Acquire::ForceIPv4 "true";' > /etc/apt/apt.conf.d/99force-ipv4
```

## 6. Internet still blocked → SSH tunnel

Even with working DNS and IPv4, both direct internet and the IIT proxy (`10.201.23.19:80`)
**time out** from the servers. The fix is in [05 – Internet via SSH tunnel](05-internet-via-ssh-tunnel.md).

Once the tunnel is up:

```bash
apt update
apt full-upgrade -y          # full-upgrade, not plain upgrade, on Proxmox
```

## 7. Handy checks while installing packages

```bash
ps aux | grep -E "apt|dpkg" | grep -v grep   # is another install still running? ("Could not get lock")
dpkg --configure -a                         # finish an interrupted install
apt-cache policy ceph                       # is a Ceph package available from the repos?
```
