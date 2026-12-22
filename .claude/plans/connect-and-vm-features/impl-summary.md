# Implementation Summary

## Milestone 1: Connect

Tested only against the simulator. Nothing was run against the real cluster or on Windows.

### Files Created
| File | Purpose |
|------|---------|
| `console/server/src/preflight.ts` | Command-line entry of the read-only check |
| `console/server/src/services/preflight.ts` | The checks, `explainConnection`, the command and its exit codes |
| `console/server/src/services/preflight-permissions.ts` | Pure rights check and the table of optional privileges |
| `console/scripts/setup-local.mjs` | Makes the laptop's settings folder |
| `console/server/test/preflight.test.ts` | PF1 to PF11 and further rule cases |
| `console/server/test/setup-local.test.ts` | SL1, SL2, wrong input |
| `console/sim/test/features.test.ts` | Rights as data and the new read calls |
| `docs/console/connect.md` | Connecting the real Proxmox from the laptop |

### Files Modified
| File | Changes |
|------|---------|
| `server/src/proxmox/client.ts` | `clientFor`, `PveUnreachable.code`, `version`, `permissions`, `listPools`, `listStorages`, `listBridges` |
| `server/src/app.ts` | Uses `clientFor` |
| `server/src/config.ts` | `pveBackupStorage` |
| `server/src/services/templates.ts` | `inspectTemplate` is an exported pure function |
| `server/test/helpers.ts`, `proxmox-client.test.ts` | OpenSSL helper moved to `makeCerts()`; assertions unchanged |
| `sim/src/{acl,state,api,control,index,cli}.ts` | Rights as data, `setAcl`, `--audit`, version, permissions, pools, storages, networks |
| `.env.example`, `docs/console/{install,testing,design,how-it-works}.md`, `diagrams/proxmox-connection.md` | Connecting |

### Test Results
- Server 178, simulator 21, web 5: 204 passing, 0 failing (24 are new)
- e2e passed; build, typecheck, check:secrets, check:bundle passed
- Laptop flow run on Linux: `setup-local` into a folder with a space, preflight and server with `--env-file`, admin login.
  A small TLS front with a throw-away CA stood in for the node's certificate. The two pool lines were changed to the
  simulator's pool names, and its two broken templates removed. The hidden secret input was checked in a pseudo-terminal.

### PLAN_GAP Items
| Location | Gap | Default Used |
|----------|-----|-------------|
| `preflight-permissions.ts` | PF5 wants a warning for `VM.Snapshot`, but preflight must not mention features that don't exist | `OPTIONAL_PRIVILEGES` entries have `inUse: false` (accepted, not warned about). PF5 switches the entry on and also checks the shipped table is silent. Milestones 4, 5 and 7 set `inUse: true` |
| `sim/src/state.ts` | "Full role of 1.4" includes the backup storage path, which would be a FAIL while `PVE_BACKUP_STORAGE` is unset | The VM privileges are in the default; rights on `cephfs` are not. Milestone 7 adds them where backups are switched on |
| `sim/src/api.ts` | Plan asks for 403 tests of each new endpoint | `/pools`, storages and networks leave entries out instead (our reading of Proxmox, unverified), so the tests check that |
| `sim`, `client.ts` | Node stats, Ceph status and cluster firewall calls are only needed by later pages | Left for milestones 6 and 8 |

### Deviations from Plan
| What | Why | Impact |
|------|-----|--------|
| `preflightCommand()` lives in `services/preflight.ts`; `preflight.ts` only calls it | Exit codes can be tested without a built program | None |
| `runPreflight` has an optional fourth argument (the privilege table) | For PF5 | None |
| Container examples keep the tag `1.0.0` | `install.md` still builds 1.0.0 | Change with the version |

### Notes for Reviewer
- Any VM in the template pool that is not a usable template is a FAIL, even if another template is good.
- An extra `*.Audit` right on the template pool is a WARN (the plan only says when to FAIL).
- To verify on the real cluster: shape of `/access/permissions`; `content` and `status` in `/cluster/resources?type=storage`;
  the VNet in `/nodes/{n}/network?type=any_bridge`; certificate check by address; `npm ci --ignore-scripts` on Windows ARM;
  PowerShell quoting of `--env-file="$HOME\..."`; hidden input in a Windows terminal.
