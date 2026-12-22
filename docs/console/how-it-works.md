# How the code works

A short tour for someone reading the code for the first time. The reasons behind the choices are in [design.md](design.md).

```text
console/
  web/      the pages in the browser (React)
  server/   the gatekeeper: users, rules, jobs, and the only part that knows the Proxmox token (Node.js, TypeScript, SQLite)
  sim/      a pretend Proxmox for tests and demos. Not in the real container
  e2e/      a robot that clicks through the real pages in a real browser
```

## Try it on your own computer

You need Node.js 22 or newer. No servers are involved.

```bash
cd console
npm ci
npm run build
node scripts/demo.mjs
```

It prints an address and the first admin password.

## Check a real connection

`server/src/preflight.ts` is a second, small program next to the server. It reads the same settings, makes the same Proxmox client
(`clientFor` in `proxmox/client.ts`) and runs the checks in `services/preflight.ts`. How to use it: [connect.md](connect.md).
`scripts/setup-local.mjs` writes its settings on a laptop.

## What happens when you press "Launch VM"

1. **Browser** (`web/src/pages/Launch.tsx`) sends the choices to `POST /api/vms`. It never sends a network or a Proxmox VM ID.
2. **Guards** (`server/src/security`): is there a valid login cookie? Did the request come from our own page?
3. **Launch** (`server/src/services/vms.ts`): in *one database transaction*, check the template and limits, and write down the new VM. SQLite lets one writer in at a time,
   so two clicks at the same moment can't both take the last slot.
4. The browser gets an answer at once and asks for news every 2 seconds.
5. **Job runner** (`server/src/jobs`) does the slow work step by step, and saves each step in the database *before* doing it. That's how it knows where to continue after a crash.

## What happens with a later action (reboot, change size, ...)

`routes/vm-features.ts` → `services/vm-actions.ts` (checks and reservation, one transaction) → a job → `jobs/actions.ts` or
`jobs/config.ts` → `jobs/run-task.ts`, which sends the change once, waits, and copes with crashes and lost replies.
Reading (address, graphs, tasks, the list of backups) goes through `services/vm-live.ts`.

| Feature | Job file | Note |
|---|---|---|
| Disks | `jobs/disks.ts` | Remembers the disk's file before asking, so only that one is ever removed |
| Snapshots, rollback | `jobs/snapshots.ts` | A rollback is followed by `normalise` (`jobs/config.ts`), which puts today's settings back |
| Security group | `jobs/firewall.ts` | Writes the whole list, reads it back, and starts over if anything got lost |
| Backups, restore | `jobs/backups.ts` | Finds a backup by the console's ID in its notes |
| Cluster page | `services/cluster.ts` | Reads only; each part may be refused on its own |

## The three pieces that keep people apart

- `services/access.ts` is the only way for a page request to get hold of a VM. It answers "not found" if it isn't yours.
- `proxmox/guard.ts` is the only way to get permission to change something in Proxmox. It checks the VM really is the console's own. The code won't even compile if someone skips it.
- `console/` handles the VM screen: a ticket that works once, and a list of open screens so they can be closed the moment access ends.

## Words

| Word | Meaning |
|---|---|
| Transaction | Several database steps that happen completely or not at all |
| UPID | Proxmox's receipt number for a long task |
| Hash | A one-way fingerprint. You can check a password against it but not turn it back |
| CSRF | Another website making your browser send requests using your login |
| WebSocket | A connection that stays open in both directions, used for the VM screen |
| Race | A bug that appears only when two things happen at almost the same moment |
