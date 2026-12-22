# How the console reaches Proxmox

![Lab Cloud console and the Proxmox web UI](./proxmox-connection.png)

**Features.** The console now also has disks, snapshots, security groups, backups and a cluster page. All of them
use the same single arrow, with the same limited token, and all are tested against the simulator only.

**What it shows.** The Proxmox web UI and our console are two separate doors to the same Proxmox API. The
Proxmox web UI works today. Our console has only been connected to the simulator (state on 22 Dec 2026).
The way to make the real connection is written down in [connect.md](../connect.md), with a read-only check command (preflight). Neither
has been run against the real cluster.

**Why this type.** A top-to-bottom graph (GraphViz) shows two paths meeting at one API. A sequence diagram would show
the order of messages, but not what is connected and what isn't.

**How to read it.** Green works on the real cluster. Amber is the test stand-in. The dashed red arrow is built but has
never been tried on the real cluster. The labels say the same, so the colours aren't needed to understand it.

**Assumption.** The admin logs in to Proxmox as `root`; another Proxmox admin account works the same way.

**To change it,** edit `proxmox-connection.dot` and render it with GraphViz:
`dot -Tsvg proxmox-connection.dot -o proxmox-connection.svg`, and the same with `-Tpng`.
The red arrow stays until a preflight run on the real cluster passes.
