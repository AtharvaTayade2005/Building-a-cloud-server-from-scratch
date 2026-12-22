# Connect the console to the real Proxmox (from the laptop)

> **Never tried against the real cluster.** Everything here was tested only against a simulator, on Linux. The Windows ARM laptop
> steps have not been run at all. Go one step at a time, compare the output, and stop if something differs.

Placeholders look like `<THIS>`. Don't write real addresses, tokens or passwords into this repository.

**What you get:** the console runs on your laptop, at `http://127.0.0.1:8080`, and talks to the real Proxmox. Only the laptop can open it.
This is a way to try the connection now; for other users it later moves to its own VM ([install.md](install.md)).

## 1. What you need

- The laptop on the campus network. **Check:** the browser can open `https://<PVE_NODE_ADDRESS>:8006` (the Proxmox page).
- The repository on the laptop, and internet access to download Node.js and the libraries.
- `root` on one Proxmox node, for step 2 and 3.

## 2. Pools, role and token

**Why:** the console logs in with its own limited token, not as `root`.

Do [install.md, step 1](install.md#1-two-pools-one-limited-token-on-one-proxmox-node). Keep the token secret at hand for step 5 (it is shown once).
This works before any template exists.

## 3. Copy the cluster's CA certificate

**Why:** the console only talks to a server that can prove who it is. This file lets it check that. It is public, not a secret.

In PowerShell:

```powershell
scp root@<PVE_NODE_ADDRESS>:/etc/pve/pve-root-ca.pem "$HOME\Downloads\"
```

Expected: it asks for the root password and shows `pve-root-ca.pem ... 100%`.

## 4. Install Node.js and build the console

**Why:** the console is a Node.js program. The laptop has an ARM processor, so it needs the ARM build.

Install **Node.js 22 LTS**, the Windows **ARM64** installer, from nodejs.org. Open a new PowerShell window:

```powershell
node -p process.arch
```

Expected: `arm64`. If it says `x64`, the wrong installer was used.

```powershell
cd <REPOSITORY_FOLDER>
git fetch origin
git switch claude/cloud-console-v1
git pull
cd console
npm.cmd ci --ignore-scripts
npm.cmd run build
```

(Skip `git switch` once the console has been merged into your main branch.)

Expected: no line with `error`. `npm.cmd` (not `npm`) because PowerShell may refuse to run `npm.ps1`. `--ignore-scripts` because the database
library already ships its ARM file; without it npm tries to compile one and fails.

## 5. Make the settings folder

**Why:** the console needs settings and secrets in files. A script writes them, because PowerShell can save text in a form (UTF-16) that
makes a pasted secret unreadable.

```powershell
node scripts/setup-local.mjs --dir "$HOME\cloud-console" --address <PVE_NODE_ADDRESS> --ca "$HOME\Downloads\pve-root-ca.pem"
```

It asks for the token secret. Paste it (right-click) and press Enter; **nothing appears while you paste**.

Expected: `Settings written to ...`, followed by the two commands of steps 6 and 7.

| Also possible | When |
|---|---|
| `--port 9000` | Something else already uses port 8080 |
| `--token-id 'console@pve!<NAME>'` | You named the token something else than `web` |

The folder holds secrets. The script refuses a folder inside a git repository, or one that already has files.

## 6. Run the check (preflight)

**Why:** it finds wrong addresses, rights and names before you rely on them. It only reads; **it changes nothing in Proxmox**.

```powershell
node --env-file="$HOME\cloud-console\console.env" server/dist/preflight.js
```

Expected on a new setup without a template:

```text
PASS  Proxmox answers      Version 9.3.1.
PASS  Pools                "cloud-console" and "cloud-templates" exist.
PASS  Permissions          The token has the rights the console needs, and no others.
PASS  Cluster page         Without Sys.Audit (optional) the Cluster page shows less. docs/console/install.md, "Cluster page".
PASS  Storage              "vmpool" has <N> GB free.
PASS  Network              "labnet" is on every online node (3).
WARN  Template             No template is in the pool "cloud-templates" yet.
      Fix: docs/console/install.md, step 2. Launching VMs is blocked until then; the other checks are still valid.
PASS  VM numbers           The range 5000-5999 looks free.
Result: 0 problems, 1 warning. Nothing was changed in Proxmox.
```

`FAIL` must be fixed; `WARN` is worth reading. Most lines come with a `Fix:`.

| FAIL says | What to do |
|---|---|
| `connection refused` or `timed out` | Check the address, and that the laptop is on the campus network |
| `not signed by the CA` | Copy the CA file again (step 3), from a node of this cluster |
| `made for another name or address` | The node's certificate doesn't name this address. Use the node's full name in `PVE_API_URL` in `console.env`, and add that name with its address to `C:\Windows\System32\drivers\etc\hosts` |
| `refused the API token (401)` | Wrong secret or token name. Make a new token ([install.md, step 1](install.md#1-two-pools-one-limited-token-on-one-proxmox-node)), put the secret into the file `pve_token_secret` with Notepad (save as UTF-8) |
| `pool ... does not exist` or `Missing ...` | The commands of install.md step 1 were not all run. Rights go to the user **and** the token |
| `The token has rights on ...` or `Rights the console does not need ...` | The token has too much. Remove that right (`pveum acl list` shows where it comes from) |
| `PVE_STORAGE ... not listed` | The storage has another name, or the right on `/storage/<name>` is missing |
| `Template ... is on "vmbr0"` and similar | [install.md, step 2](install.md#2-prepare-the-template) |

A warning that `labnet` is **not shown** on a node usually means the SDN zone or network name differs from the one in step 1, or the SDN
change wasn't applied. Fix this before launching.

## 7. Start the console

```powershell
node --env-file="$HOME\cloud-console\console.env" server/dist/main.js
```

Expected:

```text
created the first administrator "admin"
listening on 127.0.0.1:8080, public address http://127.0.0.1:8080
```

Open **`http://127.0.0.1:8080`** (type it exactly; `localhost` is refused at login). Log in as `admin` with the password in
`cloud-console\admin_password`, then choose your own. Stop the console with Ctrl+C.

After that first login, delete the file `admin_password` and remove the `BOOTSTRAP_ADMIN_PASSWORD_FILE` line from `console.env`.

It uses plain `http`. That is acceptable only because the traffic never leaves the laptop. The connection from the laptop to Proxmox is `https`.

### Updating the console on the laptop

**Why:** a new version may change the database's layout and need more rights. Check it can talk to Proxmox before it starts.

1. Stop the console (Ctrl+C in its window). VMs keep running.
2. Copy the folder `cloud-console` somewhere private. It holds the database and the secrets.
3. Get the new version and build it:

   ```powershell
   cd <REPOSITORY_FOLDER>
   git pull
   cd console
   npm.cmd ci --ignore-scripts
   npm.cmd run build
   ```

   Expected: no line with `error`.
4. If the new version needs more rights, add them first: [install.md, "Upgrading from version 1"](install.md#upgrading-from-version-1).
5. Run the preflight check of step 6. Expected: `Result: 0 problems`. It does not open the database.
6. Start it (step 7).

## 8. What works now, and what waits

| Works now | Waits until a template exists (which needs the 1 Gbit/s fix) |
|---|---|
| Log in, make users, set limits, save SSH keys, read the activity log, see the Templates and Cluster pages | Approving a template, launching a VM, and everything done to a VM (screen, disks, security group, snapshots, backups) |

For backups and for a fuller Cluster page, see "Backups" and "Cluster page" under [install.md, step 1](install.md#1-two-pools-one-limited-token-on-one-proxmox-node).
Both are optional. For backups, add the line `PVE_BACKUP_STORAGE=<BACKUP_STORAGE>` to `console.env` with Notepad.

## 9. First checks with one VM

Once a template is approved, go through the [checks for the real cluster](testing.md#checks-to-do-on-the-real-cluster) with **one test VM** before
adding any user. The first one to watch is opening the VM's screen: it is not confirmed that this Proxmox version allows that with a token.

## 10. Keep in mind

- **While the laptop sleeps**, unfinished work waits. VMs keep running.
- **Back up the folder** `cloud-console` (stop the console first; keep the copy private, it holds secrets). It records which VM belongs to whom.
  Without it the console no longer recognises its own VMs.
- **Never run two consoles on the same pool.** They would not know about each other's VMs, limits or jobs.
- **Moving to the console VM later:** stop the laptop's console for good, then follow [install.md](install.md) with two differences: use the
  laptop's `app_secret` instead of making a new one, and copy the files in `cloud-console\data` to `/var/lib/cloud-console` (owned by user `10001`)
  before the first start. Users and passwords come along, so leave out the admin password.
