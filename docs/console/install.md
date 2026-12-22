# Install guide: cloud console

> **Not run on the real cluster yet.** The console was tested only against a simulator. The Proxmox commands below come from
> reading Proxmox's source code and documentation. Run them one at a time, compare the output, and stop if something differs.

To first try the connection from the laptop, without a console VM, follow [connect.md](connect.md).

Placeholders look like `<THIS>`. Don't write real addresses, tokens or passwords into this repository.

| Placeholder | Meaning | Who decides |
|---|---|---|
| `<CONSOLE_HOST>` | Name or address people type in the browser | **Ask the data centre admin** |
| `<PVE_NODE_NAME>` | Name of the Proxmox node the console talks to, exactly as in its certificate | You (for example pve1's full name) |
| `<PVE_NODE_ADDRESS>` | That node's management address | Already assigned |
| `<TEMPLATE_ID>` | VM ID of the cloud-init template | You (plan: 9000) |

## 0. Before you start

- [ ] The Ceph network runs at 1 Gbit/s, not 100 Mbit/s. At about 6 MB/s, copying one 32 GB template can take well over an hour.
- [ ] A cloud-init template exists (see step 2).
- [ ] The admin has assigned an address for the console's own VM and agreed that campus users may reach it.
- [ ] VM 101 is **not** part of any step here. Don't add it to a pool.

**Where the console runs:** in a small separate VM (2 vCPU, 2 GB memory, 20 GB disk is enough), made by you and **not** in either
console pool. Don't install a container engine on the Proxmox nodes themselves: it changes their firewall rules and one
mistake there affects every VM. This guide uses Rocky Linux with Podman, because Podman is on the Rocky DVD and the servers
have no internet.

## 1. Two pools, one limited token (on one Proxmox node)

**Why:** a *pool* is a folder of VMs that permissions can be attached to. The console gets rights on its own pool only.
If the console is ever broken into, the attacker still can't touch VM 101 or `vmbr0`.

```bash
pveum pool add cloud-console   --comment "VMs made by the console"
pveum pool add cloud-templates --comment "Templates the console may copy"

pveum role add ConsoleVM       --privs "VM.Allocate VM.Audit VM.PowerMgmt VM.Console VM.Config.CPU VM.Config.Memory VM.Config.Network VM.Config.Cloudinit VM.Config.Disk VM.Config.Options VM.Snapshot VM.GuestAgent.Audit VM.Backup Pool.Audit"
pveum role add ConsoleTemplate --privs "VM.Audit VM.Clone Pool.Audit"
pveum role add ConsoleStorage  --privs "Datastore.AllocateSpace Datastore.Audit"
pveum role add ConsoleNet      --privs "SDN.Use"

pveum user add console@pve --comment "Cloud console (no password, token only)"
```

Expected: no output. Now create the token. **The secret is shown once.** Put it straight into the file in step 4, not in a chat, screenshot or the repo.

```bash
pveum user token add console@pve web --privsep 1
```

`--privsep 1` means the token has its own rights. Proxmox allows only what the user **and** the token both have, so give the same rights to both:

```bash
for who in "--users console@pve" "--tokens console@pve!web"; do
  pveum acl modify /pool/cloud-console         $who --roles ConsoleVM
  pveum acl modify /pool/cloud-templates       $who --roles ConsoleTemplate
  pveum acl modify /storage/vmpool             $who --roles ConsoleStorage
  pveum acl modify /sdn/zones/pilot/labnet     $who --roles ConsoleNet
done
```

(If the shell complains about `!`, run `set +H` first.)

**Check** the result:

```bash
pveum user token permissions console@pve web
```

Expected: the four paths above. Once the two pools hold VMs, lines like `/vms/<number>` for those VMs may appear too.
There must be **nothing** for `/`, `/vms`, `/vms/101`, `/nodes` or `vmbr0`.

The console has a command that checks all of this for you, without changing anything (*preflight*): step 6 of [connect.md](connect.md#6-run-the-check-preflight)
on the laptop, or step 5 below on the console VM.

Three of these rights are optional. Leave one out and only its feature is missing; everything else works:

| Right | Feature | Without it |
|---|---|---|
| `VM.Snapshot` | Snapshots and rollback | The console says the right is missing; preflight warns |
| `VM.GuestAgent.Audit` | A VM's IP address (read only) | The address is not shown; preflight warns |
| `VM.Backup` | Backups and restore | Backups fail; preflight warns if a backup storage is set |

### Backups (optional)

**Why:** backups need a storage that holds "backup" content, and the right to write there. Without this step backups stay
switched off and nothing else changes. **Ask the data centre admin** which storage may be used and how much of it.

```bash
for who in "--users console@pve" "--tokens console@pve!web"; do
  pveum acl modify /storage/<BACKUP_STORAGE> $who --roles ConsoleStorage
done
```

Expected: no output. Then add the line `PVE_BACKUP_STORAGE=<BACKUP_STORAGE>` to the console's settings (step 4, or
`console.env` on the laptop) and start the console again. In Proxmox, Datacenter > Storage shows whether the storage accepts
"VZDump backup file". The console keeps at most 5 backups per VM, and each user has a limit (2 unless changed).

Know the cost: every backup is a full copy and a slow network makes each one long.

**What these backups are good for:** going back after someone broke a VM. They are **not** protection against failing hardware:
a backup on a Ceph file system (`cephfs`) sits on the same physical disks as the VMs, and deleting a VM deletes its backups.
Real protection needs a **separate storage** on other disks, ideally another machine. **Ask the data centre admin** for one.

The storage must keep ordinary `vzdump` files. A **Proxmox Backup Server** does not work with the console yet; preflight fails
if `PVE_BACKUP_STORAGE` names one.

A backup waits while the nightly job runs. One that takes longer than `BACKUP_TIMEOUT_MINUTES` (720, so 12 hours) is
stopped. A restore or a rollback is never stopped, however long it takes, because stopping it half way would destroy the VM's
disks. Only if its server goes off does the console stop waiting for it (section 8).

### Cluster page (optional)

**Why:** the administrator's Cluster page shows the nodes' load, Ceph health and whether the cluster firewall is on. Reading
these needs `Sys.Audit`, which changes nothing but does let the token see more of the cluster. Without it the page shows the
node names and storage only, and the Security tab of a VM cannot say whether its rules are active.

```bash
pveum role add ConsoleAudit --privs "Sys.Audit"
for who in "--users console@pve" "--tokens console@pve!web"; do
  pveum acl modify /nodes $who --roles ConsoleAudit
  pveum acl modify /      $who --roles ConsoleAudit --propagate 0
done
```

Expected: no output. `--propagate 0` on `/` is important: the right stays on the top level and is not passed down to VMs.

### Upgrading from version 1

**Why:** the new features need more rights, and the database gets a new layout.

```bash
pveum role modify ConsoleVM --privs "VM.Snapshot VM.GuestAgent.Audit" --append 1     # on one Proxmox node
```

Expected: no output, and `pveum role list` shows both new rights in `ConsoleVM`. For backups also append `VM.Backup` the
same way and do "Backups" above. Then, **in this order**, so that nothing touches the database before the new version is known
to work:

1. The rights (above).
2. Back up the console's data (section 7). The old version keeps running afterwards.
3. Build and load the new image (step 3). Loading it changes nothing.
4. Run the preflight check of step 5 **with the new image**. It only reads, from Proxmox, and does not open the database.
   Stop here if it says `FAIL`.
5. Replace the container: `sudo podman rm -f cloud-console`, then the `podman run -d` command of step 5 with the new version.

On its first start the new version copies the database to `console.db.v1-<number>.bak` in the same folder, before changing
anything. If it cannot make the copy, it stops and changes nothing. To go back to the old version: stop the console, move
`console.db`, `console.db-wal` and `console.db-shm` somewhere safe, copy the `.bak` file to `console.db` (keeping owner
`10001`), and start the old version. Anything done since the upgrade is lost from the console's records.

**Undo:** `pveum user delete console@pve` removes the user, its token and its rights. Then `pveum role delete <name>` and `pveum pool delete <name>` (a pool must be empty).

## 2. Prepare the template

**Why:** the console copies this VM for every launch, so it checks the template before you can approve it. It must

- be a real template (`qm template` was run) in the pool `cloud-templates`;
- have **every** network card on `labnet`, not `vmbr0`;
- have a cloud-init drive and exactly one disk, on `vmpool`, that it boots from.

For the console to show a VM's IP address, the template also needs the **QEMU guest agent**: the package `qemu-guest-agent`
installed and enabled inside it, and `qm set <TEMPLATE_ID> --agent 1` on the node. Without it the page says "Not reported by
the VM"; everything else works. This has not been tried with the Rocky template.

`scripts/create-rocky-template.sh` puts the card on `vmbr0`. Change that afterwards:

```bash
qm set <TEMPLATE_ID> --net0 virtio,bridge=labnet,mtu=1
pveum pool modify cloud-templates --vms <TEMPLATE_ID>
qm config <TEMPLATE_ID>
```

Expected in the output: `net0: ...bridge=labnet...`, a `cloudinit` drive, `template: 1`, and no other `netN` line. `mtu=1` means "use the network's own
packet size" (1450 on `labnet`).

The script also uses a serial display (`--vga serial0`). It isn't known yet whether the browser screen works with that. If the screen stays black, set
the *template* to a normal display with `qm set <TEMPLATE_ID> --vga std` before launching new VMs.

## 3. Build the container (on the laptop, which has internet)

The laptop has an ARM processor and the servers are x86_64, so say explicitly which kind to build. Docker Desktop emulates the other kind; it's slower but works.

```powershell
cd console
docker buildx build --platform linux/amd64 -t cloud-console:1.1.0 --load .
docker image inspect cloud-console:1.1.0 --format "{{.Os}}/{{.Architecture}}"
```

Expected: `linux/amd64`. If it says `arm64`, stop: it won't run on the servers.

```powershell
docker save cloud-console:1.1.0 -o cloud-console-1.1.0.tar
certutil -hashfile cloud-console-1.1.0.tar SHA256
scp cloud-console-1.1.0.tar <USER>@<CONSOLE_HOST>:
```

On the console VM, compare the checksum (a damaged copy is hard to notice otherwise), then load it:

```bash
sudo dnf install -y podman openssl     # from the DVD repository
sha256sum cloud-console-1.1.0.tar
sudo podman load -i cloud-console-1.1.0.tar
```

## 4. Secrets and settings (on the console VM)

Run these one at a time. Every path is written in full on purpose, so nothing else on the machine can be changed by mistake.

```bash
sudo install -d -m 700 /etc/cloud-console
sudo install -d -m 700 -o 10001 -g 10001 /etc/cloud-console/secrets /var/lib/cloud-console
openssl rand -base64 32 | sudo tee /etc/cloud-console/secrets/app_secret >/dev/null       # encrypts VM passwords while a VM is being created
openssl rand -base64 18 | sudo tee /etc/cloud-console/secrets/admin_password >/dev/null   # first admin login; you must change it
sudo tee /etc/cloud-console/secrets/pve_token_secret >/dev/null                           # paste the token secret, Enter, then Ctrl+D
for f in app_secret admin_password pve_token_secret; do
  sudo chown 10001:10001 "/etc/cloud-console/secrets/$f"
  sudo chmod 400 "/etc/cloud-console/secrets/$f"
done
sudo ls -l /etc/cloud-console/secrets
```

Expected: three files, each `-r--------` and owned by `10001`.

(10001 is the user the program runs as inside the container. It isn't root on purpose.)

**Proxmox's certificate authority.** The console refuses to talk to a server it can't identify. Copy the cluster's CA certificate (it's public, not a secret):

```bash
scp root@<PVE_NODE_ADDRESS>:/etc/pve/pve-root-ca.pem /tmp/pve-root-ca.pem
sudo install -m 444 /tmp/pve-root-ca.pem /etc/cloud-console/secrets/pve-ca.pem
sudo openssl s_client -connect <PVE_NODE_ADDRESS>:8006 -verify_hostname <PVE_NODE_NAME> \
  -CAfile /etc/cloud-console/secrets/pve-ca.pem </dev/null | grep "Verify return code"
```

Expected: `Verify return code: 0 (ok)`. `hostname mismatch` means `<PVE_NODE_NAME>` isn't the name in the node's certificate.

**A certificate for the console itself.** Ask the data centre admin for one for `<CONSOLE_HOST>` and put it in place:

```bash
sudo install -m 400 -o 10001 -g 10001 <YOUR_CERTIFICATE_FILE> /etc/cloud-console/secrets/tls.crt
sudo install -m 400 -o 10001 -g 10001 <YOUR_KEY_FILE>         /etc/cloud-console/secrets/tls.key
```

Without HTTPS, passwords cross the campus network in readable form, so don't open the console to users without it.

Copy `console/.env.example` to `/etc/cloud-console/console.env` and fill in:

```ini
PUBLIC_URL=https://<CONSOLE_HOST>
TLS_CERT_FILE=/run/secrets/console/tls.crt
TLS_KEY_FILE=/run/secrets/console/tls.key
APP_SECRET_FILE=/run/secrets/console/app_secret
BOOTSTRAP_ADMIN_PASSWORD_FILE=/run/secrets/console/admin_password
PVE_API_URL=https://<PVE_NODE_NAME>:8006
PVE_CA_FILE=/run/secrets/console/pve-ca.pem
PVE_TOKEN_ID=console@pve!web
PVE_TOKEN_SECRET_FILE=/run/secrets/console/pve_token_secret
PVE_POOL=cloud-console
PVE_TEMPLATE_POOL=cloud-templates
PVE_STORAGE=vmpool
VM_NETWORK=labnet
```

`PUBLIC_URL` must be exactly what people type, because the console refuses requests that come from any other address.

## 5. Start it

**First, the preflight check.** It runs the program once, only reads from Proxmox, and removes the container again:

```bash
sudo podman run --rm --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges \
  --add-host <PVE_NODE_NAME>:<PVE_NODE_ADDRESS> \
  --env-file /etc/cloud-console/console.env \
  -v /etc/cloud-console/secrets:/run/secrets/console:ro,Z \
  cloud-console:1.1.0 node server/dist/preflight.js
```

Expected: lines starting with `PASS` or `WARN`, and `Result: 0 problems, ...`. What each `FAIL` means is in [connect.md, step 6](connect.md#6-run-the-check-preflight).
Fix them, then start the console:

```bash
sudo podman run -d --name cloud-console --restart=always \
  --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges \
  --add-host <PVE_NODE_NAME>:<PVE_NODE_ADDRESS> \
  -p 443:8443 --env-file /etc/cloud-console/console.env \
  -v /etc/cloud-console/secrets:/run/secrets/console:ro,Z \
  -v /var/lib/cloud-console:/data:Z \
  cloud-console:1.1.0
sudo podman logs cloud-console
sudo systemctl enable podman-restart          # start it again after a reboot
sudo firewall-cmd --permanent --add-service=https && sudo firewall-cmd --reload
```

`--read-only` and `--cap-drop ALL` mean that even if someone breaks into the program, there's little they can change. If a setting is wrong, the log names it (never its value) and the program stops.

## 6. First use, in this order

1. Open `https://<CONSOLE_HOST>`, log in as `admin` with the password from `admin_password`, and choose your own.
2. `sudo rm /etc/cloud-console/secrets/admin_password`, and remove the `BOOTSTRAP_ADMIN_PASSWORD_FILE` line from
   `console.env`. Then make the container again so it forgets the setting: `sudo podman rm -f cloud-console` and the `podman run` command of step 5.
   Your data is in `/var/lib/cloud-console` and is kept.
3. Templates: approve your template. If it's refused, the page lists what to fix.
4. Go through the [checks for the real cluster](testing.md#checks-to-do-on-the-real-cluster) with one test VM **before** adding any user.

## 7. Keep it healthy

**Changed `console.env`?** Podman reads it only when a container is *made*, so a restart isn't enough. Run `sudo podman rm -f cloud-console`, then step 5's `podman run` again.

**Nightly backup warning.** The cluster's 02:00 job backs up **every** VM, so it will include all student VMs, over slow storage, and
a VM is locked while it's being backed up. Decide before opening the console: keep that, or limit the job to chosen VMs.

**Back up the console** (all users, limits and VM ownership are in one file). Stopping it for a few seconds gives a clean copy; VMs keep running:

```bash
sudo podman stop cloud-console
sudo tar czf /root/cloud-console-$(date +%F).tgz -C /var/lib cloud-console
sudo podman start cloud-console
```

Copy the archive off the machine. Keep `app_secret` too, but somewhere else.

**A failed task left a lock** (`qm config <id>` shows a `lock:` line and nothing is running for that VM): look at the VM in
Proxmox first. Only then `qm unlock <id>`. Never for VM 101. If the failed task was a rollback, tell the owner to roll back to the same snapshot again before pressing Start. The disks may be half changed.

**Update:** back up, load the new image, run the preflight check with it (step 5), then `sudo podman rm -f cloud-console` and start the new version (step 5). To go back, use the old version and the backup.

**Replace the token** (if it may have leaked). Stop the console first; otherwise a VM being copied at that moment fails, because its token stops working:

1. `sudo podman stop cloud-console`
2. On the Proxmox node: `pveum user token remove console@pve web`, then the token and rights commands of step 1 again.
3. Save the new secret with the `pve_token_secret` commands of step 4.
4. `sudo podman start cloud-console`. Unfinished work continues.

## Security groups and the cluster firewall (the data centre admin's decision)

A VM's security group is written to that VM's own firewall in Proxmox. **These rules do nothing until the firewall is on for
the whole cluster** (Datacenter level). The console only reads that switch and never changes it.

Do not switch it on by following this guide. On a running cluster it can cut off SSH, the Proxmox web page, and the traffic
between nodes that `labnet` needs (VXLAN, UDP port 4789), all at once. Ask the data centre admin. If they decide to do it,
they should be on site with access to the servers' consoles, with rules prepared for those three first. There is deliberately
no command for it here.

Until then the Security tab says that the rules are saved but not active.

## 8. If something goes wrong

| What you see | Likely cause | What to do |
|---|---|---|
| Console stops at start | A setting is missing or wrong | `podman logs` names the variable |
| "The servers aren't answering" | Wrong node name, CA file, token, or node down | Run the preflight check of step 5; it says which |
| Login says the address is wrong | `PUBLIC_URL` differs from the browser's address | Make them equal in `console.env`, then make the container again (section 7) |
| Copy fails with "command timed out" | Storage too slow | Check the 100 Mbit/s links; try again when quiet |
| "Needs an admin" | The console couldn't prove a leftover VM is its own | Look at that VM ID in Proxmox; remove it by hand **only if** its name matches and it's in the console's number range; then press Delete in the console |
| A VM stays "busy" for hours with no progress | An internal error stopped its job | `sudo podman restart cloud-console`; it picks the job up again |
| "Deletion failed" for a VM that is already gone | Someone removed it in Proxmox, and another VM now has its number | Safe but permanent in v1: the console won't touch a VM it can't identify. The entry keeps counting towards that user's limits, so raise them by one VM |
| "The console cannot tell whether this happened" | The console lost touch right after asking for a reboot or reset, and won't ask twice | Look at the VM; press the button again if it didn't happen |
| "The VM's firewall in Proxmox does not match this security group" | A rollback, restore or save did not finish writing it | Press "Save security group". The console also applies it before Start and Reboot, and refuses to start if it can't. It cannot do that when Proxmox starts the VM itself (start at boot). So a rollback or restore switches start at boot off first and on again only when the VM is in order, switching it on runs the same checks as Start, and the page shows the real setting. A few seconds remain between the end of the Proxmox task and that first change, longer if the console is stopped just then: if the server restarts in that moment, Proxmox can start the VM unfiltered |
| "The VM's processors or memory differ" | Someone gave it more in Proxmox | Shut it down and choose "Change size" |
| "Restoring failed" and the VM "Needs an admin" | A restore began and failed. Proxmox removes the old disks early, so they may be missing or incomplete, even if `qm config` still lists them | Do not start it, and set **Start at boot** to No in its Options in Proxmox. First make sure no task is running for that VM. If `qm config <id>` then shows a lock, `qm unlock <id>` (never 101). The console cannot take this VM back. To save the data, restore a backup in Proxmox **under a new VM number**, outside the console's range and pool, with its network card checked (and Start at boot off) before it is started. Then remove the broken VM in Proxmox and press Delete in the console. The backup files stay in storage and are listed in the activity log. Don't press Delete while the VM still exists: it removes its good backups first, and is refused if the console no longer recognises the VM |
| "Rolling back to the snapshot failed" and the VM "Needs an admin" | The server went off during the rollback, so the disks may be half changed | Do not start it, and set **Start at boot** to No in Proxmox. The console cannot take this VM back. To save the data, restore a backup under a new VM number as in the row above; or, once the server is back and no task is running, roll back to the same snapshot **in Proxmox** and make a full clone under a new VM number, with the same precautions. Then remove the broken VM in Proxmox and press Delete in the console |
| Backups of all users stay queued | A restore or rollback runs or hangs; only one of these and of backups runs at a time | Look at that task in Proxmox. Stopping it leaves that VM broken. If its server is off, the console gives up by itself once, for 30 minutes in a row, it could not read the task and Proxmox listed the server as off or did not list it; the VM then "Needs an admin" and the others go on. The 30 minutes start again after a console restart. It never gives up while Proxmox cannot be reached at all, so not when the server that is off is the one in `PVE_API_URL`. If the console never got the task's number (the reply was lost), it instead waits up to `BACKUP_TIMEOUT_MINUTES` for a restore, or `CLONE_TIMEOUT_MINUTES` for a rollback |
| "The server doing this is off" | The console stopped waiting for a restore or rollback. Nothing was sent again, but the task may not have ended | Bring the server back, or remove it from the cluster. Then check that no task is running for that VM and follow the "Restoring failed" or "Rolling back" row. Save the data first, as those rows describe: Delete removes the VM's backups. Delete works once the VM or its server is back (`qm unlock <id>` first if it shows a lock, never 101). Pressed while the server is still off, it ends as "Deletion failed" after about 30 minutes; press it again later |
| Delete fails because of backups (the right on the backup storage was withdrawn, or the storage was removed) | The console removes a VM's backups before the VM and no longer can | An **administrator** presses Delete again and ticks "Leave its backups in storage". The files are listed in the activity log as "Backups left in storage"; remove them in Proxmox. By hand instead: give the right or storage back and press Delete |
| The activity log says "Backups left in storage" | A VM was removed in Proxmox first, or an administrator deleted it and left the backups | An admin removes the listed files under the storage's Backups in Proxmox, after checking the VM number |
| "Not allowed to do this" | The token is missing a right | Run the preflight check |
| VM has no network address | `labnet` has no DHCP server | Expected for now. The VM screen still works |
