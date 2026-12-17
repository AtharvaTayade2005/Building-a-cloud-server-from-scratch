# CLAUDE.md

This repository documents a private, AWS-like cloud built on a 3-node Proxmox VE cluster with Ceph storage at the IIT data centre, as part of an internship.

**Read `docs/PROJECT_CONTEXT.md` before doing anything.** It holds the full history, current state, IP plan, every command used, problems and fixes, and the roadmap.

## Quick facts

- Proxmox VE 9.3.1 (Debian 13 trixie, kernel 7.0.14-30-pve), cluster `labcloud`, nodes `pve1`, `pve3`, `pve4`
- Management network 10.195.162.0/24, gateway 10.195.162.250; node IPs .106 / .107 / .108; BMC IPs .116 / .117 / .118
- pve1 = 10.195.162.106; which of pve3/pve4 is .107 vs .108 is still to be confirmed (`pvecm status`)
- Ceph 21.2.0, 3 OSDs (one 10.9 TiB HDD per node), pool `vmpool` size 3 / min 2, HEALTH_OK
- Servers have **no direct internet**; downloads go through an SSH reverse tunnel to a proxy on the laptop (127.0.0.1:8899)
- pve1 is the cluster's NTP time server (chrony); pve3 and pve4 sync from it
- First VM: VM 101 `test-vm`, Rocky Linux 10.3, no IP yet
- The author's laptop is a Samsung Galaxy Book4 Edge (ARM/Snapdragon, Windows). Images and ISOs for the servers must be **x86_64**

## How to help

- The author is an engineering student learning cloud infrastructure from the ground up: explain the *why* of each step, give exact commands, and say what output to expect.
- IPs on 10.195.162.x, institute DNS/proxy/NTP and VM IP ranges are assigned by the data centre admin. Never invent them; mark them as "ask the admin".
- Private subnets the author chooses: prefer 172.16.x.x or 192.168.x.x (IIT uses many 10.x ranges).
- Never suggest commands that wipe `sda` (Proxmox boot disk on every node). Disk-wiping commands need admin approval.
- Never change a clustered node's hostname or IP. Never shut down two nodes at once (quorum).
- Do not commit passwords, API tokens or BMC credentials.

## Repository layout (suggested)

- `docs/PROJECT_CONTEXT.md`: full context (source of truth)
- `docs/runbook/`: step-by-step procedures
- `docs/progress-report.md`: summary for the professor
- `scripts/`: helper scripts (e.g. template creation)
