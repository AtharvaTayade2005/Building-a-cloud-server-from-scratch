# Code Review 003: connect-and-vm-features

## Verdict: PASS

R16 and N1 to N5 are closed. Both reported gaps are acceptable, and I found no new problem that must be fixed. Four small follow-ups are at the end.

**How I checked:** I read the changed code, tests and docs and ran nothing. The test counts (server 323/323, simulator 32/32, web 8/8, e2e) come from the fix summary. Statements marked "Proxmox source" are from my memory of its source code, not from a server.

## R16 and N1 to N5

| ID | Status | Seen in code or docs |
|---|---|---|
| R16 | closed | `docs/console/testing.md:54-86` is one unbroken table |
| N1 | closed (docs) | `docs/console/install.md:362` says the console cannot take the VM back, and to restore under a new number outside its range and pool. Restore by an admin in the console stays a later task |
| N2 | closed | `followTask`, `jobs/run-task.ts:75-103`. It keeps the task ID, sends nothing again, and the VM ends as `cleanup_failed` (`snapshots.ts:100`, `backups.ts:237`). There are tests for a dead server, a removed one, a short outage, an unreachable API and a console restart |
| N3 | closed | `jobs/config.ts:144-162`: off first, on last. Switching it on is checked (`:125-128`). The page gets the real value after a failure (`:67-80`) |
| N4 | closed | 3600 s (`run-task.ts:47`). The list saved before sending uses the same window, so older tasks stay excluded |
| N5 | closed | `install.md:325`, and the page hint says the same (`web/src/messages.ts:64`) |

## The two reported gaps

### (a) Lost reply plus a dead server: not a must-fix
**Can the owner start a VM with half-changed disks? Not without an admin's unlock.**
- Proxmox writes `lock: rollback` into the VM's settings **before** it touches the first disk, and removes it only after all disks are done (Proxmox source).
- The settings are shared by all nodes, so the lock survives the server's death.
- A start of a locked VM is refused, also at boot. An API token cannot skip the lock (Proxmox source).
- While the server is off, the VM cannot start there anyway.
- After an admin's `qm unlock`, only the instruction at `install.md:325` protects the disks. That is the same as for any failed rollback.

The restore path is already right: a request was sent, so it ends as `cleanup_failed`.

Holding the slow lane is acceptable. It needs a lost reply **and** a dead server, it ends by itself after 3 or 12 hours, and `install.md:364` explains it. See F1 for a cheap improvement.

### (b) A failed restore keeps its `onboot`: acceptable
- The new settings are written only once the archive has been unpacked (Proxmox source). After a failure the VM therefore still has its **old** settings: card on `labnet`, security group as before. This is not a way around the network isolation.
- If Proxmox starts it at boot, missing disks make the start fail. If the old disks are still whole, the old VM starts.
- `install.md:362` tells the admin to set it to No. Not writing to a half-restored VM is a sensible choice.

## Also checked

- **Can the give-up fire on a healthy cluster? No.** It needs an unreadable status **and** a successful `/nodes` answer without that server online, at every check for 30 minutes.
  - A single failed `/nodes` read resets the count, and so does one readable status or the server listed online once.
  - A server restart shorter than 30 minutes resets it. Checks are at most about 30 s apart, plus request timeouts.
  - After the laptop sleeps, the status is asked first, so a server that is back resets it.
  - One case can give up on a **running** task: the node in `PVE_API_URL` is itself cut off from the cluster for 30 minutes and sees the others as offline. That is not a healthy cluster, and the result is safe: nothing is sent again and the VM is only blocked for an admin.
- **Start at boot after a crash at any point: sound.** `normalise` always begins again from the top.

| Crash point | What happens after the restart |
|---|---|
| After the Proxmox task, before the first write | The short window documented in `install.md:360` |
| After `onboot=0`, or during size or security group | It stays off, and the steps repeat |
| After `onboot=1` was sent, before the job ended | It is switched off again (up to 60 s wait), checked, and switched on |

  The wanted value stays in the database until the job ends, so it is not lost.
- **Tokens with version 1 rights still work.** Without a security group nothing new is written. Start at boot needs only `VM.Config.Options` and `VM.Audit`, and `/nodes` needs no extra right to show who is online (Proxmox source). `firewall.test.ts:193` covers start at boot.

## New problems

None that matter in practice.

## Follow-ups (minor, not needed for this release)

- **F1. Rollback with an unknown end.** In `advanceRollback`, when `job.step === 'rollback'`, a request was sent (`submitted_at` is set, no `upid`) and the error is `PROXMOX_UNREACHABLE`, finish as `cleanup_failed`. The state would then not depend on Proxmox's lock alone.
- **F2. One sentence in `install.md:365`.** "Delete works once the VM or its server is back" can be read as advice to press Delete at once, which removes the VM's good backups first. Add: "Save the data first, as the rows above describe: Delete removes the VM's backups."
- **F3. Admin restore from "Needs an admin"** in the console, as described in review 002, N1.
- **F4. First real rollback.** Add to check 19 in `testing.md`: while the rollback runs, `qm config <id>` should show `lock: rollback`. Gap (a) relies on this. If it does not show, F1 becomes a must-fix.

All real-cluster checks in `testing.md` are still open. This PASS covers the code and docs against the simulator, not the real servers.
