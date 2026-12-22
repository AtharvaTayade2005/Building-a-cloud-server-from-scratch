# User guide

Lab Cloud lets you make your own computers ("virtual machines", VMs) on the lab's servers and use them from your browser.

## First login

An admin gives you a user name and a temporary password. You must choose your own password (12 characters or more) before you can do anything else.
Forgot it later? Ask an admin for a new temporary one.

## Make a VM

1. Press **Launch a VM**.
2. **Name:** small letters, digits and hyphens, such as `web-server`.
3. **Template:** the ready-installed system your VM starts from.
4. **Size:** start small. You can change processors and memory later while the VM is off.
5. **Login:** the user name and password for *inside the VM*, and any saved SSH keys you tick. They're separate from your Lab Cloud account. **Remember the password:** nobody can look it up.
6. **Launch VM.**

Creating can take many minutes, because a whole system disk is copied and the lab's storage is slow. VMs are made one at a time, so you may see "Number 2 in line".
You can close the page.

## Use it

**Open screen** shows the VM's screen. Click it, then type. Log in with the VM's user name and password. When you're done, run `exit` in the VM, so nobody can continue
where you stopped.

| Button | What it does |
|---|---|
| Shut down | Asks the VM to switch itself off. Use this normally |
| Force stop | Like pulling the power cable. Unsaved work is lost |
| Reboot | Asks the VM to switch off and on again |
| Start | Switches it on again |
| More → Reset | Like the reset button. Unsaved work is lost |
| More → Pause / Resume | Freezes the VM and lets it go on where it was |
| More → Change size | Other processors and memory. Shut the VM down first |
| More → Start at boot | Whether it starts by itself when its server is switched on |
| Delete | Removes the VM, its disks and its backups, for good |

The **Details** tab shows the VM's address (if its system reports it) and lets you write notes and tags, which only this console
keeps. **Monitoring** shows graphs of processor, memory, network and disk. **Activity** shows what was done to the VM.

## Disks

The **Storage** tab lists the VM's disks. You can add up to 4 more, make a disk bigger (never smaller) and remove one you
added. A new disk is empty: inside the VM you still have to format and mount it. Delete snapshots before changing disks.

## Security group

The **Security** tab says which connections may come *in* to your VM. Add a rule (for example TCP, port 22, for SSH), tick
"Block incoming connections, except those the rules allow", and press **Save security group**. If the page says the cluster
firewall is off, your rules are saved but block nothing yet.

## Snapshots and backups

| | Snapshot | Backup |
|---|---|---|
| What it is | A mark of what the disks hold now | A full copy of the disks |
| Speed | Quick | Slow |
| Use it | Before trying something risky | To go back after something broke the VM |
| Going back | **Roll back** (VM shut down) | **Restore** (VM shut down, no snapshots) |

Going back throws away everything written since. Both ask you to type the VM's name. The VM keeps its current size and
settings, and stays off until you start it. If they could not be put back completely, **Start at boot** is left off; the page shows it. Backups are only there if your administrator switched them on.

## SSH keys

On the **SSH keys** page, save your public key once and tick it when you launch. Make one on your own computer with
`ssh-keygen -t ed25519`; paste only the file that ends in `.pub`. Keys are put in when a VM is made, not into existing VMs.

## Your limits

Each user has a number of VM slots, snapshots and backups, and an amount of processors, memory and disk. **Stopped VMs still count**, because their disk still takes space. Delete what you don't need.

## Good to know

- VMs are on an isolated lab network. For now they have no internet and may have no network address.
- Keep copies of important work outside the VM. Backups here may sit on the same physical disks as the VM, and deleting the VM
  deletes them.
- Admins can stop or delete your VM but can't open its screen here. They do run the servers, though, so don't store anything very private.
- Everything you do is written to an activity log.
