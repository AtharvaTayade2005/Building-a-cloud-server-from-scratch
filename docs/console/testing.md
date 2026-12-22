# Testing: what is proven and what isn't

**Everything here was tested against a simulator, in a container without access to the servers. That isn't proof it works on the
real cluster.** The simulator was written from Proxmox's published source code, so where we misread that code, the simulator has the same mistake.

## Run the tests

```bash
cd console && npm ci && npm run build
npm run typecheck
npm run test:sim        # the pretend Proxmox itself
npm run test:server     # rules, jobs, security
npm run test:web        # small page helpers
npm run test:e2e        # a robot using the pages in a real browser (needs Playwright and Chromium)
npm run check:secrets   # no addresses, tokens or keys in the files
npm run check:bundle    # no token names or outside links in the browser files
```

`test:e2e` looks for Playwright in `/opt/node-tools`. Elsewhere, set `PLAYWRIGHT_ROOT` to a folder (ending in `/`) that has it installed.

## What the tests show (against the simulator)

| Promise | Test file in `console/server/test` |
|---|---|
| User A can't see, control, delete or open user B's VM, even with a changed ID. The answer is the same as for an ID that doesn't exist | `ownership` |
| A screen ticket works once, briefly, and only for the same user, login and VM | `console` |
| Disabling an account ends its page access and closes its open VM screen at once | `console`, `auth` |
| Limits hold when requests arrive together | `quota` |
| Unapproved or withdrawn templates, and any card on `vmbr0`, are refused | `templates`, `create`, `config` |
| After a crash at the steps tried (during the copy, when its reply is lost, set-up, disk, start, cleanup, delete), work continues and a VM is never copied twice | `recovery` |
| Cleanup and delete touch only VMs with the console's own marker | `cleanup-guard` |
| The Proxmox token never appears in answers, logs or the browser files | `secrets`, `check:bundle` |
| Admin pages refuse normal users; the activity log can't be edited | `admin` |
| Requests from other websites and unexpected fields are refused | `csrf-input` |
| The preflight check names missing, extra and dangerous rights, explains connection errors, only reads, and prints no secret | `preflight` |
| The laptop setup script writes settings the console accepts, and refuses git folders and non-empty folders | `setup-local` |
| A version 1 database upgrades with no lost row, keeps a copy, and a half-done upgrade changes nothing | `migration` |
| Reboot and reset are never sent twice; pause, size and start at boot survive lost replies; a VM with too much or the wrong network isn't started | `vm-actions` |
| Addresses from the guest are filtered; a VM with a reused number shows no old tasks or graphs; task texts name no server or account | `live` |
| Saved keys are private to their owner | `keys` |
| Disks and snapshots respect limits; a rollback never leaves a VM on another network or above its owner's limits | `disks`, `snapshots`, `quota` |
| A security group ends as exactly the saved list, also after lost replies and restarts, and is applied before a start or reboot | `firewall` |
| Backups are found by the console's ID; only its own are removed; a restore that began and failed keeps the VM from starting; a restore is never stopped by a time limit, and is given up only when its server stays off; VM 101's backup is never touched | `backups`, `ownership` |
| The Cluster page shows what the token may read and never an address; with version 1 rights the old features still work | `cluster` |

The pretend Proxmox has its own tests in `console/sim/test`.

After the server tests, the simulator's request list is checked to be sure nothing ever addressed VM 101.

## Checks to do on the real cluster

Do these with **one test VM**, before any user gets an account. Write the results in your progress log.

