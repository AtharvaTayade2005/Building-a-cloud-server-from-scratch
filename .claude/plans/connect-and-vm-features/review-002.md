# Code Review 002: connect-and-vm-features (commits fe5a62a to be397cf)

## Verdict: ITERATE

No blockers are left. 19 of 20 findings are closed; R16 is not. Four things should be fixed before real use:
- N1: a wrong recovery instruction for a failed restore.
- N2: the backup lane can hang for good after a node failure.
- N3: the start-at-boot gap. Your idea closes it cheaply, with three additions.
- R16: one blank line.

N4 and N5 are small.

**How I checked:** I read the code, tests and docs. I ran nothing. The test counts (server 310/310, simulator 32/32, web 8/8, e2e) are from the fix summary. Statements about real Proxmox behaviour are from my knowledge of its source, not from a server.

## R1 to R20

| ID | Status | Seen in the code |
|---|---|---|
| R1 | closed | `parse.ts:71-75` returns a line that already has the flag unchanged. The simulator sorts the keys (`sim/src/api.ts:59-62`). FW1 compares settings |
| R2 | closed | `jobs/config.ts:42-48` caps at the reserved values. The test ends in `SIZE_MISMATCH` |
| R3 | closed | `actions.ts:15-20` waits for the VM. `config.ts:75` and `disks.ts:121` refuse a running VM. The sync reads both views |
| R4 | closed | `disks.ts:127` needs the volume gone from both views. A half-done removal can be retried |
| R5 | closed for console starts | `ensureFirewall` runs in `power.ts:53` and `actions.ts:44`. `applied` and the page warning exist. Start at boot: see N3 |
| R6 | closed | `noTimeLimit` on both; `BACKUP_TIMEOUT_MINUTES` is separate. Side effect: N2 |
| R7 | closed | `run-task.ts:44-50, 89-94`. One weak spot: N4 |
| R8 | closed | `vm-live.ts:43-49` |
| R9 | closed | `vm-features.ts:41-61` |
| R10 | closed | `snapstate` becomes `complete`. A failed task counts as done only on an unlocked VM (`run-task.ts:81-85`) |
| R11 | closed | See "Asked specially" |
| R12 | closed | `snapshots.ts:34`, `backups.ts:149` |
| R13 | partly | The dangerous advice is gone, but one of the two new ways out is a dead end: N1 |
| R14 | closed | `install.md:137-147`, the order is right |
| R15 | closed | `preflight.ts:160`, `install.md:106` |
| R16 | **not closed** | `docs/console/testing.md:81` is still blank, so checks 25 to 29 (lines 82-86) fall outside the table. **Fix:** delete line 81 |
| R17 | closed | `TaskStillRunning` keeps the row as "unknown" |
| R18 | closed | `connect.md:142-161` |
| R19 | closed | `backups.ts:236-242`. The strict choice is right. The missing way back is N1 |
| R20 | closed | `backups.ts:131-133` |

## New findings

### N1 [major] The documented way out of a failed restore leads to a dead end
**Where:** `docs/console/install.md:362`; `services/vm-actions.ts:259`; `services/monitor.ts:6`

**Scenario:** A restore task fails and the VM becomes `cleanup_failed`. The admin follows the first option, "restore it in Proxmox". The VM is now healthy, but nothing in the console ever leaves `cleanup_failed`:
- The monitor only looks at `running` and `stopped`.
- Every action needs one of those two states.
- The only button left is Delete, which removes the good backups and then the repaired VM.

The second option (remove the VM in Proxmox, then press Delete) works. The code lists the archives in the activity log and leaves them in storage.

**Fix, required now (docs):** In line 362, replace "Either restore it in Proxmox ... or remove the VM ..." with: "The console cannot take this VM back. To save the data, restore a backup in Proxmox **under a new VM number**, outside the console's range and pool, with its network card checked before it is started. Then remove the broken VM in Proxmox and press Delete in the console. The backup files stay in storage and are listed in the activity log."

**Fix, better (code, may be a later task):** Let an admin press Restore on a `cleanup_failed` VM whose last job is a failed `restore`.
- Save `previousState` in the job options. If the new restore never began, finish with `cleanup_failed` again, not `realStatus()`. Otherwise a refused request would unlock a broken VM.
- Show the Backups section for that state too; `VmDetails.tsx:87` hides it now.
- Test: failed restore, admin restores again, state is `stopped`. A refused second restore stays `cleanup_failed`. The owner gets 409.

### N2 [major] A node that dies during a restore or rollback blocks backups for everyone
**Where:** `jobs/run-task.ts:64`; `jobs/wait-task.ts:81` (`retry` with an infinite deadline); `runner.ts:77` (slow lane = 1)

**Scenario:** pve4 fails while a restore runs there. Every status question returns 595, or a 5xx if the node was removed from the cluster. Both count as "try again", without end. Until the node is back:
- all users' backups, restores and rollbacks stay queued;
- the VM cannot be deleted (`VM_BUSY`);
- restarting the console resumes the same wait;
- an admin cannot stop the task, because its node is off.

If the node never returns, only editing the database helps.

