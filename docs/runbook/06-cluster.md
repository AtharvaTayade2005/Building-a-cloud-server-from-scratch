# 06 – Cluster `labcloud`

## Before

- Every node has its final hostname and IP, is updated, and can ping the others.
- Nodes that will join have **no VMs**.

## Create (on pve1, 10.195.162.106)

```bash
pvecm create labcloud
```

In the web UI: **Datacenter → Cluster → Create Cluster**.

This creates `/etc/pve/corosync.conf` and the cluster key, starts corosync, and turns `/etc/pve`
into the shared cluster file system.

## Join (on each other node, one at a time)

```bash
pvecm add 10.195.162.106        # asks for pve1's root password
```

In the web UI: on pve1 open **Datacenter → Cluster → Join Information → Copy**; then on the
joining node open **Join Cluster** → paste → enter the password.

Join **one node at a time** and wait until it shows up before adding the next.

## Verify

```bash
pvecm status                                         # Quorate: Yes, 3 nodes, 3 votes, quorum 2
pvecm nodes                                          # pve1, pve3, pve4
grep -E "name:|ring0_addr" /etc/pve/corosync.conf    # name ↔ IP (confirms which of pve3/pve4 is .107/.108)
systemctl status corosync pve-cluster
```

Key lines in `pvecm status`:

```
Name:             labcloud
Nodes:            3
Quorate:          Yes
Expected votes:   3
Total votes:      3
Quorum:           2
```

## Result and notes

- Cluster **`labcloud`** with **pve1, pve3, pve4**.
- The names aren't consecutive because of reinstalls. They were left as they are, because
  renaming a node after it has joined a cluster means removing it and joining it again (risky).
- Quorum is 2 of 3, so only **one** node may be down at a time. See
  [concepts §4](../concepts/01-cloud-and-proxmox.md#4-cluster-and-quorum).

## Rules from now on

- Never change a node's hostname or IP.
- Never shut down two nodes at once.
- Updates go on one node at a time.
