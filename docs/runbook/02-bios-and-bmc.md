# 02 – BIOS and BMC

**Server:** TP12XH-L2I, BIOS AMI Aptio V8.104.

| Key | Action |
|-----|--------|
| **Del** | Enter BIOS setup |
| **F11** | One-time boot menu (choose the USB stick) |
| **F4** | Save & exit |

## 1. BMC static IP (in the BIOS)

The BMC is the server's remote-management chip, with its own network port
(see [concepts §7](../concepts/01-cloud-and-proxmox.md#7-bmc-baseboard-management-controller)).

Path: **Server Mgmt → BMC network configuration**

| Field | Value |
|-------|-------|
| Configuration address source | **Static** |
| Station IP address | `10.195.162.116` / `.117` / `.118` (one per server) |
| Subnet mask | `255.255.255.0` |
| Router (gateway) IP | `10.195.162.250` |

Press **F4** to save and exit.

One BMC still had an old IP (`10.195.162.111`) and was changed to its planned address.

**Why static:** the admin assigned these IPs. A BMC that moved to a new IP through DHCP couldn't
be found again when it's needed most, such as when the server is hung or powered off.

## 2. Same thing from Linux (after Proxmox is installed)

```bash
apt install ipmitool                          # if it isn't already installed
ipmitool lan print 1                          # show BMC IP, mask, gateway, MAC
ipmitool lan set 1 ipsrc static
ipmitool lan set 1 ipaddr 10.195.162.116
ipmitool lan set 1 netmask 255.255.255.0
ipmitool lan set 1 defgw ipaddr 10.195.162.250
```

`1` is the LAN channel number of the BMC.

## 3. Other BIOS settings to check

| Setting | Value | Why |
|---------|-------|-----|
| Intel VT-x / AMD-V | Enabled | Required for KVM VMs |
| VT-d / IOMMU | Enabled | Only needed for device passthrough |
| Boot | USB via F11 for the install, then the `sda` disk | |

## 4. Using the BMC later

- Browser: `https://10.195.162.116` → remote console, power control, sensors.
- CLI from another machine: `ipmitool -I lanplus -H 10.195.162.116 -U <user> -P <pass> chassis status`
- **Never commit BMC usernames or passwords.**
