# 01 – Installer USB

**Goal:** a bootable USB stick with the Proxmox VE installer, made on the Windows (ARM) laptop.

## 1. Download

- From <https://www.proxmox.com/en/downloads>, get the **Proxmox VE ISO Installer** (9.x).
- The servers are x86-64, and that's the only Proxmox ISO there is. The laptop being ARM doesn't
  matter, because the laptop only *writes* the ISO to the stick; it never runs it.

## 2. Verify the checksum (Windows)

```cmd
certutil -hashfile proxmox-ve_9.x-x.iso SHA256
```

Compare the output with the SHA256 on the download page. If they match, the file is complete
and unmodified. If they don't, download it again.

## 3. Write with Rufus

1. Device: the USB stick. **Everything on it will be erased.**
2. Boot selection: the Proxmox ISO.
3. Click **Start**.
4. Rufus asks to **download GRUB** files → **No**.
5. Rufus asks for the write mode → **Write in DD Image mode**.

**Why DD mode:** the Proxmox ISO is a "hybrid" image that has to be copied byte for byte.
Rufus's default ISO mode rebuilds the stick its own way, and the Proxmox installer then fails
to boot or can't find its files.

(On Linux the equivalent is `dd if=proxmox.iso of=/dev/sdX bs=4M status=progress conv=fsync`.)

## Result

One USB stick, used to install all 3 servers one after another.
