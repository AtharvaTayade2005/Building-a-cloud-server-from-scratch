# Code Review 001: connect-and-vm-features

## Verdict: ITERATE

The architecture matches the plan: guard, single `submit()`, reservations, migration. There are 2 blockers, 9 majors and 9 minors. Most of them are places where the simulator and the server share the same wrong assumption.

**How each finding was checked**
- I had read-only tools and ran nothing. Test counts (281 server, 32 sim, 8 web, e2e) come from the implementation summary.
- **[code]**: every step is visible in this repo.
- **[code+PVE]**: our side is confirmed in the repo. The Proxmox side is my knowledge of its source, which I could not check here.
- **[suspicion]**: unproven.

## Fix list

### R1 [BLOCKER] Every security-group save would fail on real Proxmox [code+PVE]
- **Where:** `console/server/src/proxmox/parse.ts:67-69`; used at `console/server/src/jobs/firewall.ts:58` and `:66`. Hidden by `console/sim/src/api.ts:203-208` and `console/server/test/firewall.test.ts:26`.
- **Cause:**
  - `withFirewall()` always moves `firewall=1` to the end, and `write()` tests `withFirewall(line) === line`.
  - Proxmox re-prints network lines with the model first and the other keys sorted. `docs/PROGRESS.md:209` shows it on this cluster: `virtio=...,bridge=vmbr0,firewall=1,link_down=1`.
  - Our cards always carry `mtu=1`, so Proxmox stores `...,firewall=1,mtu=1`.
- **Failure:**
  - `write()` never returns true. For 5 minutes it deletes and re-adds all rules, then ends in `FIREWALL_FAILED`.
  - `normalise` calls the same code. So every rollback or restore of a VM that ever used a security group also ends as failed.
- **Fix:**
  - In `withFirewall`, return `net` unchanged if its parts include `firewall=1`. Otherwise drop any `firewall=` part and add `firewall=1`.
  - In the simulator's `setConfig`, store `netN` as model first, other keys sorted.
  - Change FW1 to compare parsed keys and the MAC, not `${before},firewall=1`.

### R2 [BLOCKER] A failed "Change size" lets a VM start above its owner's limit [code]
- **Where:** `console/server/src/jobs/config.ts:24-27` and `:69-70`; `console/server/src/jobs/power.ts:29-32`.
- **Failure:**
  1. Someone sets 16 cores in Proxmox. Start correctly gives `SIZE_MISMATCH`.
  2. The user presses Change size while the nightly backup holds the lock. `runTask` fails at once with `VM_LOCKED`.
  3. `syncFromConfig('all')` can still read the config and writes `cores = 16` into the row.
  4. After the backup, Start compares 16 <= 16 and starts the VM. No limit is checked.
- **Fix:**
  - A sync may only confirm or lower what was reserved: `cores: Math.min(real, row.cores)`, and the same for `memory_mb`. Update `size` only if both real values fit within the row.
  - Test: patch cores to 16, inject `configure_fail`, request size small, then Start. Expect `SIZE_MISMATCH` and a row with at most the reserved cores.
- **Disks:** this path is honest. `disk_gb` takes the real, higher figure, and nothing at start depends on it.

### R3 [MAJOR] Reboot reports "Stopped", which opens a way around the limit [code+PVE]
- **Where:** `console/server/src/jobs/actions.ts:37`; `config.ts:60-73`, `config.ts:35`; simulator `console/sim/src/api.ts:294-301`.
- **Cause:** a real reboot task ends when the guest is *off*. Proxmox's event daemon starts it again afterwards. The simulator sets `running` inside the task.
- **Failure:**
  - `realStatus` can read `stopped`, so the row says Stopped until the monitor corrects it.
  - In that window the user can request Change size from large to small, because only `row.state` is checked. On the running VM the change stays pending, and the job fails after 3 sends.
  - The sync reads the *pending* view, so the row becomes 1 vCPU while the VM still runs with the large size. The freed limit can be spent on another VM.
  - `disk_remove` also never re-checks that the VM is off.