**Fix:** For `noTimeLimit` tasks, give up when the task's **status** has been unreadable for 30 minutes in a row **and** `listNodes()` answers and shows that node offline or missing. Never give up while the status can be read, or while Proxmox as a whole is unreachable.
- Throw `TaskStillRunning(spec.failure, 'The server doing this is off.')` and keep `job.upid`, so `advanceRestore` ends in `cleanup_failed`.
- Make `advanceRollback` also end in `cleanup_failed` for this error, because the disks may be half rolled back.
- Test with the simulator's `node_offline` and a short limit. Also test that a short outage does not end the job.

**Docs:** Add a row to `install.md` section 8: "Backups of all users stay queued" / "A restore or rollback runs or hangs; only one runs at a time" / "Look at that task in Proxmox. Stopping it leaves that VM broken".

### N3 [minor, do it now] Start at boot can start a VM unfiltered
**Where:** `jobs/config.ts:117-133`

**Judgement:** Yes, your idea closes this cheaply. It also covers a case you did not name: today the network check throws **before** `onboot` is written. A snapshot or backup that brings back a card on another network therefore also keeps `onboot=1`, and Proxmox would start that VM after a node restart.

It is minor because it needs a failed write **and** a node restart. For the unfiltered case the cluster firewall must also be on.

**Fix:**
1. In `normalise`, right after the first `guard`, write `onboot=0` with `runTask(settingsSpec(...))`, before the network check.
2. Then the network check, then processors/sockets/memory without `onboot`, then `applyFirewall`.
3. Last, if `row.start_at_boot === 1`, write `onboot=1`.

Three additions:
- **The page must stay honest.** When `normalise` fails, put the real `onboot` from the config into `vmPatch.start_at_boot`. Otherwise the page says "On" while it is off.
- **Turning it on needs the same checks.** In `advanceStartAtBoot` with `onboot === true`, call `ensureFirewall` and `requireSafeConfig` first. Otherwise the owner can switch it back on for the unfiltered VM.
- **Tests.** Use the existing `unfiltered()` setup with start at boot on, and expect `onboot` 0 in the simulator and "Off" on the page. Repeat with a `vmbr0` card in the snapshot. A successful rollback ends with `onboot` 1.

A few seconds remain between the end of the Proxmox task and the first write, longer if the console is stopped just then. Accept that, and say it in `install.md:360`.

### N4 [minor] 60 seconds of clock difference is too tight for this cluster
**Where:** `jobs/run-task.ts:40`

**Scenario:** pve1 is its own time source without a reachable NTP server (`docs/PROJECT_CONTEXT.md:70`), and its clock was once set by hand (`docs/PROGRESS.md:380`). The laptop follows internet time. If the laptop is more than 60 s ahead, `ownTasks` filters out the task that was just started. After a lost reply a waiting vzdump is then sent again, which is R7 again.

**Fix:** Set `CLOCK_SLACK_SECONDS` to 3600. This is safe: the list saved before sending uses the same window and already excludes older tasks. Test: a lost vzdump reply with the console's clock 10 minutes ahead gives one `/vzdump` request.

### N5 [minor] After a rollback that broke off, unlocking makes the VM startable
**Where:** `docs/console/install.md:324-325`

**Scenario:** A rollback task is stopped or crashes half way. The VM is shown as stopped with an error, and only Proxmox's lock prevents a start. The admin follows "A failed task left a lock" and runs `qm unlock`. The owner presses Start on disks that are partly old and partly new.

**Fix:** Add: "If the failed task was a rollback, tell the owner to roll back to the same snapshot again before pressing Start. The disks may be half changed."

## Asked specially

- **Can the lookup follow a wrong or old task?** No case found. It needs the same type, VM number and token, and a task absent from the list saved just before sending. A task started by `root` has another user in its ID. Only one job per VM runs at a time.
- **Another node, or migration:** it asks the node the request was sent to (`job.node`), which stays right after a migration.
- **No time limit with a console restart:** the saved task ID is followed again. If the ID was lost, the task is looked up.
- **Disabling the account:** the restore or rollback finishes and never starts the VM; a later Start is refused. Delete is refused as busy until the job ends. The problem is N2.
- **Security group before start:** a VM that never had one is left alone (`firewall.ts:98`). Version 1 rights are enough, and there is a test for it.
- **Reboot wait:** sound. At most 60 s, survives a restart, never sends twice. If the guest comes back later, the monitor corrects the state.
- **R11:** a normal user cannot trigger it (`routes/vms.ts:104` gives 403, tested). It is audited twice: `vm.delete` with the admin's name and `backup.left_behind` with the files. The second is written only once the VM is gone.
- **`cleanup_failed` after a restore:** marking it is right; for the way out see N1.

## connect.md and install.md

Read end to end. Apart from N1, N3 and N5 I found no wrong or unsafe command. No step touches `sda`, VM 101, a node's name or address, or switches the cluster firewall on, and addresses are placeholders. The Windows steps and Proxmox commands are still untried on real machines, as both files say.

## Order of work

1. R16, N1 (docs part), N5, N4: a few lines each.
2. N3, then N2, each with its tests.
3. N1 (admin restore) can be a later task if the docs are corrected now.
