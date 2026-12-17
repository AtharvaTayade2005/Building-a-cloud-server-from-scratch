# 11 – Template and cloud-init (the "AMI" step) — next

**Goal:** create new VMs in seconds from a template, the way AWS launches EC2 instances from an AMI,
instead of installing an OS from an ISO every time.

## Concepts

- **Cloud image:** a ready-installed OS disk (`.qcow2`) made for clouds. It has no installer.
- **cloud-init:** a tool inside the image that reads settings at first boot (user, password or SSH
  key, IP, hostname) from a small virtual drive that Proxmox attaches (`ide2 ... cloudinit`).
- **Template:** a read-only VM that is only ever cloned.
- **Full clone:** an independent copy of the disk. (A *linked* clone shares the base disk.)

## Steps

1. On the laptop, download **Rocky Linux 10 GenericCloud x86_64 `.qcow2`** (not aarch64).
2. Copy it to pve1:
   ```bat
   scp Rocky-10-GenericCloud-*.x86_64.qcow2 root@10.195.162.106:/root/
   ```
3. On pve1, run the script (or run its commands one by one):
   ```bash
   bash scripts/create-rocky-template.sh /root/Rocky-10-GenericCloud-<version>.x86_64.qcow2
   ```

The commands it runs:

```bash
qm create 9000 --name rocky10-template --memory 2048 --cores 2 --cpu host \
  --net0 virtio,bridge=vmbr0 --scsihw virtio-scsi-single --agent enabled=1
qm importdisk 9000 /root/<image>.qcow2 vmpool          # copy the image into Ceph as a VM disk
qm set 9000 --scsi0 vmpool:vm-9000-disk-0 --boot order=scsi0
qm set 9000 --ide2 vmpool:cloudinit --serial0 socket --vga serial0
qm template 9000
```

| Command | Meaning |
|---------|---------|
| `qm create 9000 ...` | Empty VM shell. `--cpu host` because Rocky 10 needs x86-64-v3 |
| `qm importdisk 9000 <file> vmpool` | Import the qcow2 into the Ceph pool (shows up as an unused disk) |
| `--scsi0 vmpool:vm-9000-disk-0` | Attach that disk as the boot disk |
| `--ide2 vmpool:cloudinit` | Add the cloud-init settings drive |
| `--serial0 socket --vga serial0` | Console on a serial port (cloud images expect this) |
| `qm template 9000` | Turn the VM into a template |

## Launch an "instance"

```bash
qm clone 9000 201 --name web1 --full
qm set 201 --ciuser <user> --cipassword '<password>' --ipconfig0 ip=dhcp
qm resize 201 scsi0 +20G
qm start 201
```

- Use an SSH key instead of a password: `--sshkeys /root/id.pub`.
- Static IP form: `--ipconfig0 ip=<IP-FROM-ADMIN>/24,gw=10.195.162.250` plus `--nameserver 10.200.1.11`.
- `ip=dhcp` only works if the network has DHCP (**ask the admin**).
- Never commit the real password.
