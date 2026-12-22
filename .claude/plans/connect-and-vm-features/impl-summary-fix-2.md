# Implementation Summary: fixes for review 002 (R16, N1 to N5)

Tested against the simulator only. Nothing was run against real servers. Not pushed.

## Files Created
| File | Lines | Purpose |
|------|-------|---------|
| (none besides this summary) | | |

## Files Modified (under console/ and docs/console/)
| File | Changes | Finding |
|------|---------|---------|
| server/src/jobs/run-task.ts | `followTask` gives up a task with no time limit when its server is gone; clock slack 3600 s | N2, N4 |
| server/src/config.ts | `Timing.nodeLostMs`, 30 minutes (not an environment setting) | N2 |
| server/src/jobs/config.ts | `normalise` writes `onboot=0` first and `onboot=1` last; start at boot runs the checks of a start; `syncAfterFailure` | N3 |
| server/src/jobs/{snapshots,backups}.ts | Real `onboot` shown after a failure; a given-up rollback ends in `cleanup_failed` | N2, N3 |
| web/src/messages.ts | Hints for `ROLLBACK_FAILED` and `RESTORE_FAILED` no longer tell the owner to retry on a "Needs an admin" VM | N2 (extra) |
| sim/src/{api,control}.ts | A server named in a `node_offline` injection is listed as offline in `/nodes` | N2 |
| server/test/{backups,snapshots,firewall}.test.ts | 13 new tests | N2, N3, N4 |
| docs/console/{install,testing,design,user-guide}.md | See below | R16, N1, N2, N3, N5 |

## Red, then green

Each test marked "failed" was run before its fix, with the simulator already corrected, and failed. All pass now.

| Finding | What changed | Tests that failed before |
|---------|--------------|--------------------------|
| R16 | Blank line removed from the table of real-cluster checks | docs only |
| N1 | `install.md`: restore under a new VM number, outside the console's range and pool; also set Start at boot to No | docs only |
| N2 | Give up after 30 minutes with the status unreadable and the server offline or missing; nothing is sent again | "N2 is given up, frees the queue...", "...removed from the cluster", "N2 counts the wait again after a console restart...", "N2 a rollback on a server that dies..." |
| N3 | `onboot=0` first, `onboot=1` last; the page shows the real value; switching it on is checked | "N3 an unfiltered VM is left with start at boot off...", "N3 start at boot cannot be switched on...", "N3 a snapshot with a card on vmbr0...", "N3 a restore that brings back a card on another network...", "N3 a console killed before start at boot is back on..." |
| N4 | `CLOCK_SLACK_SECONDS` = 3600 | "N4 a console clock ten minutes ahead still finds its own task" (2 vzdump requests) |
| N5 | `install.md`: after a failed rollback, roll back again before Start | docs only |

Three new tests passed before as well. They guard against the fix going too far: "N2 carries on after a short outage",
"N2 is never given up while Proxmox as a whole cannot be reached", "N3 a token with only the rights of version 1...".

## How the 30 minutes count

- The count runs only while the status cannot be read **and** `listNodes()` answers without that server online. A
  readable status, a server listed online, or a `listNodes()` that fails starts it again from nothing.
- It is kept in memory, on the monotonic clock. After a console restart it starts from nothing, so a restart can only
  lengthen the wait. A console restarted more often than every 30 minutes never gives up.

## Test Results
- Server 323 of 323 (before: 310), in three full runs. Simulator 32 of 32. Web 8 of 8. e2e passed.
- build, typecheck, check:secrets (202 files) and check:bundle passed.
- Failing: none.

## Existing tests changed
No assertion was changed or removed. In `firewall.test.ts` the helper `unfiltered()` got an optional `startAtBoot`
argument, off by default, so the existing tests run as before.

## Later
- **N1, the better fix:** let an admin press Restore on a `cleanup_failed` VM whose last job is a failed `restore`
  (save `previousState`; a restore that never began stays `cleanup_failed`; show the Backups section in that state;
  the owner gets 409). Until then the console cannot take such a VM back.

## PLAN_GAP Items
| Location | Gap | Default Used |
|----------|-----|--------------|
| run-task.ts `followTask` | The review does not say whether the two conditions must hold together for the whole 30 minutes | They must: the stricter reading |
| run-task.ts | No limit was asked for the path where the task ID was lost | Unchanged, see below |

## Deviations from Plan
| What | Why | Impact |
|------|-----|--------|
| Two page hints changed | N2 adds a rollback that ends in "Needs an admin", where "Try again before starting the VM" cannot be done | Text only |

## Notes for Reviewer
- **Lost reply and dead server together:** with no task ID, N2 does not apply. The lookup retries until
  `BACKUP_TIMEOUT_MINUTES` (restore, 720) or `CLONE_TIMEOUT_MINUTES` (rollback, 180), holding the slow lane. A restore
  then ends in `cleanup_failed`. A rollback then ends as "stopped" with an error, not `cleanup_failed`. Not changed.
- **A restore task that failed** never reaches `normalise`, so `onboot` stays whatever Proxmox has. The console does
  not write to a half restored VM; `install.md` tells the admin to switch it off.
- **Delete while the server is still off** ends in `delete_failed` after about 30 minutes; a later Delete works.
- **Unverified on real Proxmox:** that a dead server is listed as offline and a removed one not listed, what a task
  status request answers for either (595 or 5xx assumed), what a half finished task leaves behind when the server
  returns (lock, marker), and that `onboot` takes effect at once on a running VM.
