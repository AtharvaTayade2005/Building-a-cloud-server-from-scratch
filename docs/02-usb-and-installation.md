# 02 – Bootable USB and Proxmox installation

Goal: install Proxmox VE on every node (pve1, pve2, pve3) with a **static IP**.

## 1. What I needed

- Proxmox VE ISO from <https://www.proxmox.com/en/downloads> (Proxmox VE ISO Installer)
- A USB stick (8 GB+). **It will be erased.**
- Each server/PC: 64-bit CPU with VT-x/AMD-V, wired Ethernet, monitor + keyboard for install
- A plan for hostnames and IPs (see [00-lab-inventory.md](00-lab-inventory.md))

## 2. Verify the download

The checksum proves the ISO is complete and genuine. Compare with the SHA256 on the download page.

```bash
# Linux / macOS
sha256sum proxmox-ve_*.iso
```

```powershell
# Windows PowerShell
Get-FileHash .\proxmox-ve_9.x-1.iso -Algorithm SHA256
```

## 3. Write the ISO to USB

| Tool | OS | Note |
|------|----|------|
| **Rufus** | Windows | When asked, choose **"Write in DD Image mode"** (ISO mode will not boot) |
| **balenaEtcher** | Windows/macOS/Linux | Simplest, just select ISO → USB → Flash |
| **`dd`** | Linux/macOS | Command below |

Linux with `dd`:

```bash
lsblk                                   # find the USB device, e.g. /dev/sdX (check size!)
sudo umount /dev/sdX*                   # unmount it if it was auto-mounted
sudo dd if=proxmox-ve_9.x-1.iso of=/dev/sdX bs=4M status=progress conv=fsync
sync                                    # make sure all data is flushed to the stick
```

| Part | Meaning |
|------|---------|
| `if=` | input file (the ISO) |
| `of=` | output file – the **whole** USB device (`/dev/sdX`, not `/dev/sdX1`) |
| `bs=4M` | copy in 4 MB blocks (faster) |
| `status=progress` | show progress |
| `conv=fsync` | write everything physically before finishing |

> Warning: `dd` to the wrong device erases that disk. Check with `lsblk` twice.

## 4. BIOS / UEFI settings on each node

Enter BIOS (usually **Del**, **F2**, **F10** or **F12** at power-on):

| Setting | Value | Why |
|---------|-------|-----|
| Intel **VT-x** / AMD **SVM (AMD-V)** | Enabled | Required for KVM VMs |
| Intel **VT-d** / AMD **IOMMU** | Enabled | Needed only for PCI passthrough (harmless to enable) |
| Boot mode | UEFI | Modern; Legacy also works |
| Secure Boot | Off (or leave on – PVE 8.1+ supports it) | Avoids boot issues |
| Boot order / Boot menu (F11/F12) | USB first | To boot the installer |
| Restore on AC power loss | Power On (optional) | Server comes back after a power cut |

## 5. Installer screens

Boot from USB → **Install Proxmox VE (Graphical)**.

| Screen | What I chose (example) | Meaning |
|--------|------------------------|---------|
| EULA | I agree | |
| **Target harddisk** | `/dev/sda` (the boot disk), filesystem `ext4` (or ZFS RAID1 if 2 boot disks) | Disk Proxmox is installed on. **Wiped.** Keep the other disk(s) empty for Ceph |
| Country / Time zone / Keyboard | India, Asia/Kolkata, U.S. English | Time zone matters for logs; clocks must agree in a cluster |
| **Password** | strong root password | Account `root`, realm **Linux PAM** at web login |
| Email | my email | Where alerts are sent |
| **Management interface** | `enp3s0` (wired NIC) | The NIC that `vmbr0` will be built on |
| **Hostname (FQDN)** | `pve1.lab.local` | Must be a full name: `<host>.<domain>`. Unique per node |
| **IP address (CIDR)** | `192.168.1.101/24` | The node's static IP + subnet |
| **Gateway** | `192.168.1.1` | Router |
| **DNS server** | `192.168.1.1` (or `1.1.1.1`) | Name resolution |
| Summary | Install | Remove USB when it says to reboot |

Repeat for **pve2** (`192.168.1.102`) and **pve3** (`192.168.1.103`) with **different hostnames and IPs**.

> The installer pre-fills the IP from DHCP. I changed it to my planned static IP.
> Hostnames cannot be changed easily after joining a cluster, so pick them carefully.

### Advanced disk options (if used)

- `hdsize` – limit how much of the disk Proxmox uses.
- `swapsize`, `maxroot`, `minfree`, `maxvz` – LVM sizes for ext4/xfs installs.
- ZFS RAID1 – mirror two boot disks (redundant boot).

## 6. After the first boot

The console shows:

```
Welcome to the Proxmox Virtual Environment. Please use your web browser to
configure this server - connect to:

  https://192.168.1.101:8006/
```

From a laptop on the same network:

1. Open `https://192.168.1.101:8006`
2. Browser warns "connection not private" → **Advanced → Proceed** (self-signed certificate, normal)
3. User `root`, Realm **Linux PAM standard authentication**, the install password
4. "No valid subscription" popup → **OK** (normal without a paid subscription)

Also test SSH:

```bash
ssh root@192.168.1.101
```

## 7. Resulting default storage

| Storage | Type | Holds |
|---------|------|-------|
| `local` | Directory `/var/lib/vz` | ISO images, container templates, backups |
| `local-lvm` | LVM-thin | VM and container disks (only on this node) |

`local-lvm` is **local** – a VM on it cannot be live-migrated without copying its disk. That is
why I added **Ceph** later.
