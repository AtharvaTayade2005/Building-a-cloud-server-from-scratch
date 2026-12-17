# 01b – Networking and IPs explained

Everything about addresses, connections and networks used in this project.
Example values are used; see [00-lab-inventory.md](00-lab-inventory.md) for mine.

---

## 1. The basics

| Term | Meaning | Example |
|------|---------|---------|
| **IP address** | The "house address" of a device on a network (layer 3) | `192.168.1.101` |
| **MAC address** | The hardware address burned into a network card (layer 2). Used inside one LAN | `bc:24:11:aa:bb:cc` |
| **Subnet / network** | A group of addresses that can talk directly, without a router | `192.168.1.0/24` |
| **Subnet mask** | Says which part of the IP is "network" and which is "host" | `255.255.255.0` |
| **CIDR (`/24`)** | Short way to write the mask: number of network bits | `/24` = `255.255.255.0` |
| **Gateway** | The router a device sends traffic to when the destination is **outside** its subnet | `192.168.1.1` |
| **DNS** | Converts names to IPs (`download.proxmox.com` → `x.x.x.x`) | `1.1.1.1`, `8.8.8.8`, or the router |
| **DHCP** | A server (usually the router) that hands out IPs automatically | phones, laptops |
| **Static IP** | An IP set by hand that never changes | Proxmox nodes |
| **Port** | A numbered "door" on an IP for one service | `8006` = Proxmox web UI, `22` = SSH |
| **NIC** | Network interface card (the physical port) | `enp3s0`, `eno1` |
| **LAN** | Local area network – my home/lab network | |
| **NAT** | Router trick: many private IPs share one public IP to reach the internet | home router |

### Reading an IPv4 address

An IPv4 address is 4 numbers (0–255) = 32 bits:

```
192.168.1.101/24
\_______/ \_/
 network  host       /24 -> first 24 bits (3 numbers) = network, last 8 bits = host
```

So with `/24`:

| Address | Meaning |
|---------|---------|
| `192.168.1.0` | The **network address** (names the subnet, not usable by a device) |
| `192.168.1.1` – `192.168.1.254` | **Usable host addresses** (254 of them) |
| `192.168.1.255` | **Broadcast** address (send to everyone in the subnet) |

### CIDR cheat sheet

| CIDR | Mask | Usable hosts |
|------|------|--------------|
| `/8` | `255.0.0.0` | 16,777,214 |
| `/16` | `255.255.0.0` | 65,534 |
| `/22` | `255.255.252.0` | 1,022 |
| `/23` | `255.255.254.0` | 510 |
| **`/24`** | **`255.255.255.0`** | **254** |
| `/25` | `255.255.255.128` | 126 |
| `/30` | `255.255.255.252` | 2 |
| `/32` | `255.255.255.255` | 1 (a single host) |

Formula: usable hosts = 2^(32 − CIDR) − 2.

### Private IP ranges (not routed on the internet)

| Range | CIDR | Typical use |
|-------|------|-------------|
| `10.0.0.0` – `10.255.255.255` | `10.0.0.0/8` | Data centres, labs, storage networks |
| `172.16.0.0` – `172.31.255.255` | `172.16.0.0/12` | Docker, corporate |
| `192.168.0.0` – `192.168.255.255` | `192.168.0.0/16` | Home routers |

Special addresses:

| Address | Meaning |
|---------|---------|
| `127.0.0.1` | **Localhost** – "this machine itself" |
| `0.0.0.0` | "Any address" / "all interfaces" |
| `169.254.x.x` | Self-assigned when DHCP failed – a sign of a network problem |
| `8.8.8.8`, `1.1.1.1` | Public DNS servers (Google, Cloudflare) – also handy to `ping` to test internet |

---

## 2. What every IP in my lab means