- **Fix:**
  - After a successful reboot, poll until `running`, for up to about 60 s, then use `realStatus`.
  - In the `send` of change_size and disk_remove, throw a `JobFailure` unless `vm.status === 'stopped'`.
  - In `syncFromConfig`, read both the current and the pending config and take the larger cores and memory.
  - Simulator: finish the reboot task with the VM stopped, then start it a little later.

### R4 [MAJOR] Disk removal can be reported done while the volume still exists [code+PVE]
- **Where:** `console/server/src/jobs/disks.ts:62` and `:122`; `config.ts:35`; simulator `console/sim/src/disks.ts:31-40`.
- **Cause:** Proxmox first writes a pending delete, then frees the volume in the same request. The pending view hides the disk from that moment.
- **Failure:**
  - Freeing a large RBD volume on slow HDDs can take longer than the 30 s request timeout. The next round's `done` reads the pending view, finds nothing and reports success. The limit is released too early.
  - If Ceph then refuses ("image still has watchers"), the volume stays while the console says it is gone.
  - If Proxmox returns the error directly, the job fails, but the sync still lowers `disk_gb`.
- **Fix:**
  - `done` for disk_remove must find no use of the volid in the current config *and* in the pending one.
  - `sizesFrom` for disks must count every disk present in either view.
  - Simulator: add an injection that leaves the disk in `current` with a pending delete.
- **Wrong volume (your question 5):** I found no path that deletes another volume. The volid is saved first, only matching lines are named, `digest` is sent, and live snapshots are checked.

### R5 [MAJOR] A VM can start more open than its security group says, and the page does not show it [code]
- **Where:** `power.ts:20-34`; `config.ts:110`; `console/server/src/routes/vm-features.ts:126-135`; `console/web/src/pages/vm/Security.tsx`.
- **Failure:**
  - Snapshot, then save a security group, then roll back. The old `net0` returns without `firewall=1`.
  - If `applyFirewall` then fails (Proxmox away for 5 minutes, missing right, or R1), the VM is left `stopped`. Start checks only network and size, so it runs unfiltered.
  - A first save that fails before line 58 leaves the VM unfiltered in the same way.
  - The Security tab always shows the *wanted* rules. The next successful action clears the VM's error, so nothing says they were never applied.
- **Fix:**
  - Before start and reboot, if `row.firewall !== null`, make Proxmox match first by calling `applyFirewall`. Do not start if that fails.
  - Add `applied: boolean | null` to the `Firewall` answer, by comparing options, rules and the card flag. Show a warning when it is false.
  - Test with a snapshot taken *before* the first save. The current test (`firewall.test.ts:104`) saves first, so the snapshot already has the flag.
- **Order of steps:** apart from this, it is sound. The policy is written before old rules are deleted.

### R6 [MAJOR] Restore and rollback are killed after 3 hours, which can destroy the VM [code; timing estimated]
- **Where:** `console/server/src/jobs/run-task.ts:37-46`; `console/server/src/jobs/backups.ts:192`; `console/server/src/jobs/snapshots.ts:77`; `console/server/src/config.ts:213`.
- **Failure:**
  - At 6 MB/s, 180 minutes moves about 63 GB. The default limit is 100 GB per user.
  - A healthy restore of more data than that is stopped half way, after the old disks were replaced. The VM becomes `cleanup_failed`.
  - A stopped rollback leaves mixed disk contents and probably a lock.
- **Fix:**
  - Add a `TaskSpec` flag so restore and rollback are never stopped. Keep following the UPID until it ends.
  - Add a separate setting for the backup time limit, and document it in `.env.example` and `install.md`. Today only `CLONE_TIMEOUT_MINUTES` exists, and it is not described as covering backups.

### R7 [MAJOR] After a lost reply, a backup that is still waiting is sent again [code+PVE]
- **Where:** `run-task.ts:69-80`; `backups.ts:108-114` and `:190-199`; simulator `console/sim/src/snapshots.ts:23-26`.
- **Cause:** vzdump first waits for a node-wide lock, for up to hours while the nightly job runs. During that wait the VM has no lock and no archive exists. The simulator locks the VM immediately, so BK6 passes.
- **Failure:**
  - After 60 s the console sends a second vzdump, and possibly a third. The result is several full copies with the same note, counted as one.
  - A restore has no `done`, so after a lost reply a *finished* restore is run again. Both runs share one deadline, which leads into R6.
  - Even without a lost reply, a backup waiting behind the nightly job can hit the time limit. Meanwhile it blocks the single slow lane.
