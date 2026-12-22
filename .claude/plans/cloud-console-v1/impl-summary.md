# Implementation Summary (server, simulator, container, scripts)

Covers plan items 2-8, 11 and the scripts of item 12. `console/web`, `console/e2e` and `docs/` belong to the coordinator.
`console/server/src/api-types.ts` was not changed. Everything was checked against the simulator only, never a real cluster.

## Test results

Run from a fresh `git clone` of the branch (commit e16a7e0), after `npm ci`:

| Command | Result | Time |
|---|---|---|
| `npm run test:sim` | 2 files, 15 tests passed | 1.5 s |
| `npm run test:server` | 15 files, 136 tests passed, 0 failed, 0 skipped | 21 s |
| `npm run test:web` (coordinator's) | 1 file, 2 tests passed | 0.8 s |
| `npm run build`, `npm run typecheck` | pass | about 1 s each |
| `npm run check:secrets` | 133 tracked files, nothing found | |
| `npm run check:bundle` | 6 files, nothing found | |
| `npm run test:e2e` | passed, using the coordinator's then-uncommitted `e2e/run.mjs` copied into the clone | 33 s |

The sim import also works with `sim/dist` deleted (vitest uses the "development" export condition).
A later one-line change (`dev:sim` token path) was followed by the sim tests and typecheck only.

## Container checks

Built with `--network host`, the proxy CA as build secret `ca`, and `NODE_IMAGE=mirror.gcr.io/library/node:22-bookworm-slim`.
Image: 407 MB on disk, 97 MB compressed.

- `--read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges --network none`: healthy, over plain HTTP and direct TLS
- runs as uid 10001, effective capabilities 0, NoNewPrivs 1, `/app` read-only, database files mode 0600
- with no Proxmox reachable: starts, logs in, serves the page
- no simulator, `@console` links, typescript, vite, vitest or react in the image
- `docker stop`: 93 ms, exit code 0
- `compose.demo.yaml`: all services healthy, login and template list work, `down -v` cleans up (images prebuilt, `--no-build`)
- healthcheck TLS: CA-signed leaf passes, self-signed certificate for an IP passes, wrong name fails

## Not done or not verified

- Nothing ran against real Proxmox. The plan's UNVERIFIED list (section 1.2) still stands.
- `compose.yaml` (real use) was never started, and Podman was not tried.
- The linux/amd64 build on an ARM laptop, `docker save` / `load`, and a compose-driven build were not tried.
- A build without the proxy settings was tried once and failed: npm could not reach the registry from the build container here.

## PLAN_GAPs and deviations

| What | Choice | Why / impact |
|---|---|---|
| `db/schema.sql` | inlined as `db/schema.ts` | tsc does not copy .sql |
| Extra files | `context.ts`, `routes/route.ts`, `jobs/outcome.ts`, `tsconfig.test.json`, `test/screen.ts` | shared code, type-checking tests |
| HTTP 595-599 | treated as "no answer, maybe sent", not as a definite error | a forwarded request may have been carried out |
| Clone answers "already exists" | first send: pick a new number; second send: reconcile | the existing VM may be our own first copy |
| Clone task IDs | remembered in `settings` (`clone:<upid>`) | no job can adopt another job's task |
| New password equal to the current one | refused (`WEAK_PASSWORD`) | otherwise the temporary password can stay |
| Failed logins | logged as about the account, not by it | the owner sees the attempt, not the other person's address |
| Settings added | `WEB_DIR`; `Timing.consoleRecheckMs` | demo and tests |
| `trustProxy` | a function trusting one hop | Fastify's types refuse a number |
| Error codes added | `USER_NOT_FOUND`, `TEMPLATE_NOT_FOUND`, `TOO_MANY_SCREENS`, `NOT_OUR_VM` and job codes | full list in `server/src/errors.ts` |
| Screen: Proxmox side closes cleanly | 4410 `VM_STOPPED` | the usual reason |
| Delete details | queued creation cancelled with 200; second delete click gets 409 `VM_BUSY` | one job only |
| Simulator extras | `hold` injection, `node` / `match` fields, `GET /state` | needed for recovery tests |
| Container | `npm ci --ignore-scripts`; optional `ca` build secret; extra `sim` stage; `init` service in the demo | better-sqlite3 ships its binary, npm would still try to compile it |

## Known limits worth a look

- A VM removed by hand whose number is then reused by another VM stays `delete_failed`: the guard refuses, and no
  button removes the database row. Safe, but an admin cannot clear it.
- A job that crashes from an unexpected internal error stays `running` (VM shows busy) until the console restarts.
- Start and stop take at least one 2 s poll, so the demo feels slower than the simulator is.

## Files (lines)

```
    12 console/.dockerignore
    46 console/.env.example
    63 console/Dockerfile
    74 console/compose.demo.yaml
    20 console/compose.yaml
    48 console/scripts/check-bundle.mjs
    35 console/scripts/check-secrets.mjs
   103 console/scripts/demo.mjs
    39 console/scripts/healthcheck.mjs
     6 console/server/package.json
    63 console/server/src/api-types.ts
   190 console/server/src/app.ts
   225 console/server/src/config.ts
    52 console/server/src/console/hub.ts
    65 console/server/src/console/relay.ts
   163 console/server/src/console/upgrade.ts
    16 console/server/src/context.ts
    83 console/server/src/db/audit.ts
    92 console/server/src/db/jobs.ts
    25 console/server/src/db/open.ts
    88 console/server/src/db/schema.ts
    30 console/server/src/db/sessions.ts
    31 console/server/src/db/templates.ts
    30 console/server/src/db/tickets.ts
    34 console/server/src/db/users.ts
    61 console/server/src/db/vms.ts
    86 console/server/src/errors.ts
   257 console/server/src/jobs/create.ts
    50 console/server/src/jobs/delete.ts
    40 console/server/src/jobs/outcome.ts
   116 console/server/src/jobs/power.ts
    69 console/server/src/jobs/reconcile.ts
    91 console/server/src/jobs/runner.ts
   107 console/server/src/jobs/wait-task.ts
    29 console/server/src/main.ts
   289 console/server/src/proxmox/client.ts
    49 console/server/src/proxmox/guard.ts
    56 console/server/src/proxmox/parse.ts
    12 console/server/src/proxmox/types.ts
    83 console/server/src/routes/admin.ts
    46 console/server/src/routes/auth.ts
    24 console/server/src/routes/misc.ts
    70 console/server/src/routes/route.ts
   118 console/server/src/routes/vms.ts
    34 console/server/src/security/http-guards.ts
    65 console/server/src/security/passwords.ts
    41 console/server/src/security/rate-limit.ts
     9 console/server/src/security/redact.ts
    24 console/server/src/security/secretbox.ts
    17 console/server/src/services/access.ts
   151 console/server/src/services/auth.ts
    61 console/server/src/services/monitor.ts
   112 console/server/src/services/templates.ts
   157 console/server/src/services/users.ts
   199 console/server/src/services/vms.ts
     8 console/server/src/sizes.ts
   133 console/server/test/admin.test.ts
   148 console/server/test/auth.test.ts
   133 console/server/test/cleanup-guard.test.ts
    78 console/server/test/config.test.ts
   178 console/server/test/console.test.ts
   157 console/server/test/create.test.ts
    93 console/server/test/csrf-input.test.ts
   270 console/server/test/helpers.ts
    59 console/server/test/ownership.test.ts
   151 console/server/test/power-delete.test.ts
   151 console/server/test/proxmox-client.test.ts
    78 console/server/test/quota.test.ts
   102 console/server/test/recovery.test.ts
    95 console/server/test/screen.ts
    43 console/server/test/secrets.test.ts
    75 console/server/test/security.test.ts
    63 console/server/test/templates.test.ts
     5 console/server/tsconfig.json
     5 console/server/tsconfig.test.json
     8 console/server/vitest.config.ts
     7 console/sim/package.json
    30 console/sim/src/acl.ts
   485 console/sim/src/api.ts
    36 console/sim/src/cli.ts
   115 console/sim/src/control.ts
    25 console/sim/src/font.ts
   116 console/sim/src/index.ts
   239 console/sim/src/rfb.ts
    66 console/sim/src/state.ts
    81 console/sim/src/tasks.ts
   131 console/sim/test/api.test.ts
   100 console/sim/test/rfb.test.ts
     5 console/sim/tsconfig.json
     5 console/sim/vitest.config.ts
  7630 total
```
