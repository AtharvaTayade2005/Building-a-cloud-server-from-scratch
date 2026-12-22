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
| Delete | Removes the VM and everything on its disk, for good |

The **Details** tab shows the VM's address (if its system reports it) and lets you write notes and tags, which only this console
keeps. **Monitoring** shows graphs of processor, memory, network and disk. **Activity** shows what was done to the VM.

## SSH keys

On the **SSH keys** page, save your public key once and tick it when you launch. Make one on your own computer with
`ssh-keygen -t ed25519`; paste only the file that ends in `.pub`. Keys are put in when a VM is made, not into existing VMs.

## Your limits

Each user has a number of VM slots, and an amount of processors, memory and disk. **Stopped VMs still count**, because their disk still takes space. Delete what you don't need.

## Good to know

- VMs are on an isolated lab network. In this version they have no internet and may have no network address.
- Don't count on backups. Keep copies of important work elsewhere.
- Admins can stop or delete your VM but can't open its screen here. They do run the servers, though, so don't store anything very private.
- Everything you do is written to an activity log.
