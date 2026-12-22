# User guide

Lab Cloud lets you make your own computers ("virtual machines", VMs) on the lab's servers and use them from your browser.

## First login

An admin gives you a user name and a temporary password. You must choose your own password (12 characters or more) before you can do anything else.
Forgot it later? Ask an admin for a new temporary one.

## Make a VM

1. Press **Launch a VM**.
2. **Name:** small letters, digits and hyphens, such as `web-server`.
3. **Template:** the ready-installed system your VM starts from.
4. **Size:** start small. You can't change it later in this version.
5. **Login:** the user name and password for *inside the VM*. They're separate from your Lab Cloud account. **Remember the password:** nobody can look it up.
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
| Start | Switches it on again |
| Delete | Removes the VM and everything on its disk, for good |

## Your limits

Each user has a number of VM slots, and an amount of processors, memory and disk. **Stopped VMs still count**, because their disk still takes space. Delete what you don't need.

## Good to know

- VMs are on an isolated lab network. In this version they have no internet and may have no network address.
- Don't count on backups. Keep copies of important work elsewhere.
- Admins can stop or delete your VM but can't open its screen here. They do run the servers, though, so don't store anything very private.
- Everything you do is written to an activity log.
