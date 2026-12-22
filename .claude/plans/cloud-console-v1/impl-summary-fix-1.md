# Fix round 1 (server, simulator, container)

Source: `review-001.md`. All findings assigned to the coder were applied; none disputed.
Everything is still tested against the simulator only. Paths are under `console/`.

| Finding | What changed | Proof |
|---|---|---|
| FIX-002 | A problem with `BOOTSTRAP_ADMIN_PASSWORD(_FILE)` is remembered in the config and reported only when there are no users | `auth.test`: "starts again after the first-password file was deleted, but not without any user"; `config.test`: "a problem with the first password is noted" |
| FIX-003 | `client.getStatus` (`status/current`). The guard takes status and lock from it, as its last call. The monitor confirms a difference with it and updates only if `updated_at` is unchanged. `realState` uses it. Simulator: `status/current`, `statusLagMs` | `status-lag.test` (5 tests; 4 failed before the fix, matching the review's four scenarios); sim `api.test`: list lag |
| FIX-004 | A task result containing "is locked" becomes `VM_LOCKED`. A delete stopped by a lock returns the VM to running/stopped, so the owner can retry. Simulator reports locks on start, shutdown, stop and destroy as failed tasks | `power-delete.test`: "deleting a running/stopped VM during a backup ...", "a backup lock met while starting" |
| FIX-005 | 10 failures per name **and address**, 100 per name, 30 per address. Success takes back its own hit | `auth.test`: AU2 (unchanged), "failures from one address ...", "... 100 failures" |
| FIX-007 | `PveUnreachable` is logged, not saved as detail | `power-delete.test`: "never shows the Proxmox address" |
| FIX-008 | Unknown names are not stored (`actor` null, detail "unknown user name") | `auth.test`: "never stores an unknown user name"; the X-Forwarded-For test now filters by action and result |
| FIX-009 | The ticket route answers 429 `TOO_MANY_SCREENS`; the upgrade still checks too | `console.test`: "allows two open screens per user" (now checks both) |
| FIX-010 | `stillValid` and `keepAlive` require the same user; `sessions.id` is `AUTOINCREMENT` | `console.test`: "a session that now belongs to someone else", "never reuses the number" |
| FIX-011 | `describeError` passes on `AppError` codes | `power-delete.test`: "no VM number is left when it runs out while creating" |
| FIX-012 (server) | Missing `/assets/...` gives 404 | `auth.test`: "serves the page ... but 404 for a missing asset" |
| FIX-013 | Comments in `.env.example` moved to their own lines | `config.test`: ".env.example has no comment after a value" |
| FIX-014 | `extra_hosts` in `compose.yaml`; both variables in `.env.example` | `docker compose config` with and without the values |
| FIX-015 (code) | Restart during `reconcile`, for a lost request and a lost reply | `recovery.test`: RC7 |

The demo (`scripts/demo.mjs`, `--status-lag-ms`, and `compose.demo.yaml`) now lags by 2 s by default.

## Final run

| Check | Result |
|---|---|
| `test:sim` | 16/16, 1.6 s |
| `test:server` | 157/157 in 16 files, 22 s |
| `test:web` (coordinator's) | 5/5 |
| build, typecheck, `check:secrets` (141 files), `check:bundle` | pass |
| `test:e2e` (with 2 s status lag) | passed, 34 s |
| Container rebuild; offline, read-only, no capabilities, uid 10001 | healthy over HTTP and TLS; `docker stop` 81 ms |

The compose demo was not started again after adding the lag flag (only `docker compose config`).

## Things to know

- `sessions` changed without a schema version bump: no database has been deployed. A local `console.db` from
  before keeps the old table.
- Still to do on the real cluster: confirm the status delay and how a backup lock is reported (review FIX-015's
  two cluster checks).