| IP (example) | What it is | Why it is there |
|--------------|-----------|-----------------|
| `192.168.1.0/24` | The lab/home **subnet** | All nodes and VMs are in it, so they talk directly through the switch |
| `192.168.1.1` | **Gateway** = the router | Nodes send internet traffic (updates, ISO downloads) here |
| `192.168.1.1` / `1.1.1.1` / `8.8.8.8` | **DNS server** | Lets `apt update` resolve `download.proxmox.com` |
| `192.168.1.101` | **pve1** management IP | Web UI `https://192.168.1.101:8006`, SSH `ssh root@192.168.1.101`, cluster traffic |
| `192.168.1.102` | **pve2** management IP | Same, for node 2 |
| `192.168.1.103` | **pve3** management IP | Same, for node 3 |
| `:8006` | Port of the Proxmox **web UI** (HTTPS) | Not an IP, but always written after one |
| `10.10.10.0/24` *(if used)* | Separate **Ceph network** | Keeps heavy storage replication traffic off the management network |
| `10.10.10.1/.2/.3` *(if used)* | Ceph IPs of pve1/2/3 on a second NIC | Ceph MON/OSD traffic goes here |
| `192.168.1.150+` | **VM** IPs | Each VM gets its own IP on the same LAN through the bridge `vmbr0` |

**Why the node IPs must be static:** the cluster (corosync), Ceph monitors, `/etc/hosts`
and the web UI all remember the node by its IP. If DHCP changed it, the cluster breaks.
Choose IPs **outside the router's DHCP range** (or reserve them in the router) to avoid two
devices getting the same IP (an **IP conflict**).

**Why a gateway is needed:** `192.168.1.101` can reach `192.168.1.102` directly (same subnet).
But `download.proxmox.com` is outside the subnet, so the packet goes to the gateway, which
forwards it to the internet (with NAT).

---

## 3. How a packet travels (from my laptop to the web UI)

```
Laptop 192.168.1.20  --->  https://192.168.1.101:8006
1. Is 192.168.1.101 in my subnet (192.168.1.0/24)?  Yes -> send directly, no router.
2. ARP: "Who has 192.168.1.101?"  pve1 answers with its MAC address.
3. Switch forwards the frame to pve1's port using the MAC.
4. pve1 receives it on enp3s0 -> vmbr0 -> the pveproxy service listening on port 8006.
5. TLS (HTTPS) connection; browser warns because the certificate is self-signed (normal).
```

And from pve1 to the internet (`apt update`):

```
pve1 -> DNS (resolve download.proxmox.com) -> not in my subnet -> gateway 192.168.1.1
     -> router NATs it to the public IP -> internet -> reply comes back the same way
```

---

## 4. Linux bridge (`vmbr0`) – how VMs get on the network

Proxmox creates a **Linux bridge** called `vmbr0` during installation. A bridge is a
**virtual switch inside the node**.

```
         Physical switch
               |
          [ enp3s0 ]          <- physical NIC (no IP on it)
               |
   +--------[ vmbr0 ]--------+  <- virtual switch; node's IP 192.168.1.101 lives here
   |           |             |
 [VM 100]   [VM 101]     (host itself)
 tap100i0   tap101i0
 192.168.1.150 ...
```

- The node's IP is put on `vmbr0`, **not** on the physical NIC.
- `bridge-ports enp3s0` = the bridge's "uplink" is the physical card.
- Each VM gets a virtual NIC (`tap<vmid>i0`) plugged into `vmbr0`, so it looks like
  another computer on the same LAN and can get an IP from the router's DHCP or a static one.

Default `/etc/network/interfaces` after install:

```
auto lo
iface lo inet loopback                  # loopback = 127.0.0.1

iface enp3s0 inet manual                # physical NIC, no IP ("manual")

auto vmbr0
iface vmbr0 inet static                 # the bridge, static IP
        address 192.168.1.101/24        # node IP + subnet
        gateway 192.168.1.1             # router
        bridge-ports enp3s0             # uplink = physical NIC
        bridge-stp off                  # spanning tree off (one uplink, no loops)
        bridge-fd 0                     # forward delay 0 = no waiting at startup
```

