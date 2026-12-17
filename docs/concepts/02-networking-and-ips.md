# Concepts 2: Networking and every IP in this lab

## 1. Basic terms

| Term | Meaning | In this lab |
|------|---------|-------------|
| **IP address** | A device's address on a network (layer 3) | `10.195.162.106` = pve1 |
| **MAC address** | The NIC's hardware address, used inside one LAN (layer 2) | each `nic0` / `nic1` |
| **Subnet** | A block of addresses that can reach each other directly, without a router | `10.195.162.0/24` |
| **Subnet mask** / **CIDR** | Which part of the IP is the network and which part is the host | `255.255.255.0` = `/24` |
| **Gateway** | The router used for any destination **outside** the subnet | `10.195.162.250` |
| **DNS** | Turns names into IPs | `10.200.1.11` (dnscache.iitb.ac.in), `8.8.8.8` |
| **DHCP** | Hands out IPs automatically | Not used for the nodes (static); unknown for VMs |
| **Static IP** | Set by hand; never changes | All node and BMC IPs |
| **Port** | A numbered service "door" on an IP | `8006` web UI, `22` SSH, `8899` my proxy |
| **Proxy** | A server that fetches web content for you | IIT proxy `10.201.23.19:80`; my laptop proxy `:8899` |
| **NAT / SNAT** | Rewrites private source IPs to another IP on the way out | planned for the `192.168.100.0/24` VM network |
| **Loopback** | `127.0.0.1` = "this machine itself" | the tunnel proxy listens there |

## 2. Reading `10.195.162.106/24`

```
10.195.162.106 / 24
\________/ \_/
 network   host      /24 = first 24 bits (3 numbers) are the network, the last number is the host
```

| Address | Meaning |
|---------|---------|
| `10.195.162.0` | Network address (the name of the subnet) |
| `10.195.162.1` – `.254` | 254 usable host addresses |
| `10.195.162.255` | Broadcast |

Usable hosts = 2^(32 − 24) − 2 = 254. The other sizes: `/23` = 510, `/22` = 1022,
`/16` = 65,534.

**Private ranges** (RFC 1918; not reachable from the internet):
`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`.

- IIT uses many `10.x` networks, so for my own private networks I pick **`172.16.x.x`** or
  **`192.168.x.x`**. That way they can't clash with an IIT range.
- `10.195.162.x` is private, which is why the web UI doesn't open from **mobile data**. It only
  works from inside the **campus network**.

## 3. Every IP in this lab and why it exists

| IP / range | What it is | Why |
|------------|-----------|-----|
| `10.195.162.0/24` | **Management subnet** | All nodes and BMCs (and later VMs) are here and reach each other directly through the switch |
| `10.195.162.250` | **Gateway** (router) | Packets for any address outside `10.195.162.x` go here (for example to DNS, the proxy, the internet). A gateway doesn't have to be `.1`; the admin chose `.250` |
| `10.195.162.106` | **pve1** management IP, on `vmbr0` | Web UI, SSH, corosync. The cluster was created here, and it's the chrony time server |
| `10.195.162.107` / `.108` | **pve3 / pve4** management IPs | Same roles (which node has which IP is still to be confirmed) |
| `10.195.162.116` / `.117` / `.118` | **BMC** IPs | Remote power, console and health of each server, even when it's off. The BMC has its own network port |
| `10.195.162.120+` (example) | **VM IPs** on `vmbr0` | VMs appear as ordinary hosts on the campus LAN. **The admin must assign these** |
| `10.200.1.11` | **IIT DNS** (dnscache.iitb.ac.in) | Resolves names like `download.proxmox.com`. It's in a different subnet, so it's reached through the gateway |
| `8.8.8.8` | Google public DNS | Backup DNS |
| `10.201.23.19:80` | **IIT web proxy** (tp19.iitb.ac.in) | The normal way to reach the internet on campus. Times out from the servers (blocked) |
| `127.0.0.1:8899` | **Tunnel proxy** on each node | The end of the SSH reverse tunnel. apt sends requests here and they come out of the laptop |
| `172.16.10.1/.2/.3` /24 | Suggested **storage network** on `nic1` | Moves Ceph traffic off the management NIC. No gateway, because it only connects the 3 nodes |
| `192.168.100.0/24` | Suggested **private VM network** (VPC) | Like an AWS VPC: VMs get private IPs and reach outside through SNAT. Doesn't use up admin IPs |
| `10.195.162.111` | Old BMC IP | One BMC used it before and was changed to the planned IP |

**Why node IPs must be static and never change:** corosync, the Ceph monitors, `/etc/hosts`
and the web UI all identify a node by its IP. If a clustered node's IP changes, the cluster and
Ceph break. That's why one server's IP was moved from .106 to .108 **before** the cluster was
created.

## 4. How a packet travels

**Laptop (on campus) → web UI**
1. The laptop wants `10.195.162.106:8006`. If the laptop isn't in `10.195.162.0/24`, it sends
   the packet to its own gateway, and campus routing delivers it to the lab subnet.
2. Inside the subnet, ARP finds pve1's MAC address and the switch delivers the frame to pve1's `nic0`.
3. `nic0` → bridge `vmbr0` → the `pveproxy` service listening on port 8006 → an HTTPS page
   (with a self-signed certificate warning, which is normal).

