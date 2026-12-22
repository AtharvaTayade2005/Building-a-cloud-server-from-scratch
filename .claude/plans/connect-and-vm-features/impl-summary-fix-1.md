# Implementation Summary: fixes for review 001 (R1 to R20, U1, U2)

Tested against the simulator only. Nothing was run against real servers. Not pushed.

## Red, then green

Each test below was run and seen to fail before the server change, with the simulator already corrected. All pass now.

| Finding | What changed | Tests that failed before |
|---|---|---|
| R1 | `withFirewall` leaves a line that already has `firewall=1`; the simulator prints model first, other keys sorted | FW1 (now compares settings and MAC), both FW2, FW4, "keeps comments here...", "after a rollback..." (7 failed) |
| R2 | A sync only confirms or lowers reserved processors and memory | "R2 a failed change never raises what the VM may start with" |
| R3 | Reboot waits up to 60 s for the VM to run; change size and disk removal refuse a running VM; sync reads both config views; the simulator's reboot task ends with the VM off | "reboots and resets", "PW3 ...", "a console killed while a reboot task runs...", "R3 waits for the guest...", "R3 a VM that in fact runs gets no new size", "R3 ... keeps its disk", "R3 counts the larger..." |
| R4 | Disk removal is done only when neither view uses the volume; disks in either view are counted; a removal left half done can be tried again; "can't lock file" is waited out | "R4 a volume that is slow to free...", "R4 a volume Proxmox refuses to free..." |
| R5 | A saved security group is applied before start and reboot; `applied` in the firewall answer, with a warning on the page | "R5 ... is not started, and the page says so", "R5 starting applies...", "R5 a reboot applies..." |
| R6 | Restores and rollbacks have no time limit; new `BACKUP_TIMEOUT_MINUTES` (720) | "R6 a restore is never stopped...", "R6 a rollback is never stopped...", "R6 backups have their own time limit" |
| R7 | Lost replies for vzdump, restore and rollback are looked up in the token's own tasks and followed | "R7 a lost reply while vzdump still waits...", "R7 a console killed before it saved the task ID...", "R7 a restore that finished..." |
| R8 | Graph points from before the VM (and one step after) are dropped | "IS3 ..." (now checks graphs) |
| R9 | Blocks with host bits get a 400 that names the block to use; any `/0` means anywhere | "FW3 ...", "R9 says which block to use..." |
| R10 | Snapshots report `complete`; a failed task counts as done only on an unlocked VM | "R10 a half-made snapshot...", "R10 a failed removal that leaves the VM locked..." |
| R11 | Admin-only `leaveBackups` on delete, with a checkbox; a removed storage fails at once | "R11 ... backup right is gone", "R11 ... backup storage is gone" |
| R12 | The fallback state is the VM's own state | "R12 ..." in `backups` and in `snapshots` |
| R13, R14, R18 | `install.md` and `connect.md` corrected | docs only |
| R15 | Preflight fails a Proxmox Backup Server storage | "R15 fails a Proxmox Backup Server..." |
| R16 | Blank line removed from the table in `testing.md` | docs only |
| R17 | A timed-out task not seen to end keeps its row as "unknown" (backups and snapshots) | "R17 a backup task that could not be stopped keeps its place" |
| R19 | A restore that began and failed gives `cleanup_failed`; a refusal or a locked VM does not | "R19 a restore whose task failed...", "a restore that found the VM locked..." |
| R20 | A backup is ready only if the listing says it is protected | "R20 an archive that is not protected..." |
| U1 | Backup texts say what they are for; `install.md` says real protection needs separate storage | docs and page text |
| U2 | Disk names stay on one line; the buttons stack on a phone | e2e "a disk name breaks over two lines on a phone" |

## Test results

- Server 310 of 310 (before: 281), in three runs in a row. Simulator 32 of 32. Web 8 of 8. e2e passed.
- build, typecheck, check:secrets (202 files) and check:bundle passed.

## Existing tests changed

| Test | Change | Why |
|---|---|---|
| FW1 | Compares parsed settings and MAC | R1 |
| FW1 and "says whether the cluster firewall is on" | Expected answer gained `applied` | R5 |
| "gives graph points..." | The VM is aged 40 days first | R8: it expected points older than the VM |
| IS3 | Also checks graphs | R8 |
| FW3 | Host-bit cases added | R9 |
| "a restore that fails without touching the disks leaves the VM usable" | Replaced by "a restore that Proxmox refuses leaves the VM usable"; the old case (a failed task) is now R19 and expects `cleanup_failed` | R19 |

## Choices to check

- **R19** is the strict option. A restore task that fails before touching anything (for example an unreadable archive) also
  leaves the VM for an admin, and the console has no "mark as healthy" action.
- **R7** also saves the list of tasks already there before sending, and allows 60 s of clock difference in "since
  submitted_at". The saved list is what stops an older task being taken for the new one.
- **R6**: a long or hung restore holds the single slow lane, so other users' backups, restores and rollbacks wait. An
  admin can stop the task in Proxmox.
- **R8** drops one step more than the review asked, because a point may average time from before the VM.

## Not covered

- "Start at boot" lets Proxmox start a VM without the console, so R5 cannot apply the security group there.
- Unverified on real Proxmox: the print order of network lines, when the reboot task ends, pending disk deletes and the
  lock message, the task list fields and the token's ID inside a task ID, `snapstate`, whether an incomplete snapshot
  can be deleted without "force", `plugintype`, `protected` in the listing, and how graph points are time-stamped.
