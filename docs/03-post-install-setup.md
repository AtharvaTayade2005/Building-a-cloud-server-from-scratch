# 03 – Post-install setup (every node)

Run these on **each** node (pve1, pve2, pve3) – from the web UI **Node → Shell**, or over SSH.

## 1. Check the basics

```bash
pveversion            # Proxmox version, e.g. pve-manager/9.x
hostname              # pve1
hostname -f           # pve1.lab.local  (FQDN must work)
hostname -I           # 192.168.1.101   (must be the static IP, not 127.0.1.1)
ip a                  # vmbr0 should have 192.168.1.101/24
ip r                  # "default via 192.168.1.1 dev vmbr0"
ping -c 3 192.168.1.1 # gateway reachable
ping -c 3 8.8.8.8     # internet reachable
ping -c 3 download.proxmox.com   # DNS works
```

## 2. Switch to the free (no-subscription) repositories

Without a subscription, the **enterprise** repository returns `401 Unauthorized` on
`apt update`. Disable it and add the **no-subscription** repository.

The easy way: web UI → **Node → Updates → Repositories** → select `enterprise` → **Disable**,
then **Add → No-Subscription**. Do the same for the Ceph enterprise repo.

### Proxmox VE 9 (Debian 13 "trixie", `.sources` format)

```bash
# Disable enterprise repos (adds "Enabled: no" to each file; check first with cat)
cat /etc/apt/sources.list.d/pve-enterprise.sources
echo "Enabled: no" >> /etc/apt/sources.list.d/pve-enterprise.sources
echo "Enabled: no" >> /etc/apt/sources.list.d/ceph.sources     # only if this file exists

# Add no-subscription repo
cat > /etc/apt/sources.list.d/proxmox.sources <<'EOF'
Types: deb
URIs: http://download.proxmox.com/debian/pve
Suites: trixie
Components: pve-no-subscription
Signed-By: /usr/share/keyrings/proxmox-archive-keyring.gpg
EOF
```

### Proxmox VE 8 (Debian 12 "bookworm", `.list` format)

```bash
# Comment out (disable) enterprise repos
sed -i 's/^deb/#deb/' /etc/apt/sources.list.d/pve-enterprise.list
sed -i 's/^deb/#deb/' /etc/apt/sources.list.d/ceph.list

# Add no-subscription repo
echo "deb http://download.proxmox.com/debian/pve bookworm pve-no-subscription" \
  > /etc/apt/sources.list.d/pve-no-subscription.list
```

| Part | Meaning |
|------|---------|
| `sed -i 's/^deb/#deb/'` | Edit the file in place: put `#` before lines starting with `deb` (comments them out) |
| `echo "..." > file` | Write that line into a new file |
| `bookworm` / `trixie` | Debian release name that Proxmox 8 / 9 is based on |
| `pve-no-subscription` | Free repo, fine for labs |

## 3. Update the system

```bash
apt update             # refresh the package lists from the repositories
apt full-upgrade -y    # install all updates (full-upgrade may add/remove packages as needed)
reboot                 # if a new kernel was installed
```

Use `apt full-upgrade` (or `apt dist-upgrade`), **not** plain `apt upgrade`, on Proxmox.

## 4. Check `/etc/hosts`

Every node must resolve its own name to its **real IP** (not `127.0.1.1`):

```bash
cat /etc/hosts
```

```
127.0.0.1       localhost.localdomain localhost
192.168.1.101   pve1.lab.local pve1
```

Optional (makes `ping pve2` work by name; Proxmox does not require it):

```
192.168.1.102   pve2.lab.local pve2
192.168.1.103   pve3.lab.local pve3
```

## 5. Check the network config

```bash
cat /etc/network/interfaces
```

See [01b-networking-and-ips.md §4](01b-networking-and-ips.md#4-linux-bridge-vmbr0--how-vms-get-on-the-network)
for a line-by-line explanation. After any change:

```bash
ifreload -a        # apply without reboot
```

### Optional: second NIC for Ceph

If a node has a second NIC (`enp4s0`) on a separate switch/subnet for Ceph:

```
auto enp4s0
iface enp4s0 inet static
        address 10.10.10.1/24      # pve2 = .2, pve3 = .3 ; no gateway on this one
        mtu 9000                   # only if the switch supports jumbo frames
```

Can also be done in the GUI: **Node → System → Network → Create/Edit**, then **Apply Configuration**.

## 6. Time synchronisation

Cluster and Ceph need clocks in sync (Ceph warns `clock skew` if > 0.05 s apart).
Proxmox uses **chrony** by default.

```bash
timedatectl                 # "System clock synchronized: yes"
chronyc tracking            # offset should be tiny
chronyc sources             # time servers in use
```

## 7. Optional quality-of-life

```bash
apt install -y htop iftop vim curl   # monitoring / editing tools
```

- Remove the subscription nag popup: not recommended (it comes back after updates); just click OK.
- **Two-factor auth**: Datacenter → Permissions → Two Factor.
- Don't expose port 8006 to the internet. Use a VPN (WireGuard/Tailscale) for remote access.
