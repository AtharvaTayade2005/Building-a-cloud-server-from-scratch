# Code Review: cloud-console-v1

## Verdict: ITERATE

The architecture matches the plan. I found no path by which user A reads or controls user B's VM, no way to mutate VM 101, and no double clone. There are 2 blockers (both in `install.md`), 4 majors and 9 minors.

Paths are relative to `/home/user/Building-a-cloud-server-from-scratch/`; `S` = `console/server/src`. This is a read-only review: I ran nothing.

## Test Results
- Your run: server 136/136, sim 15/15, web 2/2, e2e passed, typecheck clean.
- `console/web/test/messages.test.ts` appeared while I was reviewing. I did not assess it.
- Coverage gaps: FIX-003 and FIX-004. The simulator is more lenient there than I believe Proxmox is.

## Architecture Compliance
- [✓] guard and client: every VM-changing call takes a `ManagedVm`. The guard re-runs immediately before each one.
- [✓] access and routes: all VM routes use `loadVmFor`. The checks and handler run in the same tick.
- [✓] launch: quota, name and VM ID are reserved in one `BEGIN IMMEDIATE` transaction.
- [✓] create, reconcile and cleanup: intent is saved before sending, and an unknown result never leads to a blind retry or delete.
- [✓] disable, password reset, logout and demotion: rechecked inside transactions. Screens close synchronously.
- [✗] VM status source: see FIX-003.

## Fix List

### FIX-001 [BLOCKER] The secrets step can chown and chmod the admin's home directory
**File:** `docs/console/install.md:124-131`

**Issue:** `/etc/cloud-console` is created root-owned with mode 700. The guide then runs a plain `cd /etc/cloud-console/secrets` as a sudo user, which fails with "Permission denied". If the block is pasted whole, the shell stays in the current directory. The secrets are written there, and `sudo chown 10001:10001 *; sudo chmod 400 *` hits every non-hidden file and folder in the user's home. Line 139 has the same permission problem: `openssl` runs without sudo and can't read the CA file, and `2>/dev/null` hides the reason.

**Fix:**
- Remove the `cd` and the globs. Use absolute paths throughout, for example `openssl rand -base64 32 | sudo tee /etc/cloud-console/secrets/app_secret >/dev/null`.
- Name the three files explicitly in `chown` and `chmod`.
- Give `tls.crt` and `tls.key` their own explicit `sudo install -m 400 -o 10001 -g 10001 ...` commands.
- On line 139 use `sudo openssl s_client`, and add `-verify_hostname <PVE_NODE_NAME>`. Without it the check cannot detect the "wrong node name" that section 8 says it finds.

### FIX-002 [BLOCKER] Following the guide makes the console fail at its next restart
**File:** `docs/console/install.md:187` (cause: `S/config.ts:79-94,167`)

**Issue:** Step 6.2 deletes `admin_password` and removes the line from `console.env`. Podman reads `--env-file` only at `podman run`, so the existing container keeps `BOOTSTRAP_ADMIN_PASSWORD_FILE`. `loadConfig` reads that file whenever the variable is set, even when users already exist. The next `podman stop` and `start` (the backup procedure in section 7), or a reboot, ends in `ConfigError: the file cannot be read`. The console stays down, and the log names a setting the admin already removed.

**Fix:** In step 6.2, after both removals, add: "Recreate the container so it forgets the setting: `sudo podman rm -f cloud-console`, then run the `podman run` command from step 5 again. Your data is in `/var/lib/cloud-console` and is kept." Say in section 7 that any change to `console.env` needs the same.

### FIX-003 [MAJOR, fix before first cluster use] Running/stopped comes from a delayed source
**Files:** `S/proxmox/guard.ts:42-48`, `S/services/monitor.ts:35-52`, `S/jobs/power.ts:42,59,88,93`, `S/jobs/delete.ts:18-28`, `console/sim/src/api.ts:280-300`

**Certainty:** From the code, every status decision uses `/cluster/resources`. From my knowledge of Proxmox (not checkable here), that status comes from `pvestatd` broadcasts about every 10 s, while pool, lock and existence are current. The simulator updates status instantly, so no test can catch this. To confirm, run `pvesh get /cluster/resources --type vm` right after stopping a disposable test VM (not 101).

**Failure scenarios:**
- **Delete a running VM:** after the stop task succeeds, the guard still says `running`, so `removeVm` sends stop again. With about 2 s per turn and a cap of 5 actions, it can end as `delete_failed`, which the owner may not retry.
- **Start right after stop:** stale `running` makes `runStart` return success without starting anything.
- **Stop right after start:** stale `stopped` makes `runStop` report success while the VM keeps running.
- **After a launch or start:** the monitor flips the VM back to `stopped` and closes open screens. A new screen ends with "VM has stopped".