**pve1 → `download.proxmox.com` (what `apt update` needs)**
1. DNS: ask `10.200.1.11`. It's outside the subnet, so the request goes via `10.195.162.250`.
   This works.
2. The connection to the internet IP goes via the gateway and **times out**, because the
   firewall blocks the servers.
3. The IIT proxy `10.201.23.19:80` also **times out**.
4. Workaround: apt → `127.0.0.1:8899` → SSH reverse tunnel → laptop → proxy.py → internet.
   See [runbook 05](../runbook/05-internet-via-ssh-tunnel.md).

## 5. The Linux bridge `vmbr0` and NIC names `nic0` / `nic1`

`vmbr0` is a **virtual switch inside each node**. The node's own IP lives on the bridge, and
every VM's virtual NIC plugs into it.

```
     Campus switch (10.195.162.0/24)
              |
          [ nic0 ]              physical port, no IP of its own
              |
   +------[ vmbr0 ]----------+  node IP 10.195.162.106/24 lives here
   |          |              |
 host     VM 101 (tap101i0)   future VMs  -> each one looks like a separate machine on the LAN
```

`/etc/network/interfaces` on pve1, as created by the installer:

```
auto lo
iface lo inet loopback

iface nic0 inet manual              # physical NIC, no IP: the bridge owns it

auto vmbr0
iface vmbr0 inet static
        address 10.195.162.106/24   # node IP + subnet
        gateway 10.195.162.250      # router
        bridge-ports nic0           # the bridge's uplink is nic0
        bridge-stp off              # no spanning tree (single uplink, no loops)
        bridge-fd 0                 # no forwarding delay

iface nic1 inet manual              # second NIC, unused for now
```

**NIC name pinning:** older systems name NICs after the hardware path (`enp3s0`, `eno1`).
The Proxmox 9 installer can **pin** names to simple, stable ones (`nic0`, `nic1`), tied to each
NIC's MAC address. That way a kernel or firmware update can't rename a NIC and break the
network config. Pinning was left on during the install.

Inside VM 101 (Rocky) the virtual NIC is called `ens18`.

## 6. The SSH reverse tunnel, conceptually

```
 apt on pve1 --> 127.0.0.1:8899 (pve1) ==SSH -R tunnel==> 127.0.0.1:8899 (laptop, proxy.py) --> internet
                                         (inside the SSH connection the laptop opened)
```

- The laptop **can** reach both the servers (over SSH) and the internet.
- The servers **cannot** reach the internet.
- `ssh -R 8899:127.0.0.1:8899 root@<node>` opens port 8899 **on the server**. Anything
  connecting to it is carried back through the SSH session and delivered to
  `127.0.0.1:8899` **on the laptop**, where proxy.py fetches the real page.
- `-R` means *remote* forward: the port opens on the remote (server) side. `-L` is the opposite.
- It only works while the SSH window and proxy.py are both open.

## 7. Ports used here

| Port | Protocol | Service |
|------|----------|---------|
| 22 | TCP | SSH |
| **8006** | TCP | Proxmox web UI / API |
| 5900–5999, 3128 | TCP | VM consoles (noVNC, SPICE) |
| 5405–5412 | UDP | Corosync (cluster) |
| 3300, 6789 | TCP | Ceph MON |
| 6800–7300 | TCP | Ceph OSD / MGR |
| 123 | UDP | NTP (chrony): pve3 and pve4 ask pve1 for the time |
| 53 | UDP/TCP | DNS |
| 80 | TCP | IIT proxy, HTTP |
| 8899 | TCP | My tunnel proxy |
| 623 | UDP | IPMI (BMC) |

## 8. IPv4 vs IPv6, and why apt was forced to IPv4

Mirror names like `download.proxmox.com` resolve to both IPv4 and IPv6 addresses. The servers
have **no IPv6 route** out, so when apt tried an IPv6 address it failed with
`Network is unreachable`. `Acquire::ForceIPv4 "true";` makes apt use IPv4 only.

## 9. Separate networks (the target design)

| Network | Carries | Here |
|---------|---------|------|
| OOB / BMC | Server management | BMC IPs .116–.118 (same subnet for now) |
| Management | Web UI, SSH, corosync | `10.195.162.0/24` on `nic0` |
| Storage (Ceph) | Replication, VM disk I/O | `nic1`, suggested `172.16.10.0/24` (not set yet) |
| VM / tenant | VM traffic | `vmbr0` now; later an SDN VNet `192.168.100.0/24` |

Every Ceph write is copied to 2 other nodes. On one shared 1 GbE `nic0`, that traffic competes
with corosync heartbeats and the web UI. Moving Ceph to `nic1` is the first networking upgrade
to make.

## 10. Network checks (in debug order)

```bash
ip -br link show nic1                 # 1. link UP/DOWN
ethtool nic1 | grep "Link detected"   #    cable detected?
ip -br a                              # 2. IPs on each interface
ip route                              # 3. "default via 10.195.162.250 dev vmbr0"
ping -c 3 10.195.162.250              # 4. gateway reachable
cat /etc/resolv.conf                  # 5. DNS server configured
getent hosts download.proxmox.com     #    DNS actually resolves
curl -I -x http://127.0.0.1:8899 http://download.proxmox.com   # 6. internet through the tunnel
```
