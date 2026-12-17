# 03 – Proxmox VE installation (each server)

Boot from the USB (**F11** → USB) → **Install Proxmox VE (Graphical)**.

| Screen | Value used | Meaning |
|--------|------------|---------|
| Target harddisk | **`sda`**, filesystem **ext4** | The disk Proxmox is installed on (wiped). The other disks are left empty for Ceph |
| Location | India, **Asia/Kolkata**, U.S. English keyboard | Time zone for logs and clocks |
| Password / email | root password (not stored here) / email | Login is user **`root`**, realm **Linux PAM** |
| Management interface | **`nic0`** | The NIC the bridge `vmbr0` is built on |
| Hostname (FQDN) | **`pve1.lab.local`** (`pveN.lab.local`) | Must be a full name. A bare `pve1` is **rejected** |
| IP address (CIDR) | `10.195.162.10x/24` | Static management IP assigned by the admin |
| Gateway | `10.195.162.250` | Router |
| DNS | `10.200.1.11` | IIT DNS |
| Advanced network options | Defaults: **NIC name pinning on**, no bond, no VLAN | Stable names `nic0`/`nic1` |

Remove the USB when the installer says to reboot.

## Why an FQDN (`pve1.lab.local`)

Proxmox needs a hostname plus a domain. The domain `lab.local` is internal-only. It doesn't need
to exist in IIT DNS, because each node lists its own name in `/etc/hosts`.

## Result on disk (`sda`)

| Partition | Size | Use |
|-----------|------|-----|
| `sda1` | ~1 MB | BIOS boot |
| `sda2` | 1 GB | EFI |
| `sda3` | rest | LVM: `pve-root` 96 GB, `swap` 8 GB, `pve-data` thin pool 10.8 TiB → storage `local-lvm` |

## First login

From a laptop on the **campus network** (it doesn't work over mobile data, because
`10.195.162.x` is a private range):

```
https://10.195.162.106:8006
User: root     Realm: Linux PAM standard authentication
```

Click past the certificate warning (the certificate is self-signed) and the "No valid
subscription" popup.

Check that the web UI is running from the node itself:

```bash
curl -k https://localhost:8006 | head -5      # -k = accept the self-signed certificate
```

## What happened in this lab

- The installer rejected bare hostnames until the FQDN form `pveN.lab.local` was used.
- "Login incorrect" happened when the username wasn't exactly **`root`**.
- One server was later **reinstalled** to fix its hostname (see runbook 04). That's why the
  nodes are named pve1, pve3 and pve4.
- Result: **Proxmox VE 9.3.1**, kernel **7.0.14-30-pve**, on all three.

```bash
pveversion            # pve-manager/9.3.1/...
uname -r              # 7.0.14-30-pve
```
