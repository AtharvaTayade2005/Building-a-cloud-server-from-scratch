# Progress log: PVMSS and PVE Panel build plan

One entry per step of "Build plan: PVMSS and PVE Panel side by side", in the order it was run.
No IPs, tokens or passwords are recorded here.

## Shared base

### Step 2.1: Check CephFS (Stage 2, "Check the shared folder"). 21 Dec 2026. **Partial: stopped**

Commands (pve1, read-only): `ceph -s`, `ceph fs status`, `pvesm status`

| Check | Expected | Result | OK? |
|-------|----------|--------|-----|
| Ceph health | `HEALTH_OK` | `HEALTH_OK` | Yes |
| Monitors | 3 in quorum | 3 daemons, quorum pve1, pve3, pve4 (leader pve1) | Yes |
| Managers | 1 active + standbys | pve3 active; standbys pve4, pve1 | Yes |
| OSDs | 3 up, 3 in | 3 up, 3 in | Yes |
| Placement groups | all `active+clean` | 97 of 97 `active+clean` (4 pools) | Yes |
| CephFS | `cephfs` active | `cephfs` active, volumes 1/1 healthy, pools `cephfs_metadata` + `cephfs_data` | Yes |
| Metadata servers (MDS) | 1 active **with standbys** | `mds: 1/1 daemons up`: only pve1, **no standby** | **No** |
| Proxmox storage | `cephfs` active | `cephfs`, `local`, `local-lvm`, `vmpool` all active | Yes |

Capacity at this point: 13 GiB used of 33 TiB raw; about 10.3 TiB available per pool (3 copies).

**Problem:** only one MDS (on pve1). If pve1 goes down, CephFS, and with it the backups and
ISOs stored there, is unavailable until pve1 is back. The VM disks on `vmpool` (RBD) are not
affected, because RBD doesn't use an MDS.

**Proposed fix (awaiting approval):** create a standby MDS on pve3 and on pve4 with
`pveceph mds create`. This adds a service and deletes nothing. Then re-run the three checks.