- **Fix:**
  - Before sending again, look in the node's task list for the token's own task of that type and VM number, started since `submitted_at`. If there is one, save its UPID and follow it.
  - Also use a finished task's result. The clone reconcile code already does this.
  - Simulator: take the VM lock only after a configurable wait.

### R8 [MAJOR] Graphs of a reused VM number show the previous owner's data [code+PVE]
- **Where:** `console/server/src/services/vm-live.ts:43-45`.
- **Cause:** the task list is limited to `created_at`, but the metrics are not. Proxmox keeps its graph files per VM number, and I know of nothing that removes them when a VM is deleted.
- **Failure:** Bob gets number 5000 after Alice. His "month" graph shows her CPU, network and disk activity.
- **Fix:**
  - Drop points with `at < row.created_at`.
  - Simulator: return points older than the VM. Add metrics to test IS3.

### R9 [MAJOR] An address block with host bits breaks the security group half way [code+PVE]
- **Where:** `vm-features.ts:41-48`; pattern in `Security.tsx:111`.
- **Failure:**
  - `192.168.1.5/24` and `1.2.3.4/0` pass our check. Proxmox's address parser (Net::IP) refuses them.
  - By then the policy is DROP and the old rules are deleted. The working SSH rule is gone, and every retry fails the same way.
- **Fix:**
  - Refuse blocks with host bits (400, with a hint such as "use 192.168.1.0/24"), or convert them to the network address. Treat any `/0` as null.
  - Add both cases to FW3, and make the simulator refuse them.

### R10 [MAJOR] A half-made snapshot can be marked "ready" [code+PVE]
- **Where:** `run-task.ts:49`; `console/server/src/proxmox/client.ts:512-516`.
- **Cause:** Proxmox writes the snapshot entry with `snapstate: prepare` before it makes the volumes. `listSnapshots` ignores `snapstate`, and line 49 does not check the lock.
- **Failure:** the task fails and its own clean-up fails too (Ceph trouble). The name is still listed, so the job "succeeds". The user relies on a snapshot that cannot be rolled back.
- **Fix:**
  - Return `{ name, complete }`. Creation is done only if `complete`; deletion is done only if the name is absent.
  - At line 49, accept `done` only when the VM has no lock.
  - Simulator: add this failure.

### R11 [MAJOR] A VM with backups cannot be deleted once the backup storage or right is gone [code]
- **Where:** `backups.ts:45-58` and `:97-100`; `console/server/src/jobs/delete.ts:44-53`.
- **Failure:** the admin withdraws the right on the backup storage, or removes the storage. Every Delete then ends in `MISSING_PERMISSION` or `DELETE_FAILED`, for admins too. The VM counts against its owner's limit until someone removes it in Proxmox by hand.
- **Fix:**
  - Keep the refusal for normal users.
  - Give admins an explicit "delete anyway, leave backups in storage" option that writes the existing `backup.left_behind` entry.
  - Until then, add the manual way to the table in `install.md` section 8.

### Minor

