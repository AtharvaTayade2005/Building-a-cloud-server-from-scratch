# 07 – Time sync: pve1 as the chrony server

## The problem

After Ceph was set up, `ceph -s` showed:

```
HEALTH_WARN clock skew detected on mon.pve3, mon.pve4
```

| Node | Offset from pve1 |
|------|------------------|
| pve3 | 6.75 s |
| pve4 | 2.46 s |
| Ceph limit | **0.05 s** |

Ceph monitors use timestamps to agree on the cluster map, so their clocks must match closely.
The cluster (corosync), logs and TLS certificates also depend on correct time.

The servers can't reach any internet NTP server, so they can't sync to real time.

## The fix: one node is the time source for the others

What matters most is that the three nodes **agree with each other**. So pve1 serves its own
clock, and pve3 and pve4 follow it.

### On pve1 (server): `/etc/chrony/chrony.conf`

Add:

```
allow 10.195.162.0/24     # let hosts on the management subnet ask this node for the time
local stratum 10          # serve the local clock even with no upstream source
```

**Stratum** is the distance from a reference clock: 1 = directly attached to one, 2 = syncs from
stratum 1, and so on. `local stratum 10` means "trust my own clock, but rank it low", so a real
upstream server would be preferred if one ever becomes reachable.

### On pve3 and pve4 (clients): `/etc/chrony/chrony.conf`

Comment out the default `pool ...` line(s) and add:

```
server 10.195.162.106 iburst
```

`iburst` sends a quick burst of requests at startup, so the first sync happens in seconds.

### Apply (on each node)

```bash
systemctl restart chronyd
chronyc makestep              # jump the clock to the right time immediately (don't slew slowly)
chronyc sources               # "^*" next to 10.195.162.106 = synced to it
chronyc tracking              # "System time" offset should be microseconds
systemctl restart ceph-mon@pve3   # (if the warning stays) restart that monitor
```

Test a source before relying on it:

```bash
chronyd -Q 'server 10.195.162.106 iburst'    # one-shot query, doesn't change the clock
```

## Problem met: chrony wouldn't start

```bash
journalctl -xeu chrony.service | tail -15
```

The cause was a typo: `local startum 10` instead of **`stratum`**. After fixing it, the restart worked.

## Result

All three nodes are within microseconds of each other, and Ceph is back to **HEALTH_OK**.

Later: ask the admin for the institute's NTP server and set it as pve1's upstream
(`server <ntp-ip> iburst`), so the whole cluster gets real time.
