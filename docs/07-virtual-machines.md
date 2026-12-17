# 07 – Creating virtual machines

Goal: create a VM whose disk lives on the Ceph pool `vm-pool`, so it can move between nodes.

## 1. Get an installer ISO onto Proxmox

### Upload from my laptop

Node → **local** storage → **ISO Images** → **Upload** → choose the `.iso`.

### Download directly on the node (faster)

Node → **local** → **ISO Images** → **Download from URL** → paste the ISO link → *Query URL* → *Download*.

CLI:

```bash
cd /var/lib/vz/template/iso/
wget https://releases.ubuntu.com/24.04/ubuntu-24.04.3-live-server-amd64.iso
ls /var/lib/vz/template/iso/
```

`local` is **per node**: an ISO uploaded to pve1 is only on pve1 (use CephFS/NFS to share ISOs).

## 2. Create a VM in the GUI

Top right **Create VM**:

| Tab | Setting | Example | Meaning |
|-----|---------|---------|---------|
| General | Node | `pve1` | Which host runs it |
| | **VM ID** | `100` | Unique number across the cluster (100+) |
| | Name | `ubuntu-test` | |
| OS | ISO image | Ubuntu Server ISO on `local` | Installer media |
| | Guest OS type | Linux 6.x | Lets Proxmox pick good defaults |
| System | Machine | `q35` | Modern virtual chipset (PCIe) |
| | BIOS | SeaBIOS (or OVMF/UEFI) | Firmware; UEFI needs an EFI disk |
| | SCSI controller | **VirtIO SCSI single** | Fast paravirtual disk controller |
| | **Qemu Agent** | ✔ | Lets Proxmox talk to the guest (IP, clean shutdown) |
| Disks | Bus | SCSI | |
| | **Storage** | **`vm-pool`** | Disk stored in Ceph → shared |
| | Size | 32 GB | |
| | Discard | ✔ | Frees Ceph space when files are deleted in the VM |
| | IO thread | ✔ | Better disk performance |
| CPU | Sockets / Cores | 1 / 2 | 2 vCPUs |
| | Type | `host` (or `x86-64-v2-AES`) | `host` = fastest; a generic type is safer for migration between different CPUs |
| Memory | RAM | 2048 MB | |
| | Ballooning | ✔ | VM can give unused RAM back |
| Network | **Bridge** | **`vmbr0`** | Connects VM to the LAN |
| | Model | **VirtIO (paravirtualized)** | Fastest NIC |
| | VLAN tag | empty | Only if using VLANs |
| | Firewall | ✔ | Proxmox firewall per VM (only active if enabled at datacenter) |
| Confirm | Start after created | optional | |

Then select the VM → **Console** → install the OS normally.

During OS install, networking: **DHCP** (router gives an IP) or **static** `192.168.1.150/24`,
gateway `192.168.1.1`, DNS `192.168.1.1`.

## 3. Create the same VM from the CLI (`qm`)

```bash
qm create 100 \
  --name ubuntu-test \
  --ostype l26 \
  --machine q35 \
  --cores 2 --sockets 1 --cpu host \
  --memory 2048 --balloon 1024 \
  --scsihw virtio-scsi-single \
  --scsi0 vm-pool:32,discard=on,iothread=1 \
  --ide2 local:iso/ubuntu-24.04.3-live-server-amd64.iso,media=cdrom \
  --boot order='scsi0;ide2' \
  --net0 virtio,bridge=vmbr0,firewall=1 \
  --agent enabled=1

qm start 100
```

| Option | Meaning |
|--------|---------|
| `qm create 100` | New VM with ID 100 |
| `--ostype l26` | Linux 2.6+ kernel guest |
| `--cores 2 --sockets 1` | 2 vCPUs |
| `--cpu host` | Pass through the host CPU model |
| `--memory 2048 --balloon 1024` | 2 GB max, may shrink to 1 GB when idle |
| `--scsihw virtio-scsi-single` | Disk controller |
| `--scsi0 vm-pool:32,...` | Create a **32 GB** disk on storage `vm-pool` |
| `--ide2 local:iso/...,media=cdrom` | Attach the ISO as a CD-ROM |
| `--boot order=...` | Try disk first, then CD |
| `--net0 virtio,bridge=vmbr0` | VirtIO NIC on bridge vmbr0 |
| `--agent enabled=1` | Enable QEMU guest agent channel |

Config is saved in `/etc/pve/qemu-server/100.conf` (visible from every node).

The disk shows in Ceph as an RBD image:

```bash
rbd ls vm-pool          # vm-100-disk-0
rbd info vm-pool/vm-100-disk-0
```

## 4. Inside the VM after installing

```bash
sudo apt update && sudo apt install -y qemu-guest-agent
sudo systemctl enable --now qemu-guest-agent
ip a                     # the VM's own IP, e.g. 192.168.1.150
ping -c 3 192.168.1.1    # gateway
ping -c 3 google.com     # internet + DNS
```

After this the VM's IP appears in Proxmox under **VM → Summary**.
Remove the ISO: **Hardware → CD/DVD → Do not use any media**.

## 5. Day-to-day VM commands

| Command | Meaning |
|---------|---------|
| `qm list` | All VMs on this node with status |
| `qm status 100` | running / stopped |
| `qm start 100` | Power on |
| `qm shutdown 100` | Clean shutdown (ACPI / guest agent) |
| `qm stop 100` | Hard power off (like pulling the plug) |
| `qm reboot 100` | Reboot |
| `qm config 100` | Show the VM's configuration |
| `qm set 100 --memory 4096` | Change a setting |
| `qm resize 100 scsi0 +10G` | Grow the disk by 10 GB (then grow partition inside the guest) |
| `qm snapshot 100 before-update` | Take a snapshot |
| `qm rollback 100 before-update` | Return to the snapshot |
| `qm clone 100 101 --name ubuntu-2 --full` | Copy the VM |
| `qm template 100` | Turn a VM into a template |
| `qm migrate 100 pve2 --online` | **Live-migrate** to pve2 while running |
| `qm terminal 100` | Serial console (if configured) |
| `qm destroy 100 --purge` | Delete the VM and its disks |
| `pvesh get /cluster/resources --type vm` | All VMs in the whole cluster |

## 6. Live migration (the "cloud" moment)

Because the disk is on Ceph, moving a running VM only copies its RAM:

GUI: right-click VM → **Migrate** → target `pve2` → **Migrate** (mode: online).

```bash
qm migrate 100 pve2 --online
```

The VM keeps running and keeps its IP. A continuous `ping 192.168.1.150` from my laptop
drops at most one or two replies.

## 7. Containers (LXC) – briefly

```bash
pveam update                                   # refresh template list
pveam available --section system               # list templates
pveam download local debian-12-standard_12.7-1_amd64.tar.zst
pct create 200 local:vztmpl/debian-12-standard_12.7-1_amd64.tar.zst \
  --hostname ct-test --cores 1 --memory 512 \
  --rootfs vm-pool:8 --net0 name=eth0,bridge=vmbr0,ip=dhcp \
  --password
pct start 200
pct enter 200
```

(Template file names change over time – use the name shown by `pveam available`.)
