# Project notes

## Problem statement
(Confirmed by the author, 2026-12-22)
A lab has powerful servers, but only an administrator can safely make virtual machines on them. Students and
staff must ask and wait, or be given a Proxmox login that can harm other people's machines. This project turns
three lab servers into a small private cloud where people make and manage their own VMs in the browser, within limits.

## Features
State: "simulator" = built and tested, but never run against the real Proxmox cluster.

| Feature | Main files (under console/) | State |
|---|---|---|
| Real cluster, shared storage, first VM | docs/runbook/ (work on the servers, not code) | working on the servers |
| Login, users, roles, limits | server/src/services/auth.ts, users.ts, quota.ts | simulator |
| Launch a VM | web/src/pages/Launch.tsx, server/src/jobs/create.ts | simulator; needs a template |
| Start, stop, reboot, resize, delete | server/src/jobs/power.ts, actions.ts, config.ts, delete.ts | simulator |
| VM screen in the browser | web/src/pages/Screen.tsx, server/src/console/ | simulator |
| Disks, snapshots, backups | server/src/jobs/disks.ts, snapshots.ts, backups.ts | simulator |
| Security groups | server/src/jobs/firewall.ts | simulator; needs the cluster firewall |
| Graphs, IP address, activity | server/src/services/vm-live.ts, db/audit.ts | simulator |
| Connection check (preflight) | server/src/services/preflight.ts | simulator |
| Admin: users, templates, cluster page | server/src/routes/admin.ts, services/cluster.ts | simulator |
| Private networks (VPC), S3 storage, CLI/Terraform | docs/roadmap.md | planned |

## Covered
- Whole project, overview, and the "launch a VM" journey (2026-12-22)
- console/server/src/proxmox/guard.ts: whole file explained, not yet line by line (2026-12-22)

## Next
- File mode: console/server/src/services/access.ts (17 lines, keeps people out of each other's VMs)

## Words learned
- hypervisor: software that runs several virtual machines on one real one (here: Proxmox)
- cluster: several servers managed as one
- API: the way one program asks another to do something
- job: a long piece of work saved in the database, done step by step in the background
- polling: asking again every few seconds whether something has changed
- transaction: several database changes that all happen, or none do
- simulator: a small fake Proxmox used for testing
- guard: a check that must pass before anything dangerous is done
- pool: a named group of VMs in Proxmox; rights can be given for one pool only
- marker: the line cloud-console:<id> the console writes in a VM's description to recognise it
- branded type: a TypeScript type that ordinary values don't fit, so skipping a check is a build error