| ID | File:line | Failure | Fix |
|---|---|---|---|
| R12 [code] | `snapshots.ts:53,64`; `backups.ts:146,157` | If Proxmox does not answer at the end, a *running* VM is shown as "stopped", because the fallback is hard-coded. `before` at `snapshots.ts:32` holds the job kind, not the state | Use the row's state as the fallback, as `advanceDisk` does |
| R13 [code] | `docs/console/install.md:344` | It says to delete a half-restored VM in the console. If the marker is lost, the guard refuses that. Delete would also remove its good backups first | Say: restore it in Proxmox, or remove the VM there and then press Delete in the console |
| R14 [code] | `docs/console/install.md:128-129` | Upgrade order: "update the program" (which starts it and migrates the database) comes before preflight | Order: rights, back up, load the image, preflight with the new image, then replace the container |
| R15 [code] | `client.ts:478,524`; `services/preflight.ts:158`; `install.md:87` | Proxmox Backup Server is in the roadmap. Its archive names never match `vzdump-qemu-`. Preflight passes, each backup is made, then reported failed and its row dropped, leaving hidden protected copies | FAIL in preflight if the storage's `plugintype` is `pbs`, and say so in `install.md` |
| R16 [code] | `docs/console/testing.md:74` | A blank line splits the table, so checks 18 to 24 are not shown as a table | Remove the line |
| R17 [code] | `backups.ts:143`; `run-task.ts:41-44` | If stopping a timed-out vzdump fails, the task keeps running, but the row is deleted as "certainly not made". An uncounted protected archive appears later | Use `unknown` unless the task is seen to have ended |
| R18 [code] | `docs/console/connect.md:122-140` | No laptop upgrade steps (stop, pull, build, preflight, start) | Add them |
| R19 [suspicion] | `backups.ts:162-175` | `isWhole` compares disk *names*. If Proxmox restores the old config after freeing the old volumes, a broken VM counts as whole and can be started | After any restore that was sent and failed, mark it `cleanup_failed`, or check that the volumes exist |
| R20 [suspicion] | `backups.ts:112` | vzdump sets the note before "protected". If protecting fails, the archive is accepted as ready, but the nightly job may prune it | Require `protected` in the listing |

## Checked and sound [code]
- **Isolation:** every VM route uses `loadVmFor`. Snapshots and backups are looked up by ID *and* VM, keys by owner, and the cluster page is admin only.
- **VM 101 and foreign backups:** I found no path that reaches them. The guard, the protected list, the volid check and the note match all hold.
- **Quota races:** check and reservation are in one immediate transaction. The holes are R2, R3 and R4.
- **Lost replies:** reboot and reset are never sent twice.
- **Rollback and restore:** the marker, network, size and start-at-boot are handled as planned.
- **Migration:** the copy is made before any change, each step is one transaction, and a failure changes nothing.
- **Preflight:** empty objects, `/access`, `/storage` and propagate values 0 and 1 are handled. I found no false PASS or FAIL except R15, and secrets are redacted.
- **Docs:** no invented addresses, no command that switches the cluster firewall on, and the unproven status is stated.

## Tests that pass although the feature would break

| Test | Why it passes | Covered by |
|---|---|---|
| FW1, and "after a rollback the security group is as now" | The simulator keeps our key order; the snapshot already has the flag | R1, R5 |
| "reboots and resets" | The simulator's reboot task ends with the VM running | R3 |
| DK2 | The simulator frees volumes instantly, with no pending delete | R4 |
| BK6 | The simulator locks the VM at the request | R7 |
| SZ2 and "a failed change records what the VM really has" | Never combined | R2 |
| IS3 | Does not look at metrics | R8 |
| SN6 | A failed snapshot never leaves an entry | R10 |

## PLAN_GAP resolutions

| Gap | Decision |
|---|---|
| `TaskSpec.hidesVm`, `checked`, added `firewallOptions`, `normalise` in `config.ts` | Accept |
| `syncFromConfig` reads only the pending view | Change (R3, R4) |
| GET firewall does not run the guard | Change: it needs a guarded read for `applied` (R5) |
| Backup rights reported once; optional `Sys.Audit` as a PASS line; "disks" wording; versions not bumped | Accept |

## Acceptance criteria not met
- "No rollback, restore or reboot can start a VM ... above its owner's limits": R2, R3.
- "No simulator request ever names VM 101" and the other criteria: no violation found by reading.

**Suggested order:** R1 and R2 first, then the simulator corrections for R3, R4 and R7 so the tests fail before the fixes, then the rest. Preflight and login from the laptop do not depend on these fixes. Fix R1 to R11 before using the new VM features on the real cluster.

**Not reviewed in depth:** web pages other than `Security.tsx`, `e2e/run.mjs`, `services/users.ts`, `how-it-works.md`, and the preflight, cluster, csrf-input and secrets tests.