| # | Do | Expect | Why it isn't certain |
|---|---|---|---|
| 0 | The preflight check ([connect.md, step 6](connect.md#6-run-the-check-preflight)) | No `FAIL` | It was only run against the simulator. In particular: the certificate check by the node's address, how Proxmox reports the rights, and that it lists `labnet` and the storage's content as expected |
| 1 | `pveum user token permissions console@pve web` | The four paths of the install guide, plus at most the VMs in the two pools | The exact path of the network right is an assumption |
| 2 | Approve the template | Approved, or a clear list of problems | Real settings may be written differently |
| 3 | Launch a small VM and time it | Progress moves; it ends in Running | Real log text and speed are unknown. If it takes longer than 3 hours, `CLONE_TIMEOUT_MINUTES` stops it |
| 4 | Open its screen and log in | A picture; keys work; the cloud-init login works | Not confirmed that this Proxmox version accepts an API token for the screen. A serial display may behave differently |
| 5 | In Proxmox, look at the VM | In the pool `cloud-console`, one card on `labnet`, right CPU, memory and disk | |
| 6 | Shut down, start, force stop, delete | Each works; afterwards `rbd ls vmpool` shows no disk left over | |
| 7 | Shut down, then press Start as soon as you can. Then delete a VM while it runs | Both work the first time | Proxmox's VM list can be about 10 seconds behind. The console asks for the live state instead, but only the simulator has confirmed that |
| 8 | While a VM is being backed up, try to stop and delete it | "Proxmox is using this VM"; after the backup, Delete works | How Proxmox reports a locked VM is partly an assumption |
| 9 | Restart the console while a copy runs | The same copy continues; there is no second VM | Real interrupted tasks may report differently |
| 10 | As a second user, open the first user's VM address | "VM not found" | |
| 11 | Disable the test user while their screen is open | The screen closes at once | |
| 12 | `ha-manager status` and VM 101's uptime | Unchanged | The console must never touch it |
| 13 | Reboot, reset, pause and resume | Each works; the page shows "Paused" | How Proxmox reports a paused VM was read from source only |
| 14 | Shut down, change size, start | The new processors and memory show in Proxmox and in the VM | |
| 15 | Turn start at boot on, then look at the VM's options | "Start at boot: Yes" | |
| 16 | With the guest agent in the template, open the Details tab | The VM's address | The template has not been tried with the agent |
| 17 | Open Monitoring and Activity | Graphs and the task list | That `VM.Audit` is enough for the graphs is an assumption |
| 18 | Add a disk, grow it, remove it | Each works; `rbd ls vmpool` shows no left-over disk. Say whether it happened while the VM ran | Plugging disks into a running VM was not tried |
| 19 | Take a snapshot, change the size, roll back. While it runs, `qm config <id>` on the node | It shows `lock: rollback` until the end; if not, stop using rollback and report it. Afterwards the VM is off, has the current size, one card on `labnet` | Rollback time on slow Ceph, and Proxmox's lock and error texts |
| 20 | Save a security group, then look at the VM's Firewall in Proxmox | Exactly your rules; `firewall=1` on the card; `labnet` still isolates VMs | Whether the flag changes anything on the VNet, and whether it applies to a running VM |
| 21 | Only if the admin has switched the cluster firewall on: connect to an allowed and a blocked port | One works, one does not | Rules were never run |
| 22 | Make a backup, look at it in the storage, restore it, delete it | Marked protected; restore keeps the size; delete removes the file | That this token may create, unprotect and delete a protected backup; what `notes` comes back as |
| 23 | Let the nightly backup job run once | The console's backups are still there | Whether its pruning leaves protected backups alone |
| 24 | With `Sys.Audit`, open the Cluster page | Nodes, storage, Ceph health | That `Sys.Audit` on `/` without propagation is enough for Ceph and the firewall switch |
| 25 | Press Reboot and watch the page until it says Running | It never stays on "Stopped" | That Proxmox's reboot task ends with the guest off and starts it afterwards was read from source |
| 26 | Back up a VM while the nightly job runs, then look at the node's task list | One `vzdump` task, not several | How long a waiting task looks, and that the token can list its own tasks without `Sys.Audit` |
| 27 | Remove a large disk and time it | The limit is released only once `rbd ls vmpool` no longer shows it | How Proxmox shows a removal that is still running |
| 28 | Save a security group with a rule from a block such as 192.168.0.0/16, look at the card's line with `qm config` | `firewall=1` somewhere in `net0`, and the page shows no warning | The order in which Proxmox prints the line, and how it reports the firewall options |
| 29 | A few hours after launching, open Monitoring on a VM with a reused number | Nothing from before the VM was made | Whether Proxmox's graph times mark the start or the end of each step |
| 30 | Turn start at boot on, take a snapshot, roll back, then look at the VM's options | "Start at boot: Yes" again | That the options are changed at once, without a restart of the VM |

Do not switch a server off to see a restore or rollback given up. How Proxmox lists a dead or removed server, and what it answers about a task there, is tried against the simulator only.

Do not test what a failed restore leaves behind on purpose; if one ever fails, write down what Proxmox shows.

Also not tested: real load with many users, real Ceph timeouts, Podman, installing and building on the Windows ARM laptop, and several backups running at the same moment.