**Fix:**
1. Add `client.getStatus(node, vmid)`, a GET of `/nodes/{node}/qemu/{vmid}/status/current` (needs only `VM.Audit`) returning `status` and `lock`.
2. In `assertManaged`, keep `listVms` for node, pool and template. Take `status` and `lock` from `getStatus` as the last call.
3. In `monitor.tick`, when the listed status differs from the row, confirm it with `getStatus` before writing. Add `AND updated_at = ?` (the value read earlier) to the UPDATE, because there is now an await in between.
4. Use `getStatus` in `realState`.
5. In the simulator, add `status/current` and a `statusLagMs` option for `/cluster/resources`. Test delete-while-running, stop then start, start then stop, and an open screen after launch, all with a lag of several polls.

### FIX-004 [MAJOR] Deleting during the nightly backup leaves the student stuck
**Files:** `S/jobs/delete.ts:43-47`, `S/services/vms.ts:186-188`, `S/jobs/wait-task.ts:96-97`, `console/web/src/pages/VmDetails.tsx:46-47`

**Issue:** The backup covers every VM over slow storage, so locks can last a long time. A student who presses Delete on a locked VM gets state `delete_failed`. The message says "Try again later", but the Delete button disappears and the API answers `ADMIN_ONLY`. Nothing was deleted, yet every case needs an admin.

Related: `describeError` recognises "is locked" only in an HTTP error. From my knowledge, Proxmox often reports the lock inside the start, stop or destroy task, as its exit text. That arrives as a `JobFailure` and shows as START/STOP/DELETE_FAILED. The simulator always answers with HTTP 500.

**Fix:**
- In `describeError`, return `VM_LOCKED` for a `JobFailure` whose `detail` matches `/is locked/`.
- In `advanceDelete`, when the code is `VM_LOCKED`, finish with `state: await realState(ctx, job, 'stopped')` (export it from `power.ts`) instead of `delete_failed`. The VM still counts towards the limit.
- Make the simulator report locks for start, stop, shutdown and destroy as a failed task. Test that the owner can delete again once the lock is gone.

### FIX-005 [MAJOR, needs your decision] Anyone who can reach the page can lock out any account, including all admins
**File:** `S/services/auth.ts:37-42`

**Issue:** The per-name limiter ignores the address. Ten wrong passwords for `admin` every 15 minutes keep the real admin out, even with the correct password. One address can hold three accounts locked. Admin names can be guessed (default `admin`), and there is no way around the lock except restarting the console. The plan specified this limit, so the coder is compliant.

**Fix (recommended):** Key the 10-failure limiter on `name + '|' + addressKey(address)`. Add a second per-name limiter with a much higher cap (for example 100 per 15 min) against distributed guessing. Keep the 30-per-address limit. Update AU2, and add a test that failures from address X do not block the user from address Y (use `TRUST_PROXY=true`).

### FIX-006 [MAJOR] Replacing the token breaks jobs that are running
**File:** `docs/console/install.md:208-209`

**Issue:** The guide removes the token while the console is running. Polling then gets 401, which is a `PveError` below 500 and therefore not retried (`S/jobs/wait-task.ts:51`). A VM being copied fails at once. Its cleanup also gets 401, so it ends as `cleanup_failed` while the copy continues in Proxmox.

**Fix:** Reorder the steps: `sudo podman stop cloud-console`, replace the token and rights, save the secret, `sudo podman start cloud-console`. Jobs then resume.

### FIX-007 [MINOR] The management address can be shown to students
**Files:** `S/proxmox/client.ts:102`, `S/jobs/wait-task.ts:102`

**Issue:** If Proxmox is down for more than 5 minutes during a start, the VM's "Technical details" show Node's own error, for example `connect ECONNREFUSED <management IP>:8006`.

**Fix:** In `describeError`, return `detail: null` for `PveUnreachable` and write `err.message` to `ctx.log`.

### FIX-008 [MINOR] A password typed in the user name field is stored permanently
**File:** `S/services/auth.ts:59`

**Issue:** For an unknown user, the typed name goes into the audit log, which nobody can edit and every admin can read.

**Fix:** For unknown users store `actorName: null` and `detail: 'unknown user name'`. Keep the address. Update the `actor=nobody` filter in `auth.test.ts`.

### FIX-009 [MINOR] "Too many screens" never reaches the user
**Files:** `S/routes/vms.ts:105-111`, `S/console/upgrade.ts:64`

