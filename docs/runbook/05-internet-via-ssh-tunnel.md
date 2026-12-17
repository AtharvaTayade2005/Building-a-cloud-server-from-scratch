# 05 – Internet for the servers via an SSH reverse tunnel

## The problem

| Test from a server | Result |
|--------------------|--------|
| DNS (`getent hosts download.proxmox.com`) | Works |
| Direct internet | Connection timed out |
| IIT proxy `10.201.23.19:80` | Connection timed out |

The data-centre network blocks the servers from going out. The **laptop** can reach both the
internet (campus network) and the servers (SSH), so it acts as the bridge.

## How it works

```
 pve1: apt --> 127.0.0.1:8899 ──(SSH reverse tunnel)──> laptop 127.0.0.1:8899 (proxy.py) --> internet
```

Concept details: [networking §6](../concepts/02-networking-and-ips.md#6-the-ssh-reverse-tunnel-conceptually).

## One-time setup on each server

```bash
echo 'Acquire::http::Proxy "http://127.0.0.1:8899";'  >  /etc/apt/apt.conf.d/80proxy
echo 'Acquire::https::Proxy "http://127.0.0.1:8899";' >> /etc/apt/apt.conf.d/80proxy
echo 'Acquire::ForceIPv4 "true";' > /etc/apt/apt.conf.d/99force-ipv4
```

| Line | Meaning |
|------|---------|
| `Acquire::http::Proxy` | apt sends HTTP downloads through this proxy |
| `Acquire::https::Proxy` | Same for HTTPS |
| `>` / `>>` | Create or overwrite the file / append to it |

Also, in the web UI: **Datacenter → Options → HTTP proxy** = `http://127.0.0.1:8899`.
Proxmox's own downloads (Ceph install, "Download from URL", appliance templates) use this setting.

## Each time downloads are needed (on the laptop)

Window 1, the proxy (the `pip install` is needed only once):

```bat
pip install proxy.py
python -m proxy --hostname 127.0.0.1 --port 8899
```

Windows 2–4, one SSH tunnel per server (keep them all open):

```bat
ssh -R 8899:127.0.0.1:8899 root@10.195.162.106
ssh -R 8899:127.0.0.1:8899 root@10.195.162.107
ssh -R 8899:127.0.0.1:8899 root@10.195.162.108
```

| Part | Meaning |
|------|---------|
| `-R 8899:127.0.0.1:8899` | Open port 8899 on the **server**; forward what arrives there to `127.0.0.1:8899` on the **laptop** |
| `root@10.195.162.10x` | Log in to that server (this also gives a normal shell) |

## Test (inside one of the SSH windows)

```bash
curl -I -x http://127.0.0.1:8899 http://download.proxmox.com     # expect: HTTP/1.1 200 OK
apt update
```

## Limits

- It only works while proxy.py **and** the SSH window are open.
- Speed is limited by the laptop's connection.
- Long-term fix: **ask the admin** to let 10.195.162.106–108 reach the IIT proxy
  `10.201.23.19:80`. Then point `80proxy` and Datacenter → HTTP proxy at
  `http://10.201.23.19:80` and the laptop isn't needed any more.
