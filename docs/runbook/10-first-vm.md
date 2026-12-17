# 10 – First VM: Rocky Linux 10.3 (VM 101 `test-vm`)

## 1. Get the ISO onto the node

The servers can't download directly (no internet), so ISOs are downloaded on the laptop and
uploaded: **node → local → ISO Images → Upload**.

Download the **x86_64** ISO even though the laptop is ARM: the VM runs on the x86 servers.

`local` belongs to one node. An ISO uploaded to pve1 is only on pve1.

## 2. First attempt: Ubuntu, VM 100 (failed)

- While the installer was running, **Reboot** was clicked in Proxmox. The reboot timed out (there's
  no guest agent inside an installer), and the VM came back showing
  `Booting from Hard Disk...` with nothing after it.
- Cause: the OS install never finished, so the disk has no bootloader.
- Lesson: don't reboot from Proxmox mid-install. Reboot from inside the VM, or use Stop/Start.
- **To do:** delete VM 100 if it still exists (VM → More → Remove, or `qm destroy 100 --purge`).

## 3. VM 101: Rocky Linux 10.3

Created with **Create VM**:

| Tab | Setting | Why |
|-----|---------|-----|
| General | VM ID **101**, name **test-vm** | |
| OS | Rocky Linux 10.3 x86_64 ISO, type Linux | |
| System | Qemu Agent ✔, VirtIO SCSI single | |
| Disk | Storage **`vmpool`** | Disk on Ceph, so it can migrate |
| CPU | Type **`host`** | **Rocky 10 needs x86-64-v3.** The default virtual CPU type is older and the installer refuses to run |
| Memory / network | e.g. 2 GB+, bridge **`vmbr0`**, model VirtIO | |

In the Rocky installer:

- "Not enough space" on the disk → **Reclaim space → Delete all** → Reclaim. This clears the
  empty or leftover partitions on the *virtual* disk; it doesn't touch any server disk.
- Finish the install.

After the install the VM booted back into the installer, because the ISO was still attached
and came first in the boot order. Fix:

- **Hardware → CD/DVD Drive → Do not use any media**
- **Options → Boot Order** → **`scsi0`** first.

Result: Rocky Linux 10.3, kernel 6.12, running as VM 101. **Hostname and IP not set yet.**

## 4. Next: hostname and IP (inside the VM)

The IP must come from the admin (VM IP range is still open). Then:

```bash
sudo hostnamectl set-hostname rocky-vm
nmcli con show                                   # find the connection, usually ens18
sudo nmcli con mod ens18 ipv4.method manual \
  ipv4.addresses <IP-FROM-ADMIN>/24 \
  ipv4.gateway 10.195.162.250 \
  ipv4.dns 10.200.1.11
sudo nmcli con up ens18
ip -br a
ping -c 3 10.195.162.250
```

Rocky uses **NetworkManager** (`nmcli`) rather than `/etc/network/interfaces`.

Install the guest agent, so Proxmox can see the VM's IP and shut it down cleanly:

```bash
sudo dnf install -y qemu-guest-agent      # needs internet or a local repo
sudo systemctl enable --now qemu-guest-agent
```

## 5. Next: test live migration

```bash
qm migrate 101 pve3 --online
```

Run `ping` against the VM during the migration. With the disk on Ceph, only RAM is copied, so at
most a reply or two should drop.

## VM commands used

| Command | Meaning |
|---------|---------|
| `qm list` | VMs on this node |
| `qm start 101` / `qm stop 101` | Power on / hard power off |
| `qm unlock 101` | Clear a stuck lock (e.g. after a failed task) |
| `qm migrate 101 pve3 --online` | Live migration |
| `qm config 101` | Show the VM config |
