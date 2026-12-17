# 04 – Creating the Proxmox cluster

Goal: join pve1, pve2 and pve3 into one cluster called `lab-cluster`.

## 1. Before creating the cluster

Checklist on **every** node:

- [ ] Unique hostname and static IP ([03](03-post-install-setup.md))
- [ ] Same Proxmox version on all nodes (`pveversion`) and fully updated
- [ ] Nodes can ping each other: `ping 192.168.1.102`, `ping 192.168.1.103`
- [ ] Time in sync (`timedatectl`)
- [ ] **Nodes that will join have no VMs/containers** (a joining node's VM configs are replaced by the cluster's)
- [ ] Port UDP 5405–5412 and TCP 22/8006 open between nodes (default: yes)

## 2. Create the cluster (on pve1 only)

### GUI

**Datacenter → Cluster → Create Cluster** → name `lab-cluster` → Cluster Network link 0 = `192.168.1.101` → **Create**.

### CLI

```bash
pvecm create lab-cluster
```

| Part | Meaning |
|------|---------|
| `pvecm` | Proxmox VE cluster manager |
| `create lab-cluster` | Create a new cluster with this name (cannot be renamed later) |
| `--link0 10.10.20.1` *(optional)* | Use a dedicated corosync network address instead of the default |

What it does: generates the corosync config `/etc/pve/corosync.conf`, an auth key,
starts **corosync** and turns `/etc/pve` into the shared cluster file system.

## 3. Join the other nodes (on pve2, then pve3)

### GUI

1. On **pve1**: Datacenter → Cluster → **Join Information** → **Copy Information**.
2. On **pve2**: Datacenter → Cluster → **Join Cluster** → paste → enter **pve1's root password** → **Join**.
3. Repeat on **pve3**. Join **one node at a time**.

The browser page on the joining node may stop responding (its certificate changes). Reload it.

### CLI

```bash
# run ON the node that is joining, pointing at a node already in the cluster
pvecm add 192.168.1.101
```

| Part | Meaning |
|------|---------|
| `add 192.168.1.101` | Join the cluster that the node at this IP belongs to |
| asks for password | root password of pve1, to fetch the cluster key over SSH/API |
| `--link0 <ip>` *(optional)* | This node's address on a dedicated cluster network |

## 4. Verify

```bash
pvecm status      # cluster name, quorum info, votes
pvecm nodes       # list of members
```

Expected (`pvecm status`, shortened):

```
Cluster information
Name:             lab-cluster
Nodes:            3
Quorate:          Yes

Votequorum information
Expected votes:   3
Total votes:      3
Quorum:           2

Membership information
    Nodeid      Votes Name
0x00000001          1 192.168.1.101 (local)
0x00000002          1 192.168.1.102
0x00000003          1 192.168.1.103
```

| Field | Meaning |
|-------|---------|
| **Quorate: Yes** | Enough nodes are online to make changes |
| Expected votes 3 | 3 nodes, 1 vote each |
| Quorum 2 | Need at least 2 votes (more than half) |

Other useful checks:

```bash
systemctl status corosync pve-cluster   # both "active (running)"
corosync-cfgtool -s                     # link status of corosync rings
cat /etc/pve/corosync.conf              # cluster config (do not hand-edit casually)
ls /etc/pve/nodes/                      # pve1 pve2 pve3
journalctl -u corosync -b               # corosync logs since boot
```

In the GUI, all three nodes now appear under **Datacenter** and can be managed from any node's web UI.

## 5. Important concepts

- **Corosync** – sends heartbeats between nodes many times per second. Sensitive to
  **latency**, not bandwidth. Heavy traffic (Ceph, backups) on the same NIC can cause
  nodes to drop out; that's why bigger setups give corosync its own network/link.
- **pmxcfs (`/etc/pve`)** – a database-backed file system replicated to all nodes. VM configs
  live in `/etc/pve/qemu-server/<vmid>.conf`. If the node loses quorum, `/etc/pve` becomes **read-only**.
- **Quorum** – see [01-concepts.md §4](01-concepts.md#4-what-is-a-cluster). With 3 nodes, 1 may be down.
- **2-node cluster** – loses quorum when one node is down. Fix with a **QDevice** (a small
  third voter, e.g. a Raspberry Pi): `pvecm qdevice setup <ip>`.

## 6. Emergency: one node left and no quorum

Only in a lab, when you know the other nodes are really off:

```bash
pvecm expected 1     # tell the node it only needs 1 vote, so /etc/pve becomes writable
```

## 7. Removing a node (for reference)

```bash
# On a remaining node, after the node to remove is powered off permanently:
pvecm delnode pve3
```

Never let a removed node come back on the network with its old config; reinstall it.