### NIC names

Modern Linux names NICs by location, not `eth0`:

| Name | Means |
|------|-------|
| `eno1` | **O**n-board NIC 1 |
| `enp3s0` | PCI bus **3**, slot **0** |
| `ens18` | Hot-plug **s**lot 18 (common inside VMs) |
| `wlp2s0` | **W**ireless (Proxmox should not use Wi-Fi for vmbr0) |
| `lo` | Loopback |

---

## 5. Ports used by Proxmox and Ceph

| Port | Protocol | Service |
|------|----------|---------|
| 22 | TCP | SSH (remote terminal, also used between cluster nodes) |
| **8006** | TCP | **Proxmox web UI and API** (HTTPS) |
| 3128 | TCP | SPICE proxy (remote console) |
| 5900–5999 | TCP | VNC (noVNC web console) |
| 5405–5412 | UDP | **Corosync** cluster communication |
| 60000–60050 | TCP | Live migration |
| 3300, 6789 | TCP | **Ceph monitors** (v2, v1) |
| 6800–7300 | TCP | **Ceph OSDs and MGR** |
| 111 | TCP/UDP | rpcbind (NFS) |
| 53 | UDP/TCP | DNS |
| 67/68 | UDP | DHCP |

---

## 6. Separate networks (good practice)

Real clouds split traffic onto different networks (different NICs or VLANs):

| Network | Carries | Example subnet |
|---------|---------|----------------|
| Management | Web UI, SSH, API | `192.168.1.0/24` |
| Cluster (corosync) | Heartbeats; needs **low latency**, not bandwidth | `10.10.20.0/24` |
| Ceph public | VMs/nodes ↔ Ceph | `10.10.10.0/24` |
| Ceph cluster | OSD ↔ OSD replication | `10.10.11.0/24` (optional) |
| VM / tenant | VM traffic | VLANs on `vmbr0` |
| OOB / IPMI | BMC (iDRAC, iLO) | isolated |

In a small home lab, **everything on one network is fine** to learn — just slower and less
robust. A good first upgrade is a second NIC for Ceph.

## 7. VLANs, bonding, MTU (concepts for later)

- **VLAN** – splits one physical switch into many logical networks (IDs 1–4094). A
  **trunk** port carries many tagged VLANs; an **access** port carries one. In Proxmox, tick
  **VLAN aware** on `vmbr0` and set a **VLAN tag** on a VM's NIC.
- **Bond** – combines two NICs (`bond0`) for redundancy (`active-backup`) or speed (`802.3ad`/LACP).
- **MTU** – max packet size. Default 1500; storage networks often use **9000 (jumbo frames)**.
  Must match on every device in the path.

## 8. Network testing commands

| Command | What it tells me |
|---------|------------------|
| `ip a` | My interfaces and their IPs |
| `ip r` | Routing table – look for `default via 192.168.1.1` (the gateway) |
| `ip link` | Interfaces up/down, MAC addresses |
| `ping -c 4 192.168.1.1` | Can I reach the gateway? (LAN works) |
| `ping -c 4 8.8.8.8` | Can I reach the internet by IP? (routing works) |
| `ping -c 4 google.com` | Does DNS work? (name resolution works) |
| `cat /etc/resolv.conf` | Which DNS server is used |
| `cat /etc/hosts` | Local name → IP table |
| `hostname -f` / `hostname -I` | My FQDN / my IPs |
| `ss -tulpn` | Which ports are listening (e.g. `:8006`) |
| `traceroute 8.8.8.8` | Path of routers to a destination |
| `ethtool enp3s0` | Link speed (1000Mb/s etc.) and whether a cable is detected |
| `bridge link` | Which interfaces are attached to bridges |
| `ifreload -a` | Apply changes in `/etc/network/interfaces` without reboot |

Debug order: **cable/link → IP → gateway → internet by IP → DNS**.