**Issue:** A browser cannot read the HTTP status of a refused WebSocket. A third screen shows only "The connection to the screen was lost", and "Open again" repeats it.

**Fix:** In the console-ticket route, after the state check, add `if (ctx.hub.countFor(user.id) >= MAX_SCREENS) throw new AppError(429, 'TOO_MANY_SCREENS')`. Export `MAX_SCREENS`, and keep the check in `upgrade.ts`.

### FIX-010 [MINOR] A reused session ID can keep another user's screen alive
**Files:** `S/db/schema.ts:19-20`, `S/services/auth.ts:89-101`

**Issue:** `sessions.id` has no `AUTOINCREMENT`, so SQLite can reuse the highest deleted ID. Suppose Bob's session expires with a screen open, and Carol logs in within the 15 s before the next recheck. She can get the same ID. `stillValid(sessionId)` never compares the user, so Bob's screen stays open and his typing keeps Carol's session alive.

**Fix:** Pass `userId` to `stillValid` and `keepAlive`, and require `session.user_id === userId`. Also make the column `INTEGER PRIMARY KEY AUTOINCREMENT`.

### FIX-011 [MINOR] Running out of VM numbers shows as an internal error
**Files:** `S/jobs/create.ts:42`, `S/jobs/wait-task.ts:96`

**Issue:** `pickVmid` throws an `AppError`, which `describeError` does not know, so the user sees `INTERNAL`.

**Fix:** Add `if (err instanceof AppError) return { code: err.code, detail: err.detail ?? null };`.

### FIX-012 [MINOR] Blank page on "Open screen" after a console update
**Files:** `S/app.ts:140-144`, `console/web/src/App.tsx:18`

**Issue:** In a tab opened before the update, the old screen chunk no longer exists. The server answers with `index.html` and status 200, the import fails, and there is no error boundary, so the whole page disappears.

**Fix:** Return 404 for missing paths starting with `/assets/`. Add a small error boundary around the routes that says "The console was updated. Reload the page." with a Reload button.

### FIX-013 [MINOR] Uncommenting some lines in `.env.example` breaks startup
**File:** `console/.env.example:28,31`

**Issue:** `podman --env-file` does not strip comments at the end of a line. Uncommenting `PROTECTED_VMIDS=101       # ...` or `VM_IPCONFIG=   # ...` makes the comment part of the value, and the console refuses to start.

**Fix:** Move both comments to their own line above the setting.

### FIX-014 [MINOR] `compose.yaml` cannot resolve the Proxmox node name
**File:** `console/compose.yaml:4-17`

**Issue:** `podman run` in the guide uses `--add-host`; the compose file has no equivalent. The certificate requires the node's name, so without DNS the console never connects.

**Fix:** Add `extra_hosts: ["${PVE_NODE_NAME}:${PVE_NODE_ADDRESS}"]`, and add both variables with placeholders to the compose-only section of `.env.example`.

### FIX-015 [MINOR] `testing.md` claims more than was tested
**File:** `docs/console/testing.md:30,38-53`

**Issue:** "After a crash at any step" is too strong. `recovery.test.ts` covers clone, clone_wait, configure, resize, start, cleanup and delete, plus six timed restarts. It has no deliberate restart during `reconcile`, `prepare` or `verify`. The cluster checklist also misses both risks above.

**Fix:** Say "at the steps listed in `recovery`", or add a restart during `reconcile`. Add two cluster checks: stop then start at once and delete a running VM (FIX-003); try to stop and delete a VM while it is being backed up (FIX-004).

## PLAN_GAP Resolutions
| Gap | Resolution | Action |
|-----|-----------|--------|
| HTTP 595-599 treated as "maybe sent" | Accept, the safe reading | None |
| "Already exists": new number first, reconcile on the second send | Accept | None |
| Clone task IDs remembered in `settings` | Accept | None |
| New password must differ from the old one | Accept | None |
| Failed logins recorded as about the account | Accept | FIX-008 only |
| Inlined schema, extra files, `WEB_DIR`, extra error codes, one-hop proxy trust, container choices | Accept | None |
| Deleted by hand and number reused: row stays `delete_failed` | Accept for v1. Never weaken the guard | Document it in `install.md` section 8 |
| Job crashed by an internal error stays `running` until restart | Accept for v1. The lane is released, so other jobs continue | Add "restart the console" to `install.md` section 8 |

## Suggested order
1. FIX-001, FIX-002 and FIX-006: documentation only.
2. FIX-003 and FIX-004 together: both change the simulator, `power.ts` and `delete.ts`.
3. FIX-005, once you have decided.
4. The minors.
