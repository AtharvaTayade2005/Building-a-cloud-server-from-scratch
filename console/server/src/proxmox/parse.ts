// Small readers for Proxmox's "key=value,key=value" strings.
import type { VmConfig } from './types.js';

export function parseNet(value: string): { model: string; bridge?: string } {
  let model = '';
  let bridge: string | undefined;
  for (const [i, part] of value.split(',').entries()) {
    const [key = '', v] = part.split('=');
    if (key === 'bridge') bridge = v;
    else if (key === 'model') model = v ?? '';
    else if (i === 0) model = key;
  }
  return bridge === undefined ? { model } : { model, bridge };
}

export function listNets(c: VmConfig): { name: string; model: string; bridge?: string }[] {
  return Object.keys(c)
    .filter((k) => /^net\d+$/.test(k))
    .map((name) => ({ name, ...parseNet(String(c[name])) }));
}

export interface Disk {
  name: string;
  storage: string;
  sizeGb: number;
  isCdrom: boolean;
  isCloudInit: boolean;
}

const UNIT_GB: Record<string, number> = { '': 1 / 1024 ** 3, K: 1 / 1024 ** 2, M: 1 / 1024, G: 1, T: 1024 };

export function findDisks(c: VmConfig): Disk[] {
  const disks: Disk[] = [];
  for (const [name, raw] of Object.entries(c)) {
    if (!/^(scsi|virtio|sata|ide|efidisk|tpmstate|unused)\d+$/.test(name)) continue;
    const value = String(raw);
    const volume = value.split(',')[0] ?? '';
    const size = /(?:^|,)size=(\d+(?:\.\d+)?)([KMGT]?)(?:,|$)/.exec(value);
    disks.push({
      name,
      storage: volume.includes(':') ? (volume.split(':')[0] as string) : '',
      sizeGb: size ? Number(size[1]) * (UNIT_GB[size[2] ?? ''] as number) : 0,
      isCdrom: /(^|,)media=cdrom(,|$)/.test(value),
      isCloudInit: volume.includes('cloudinit'),
    });
  }
  return disks;
}

/** Disks that hold data, as opposed to CD drives and the cloud-init drive. */
export const dataDisks = (c: VmConfig) => findDisks(c).filter((d) => !d.isCdrom && !d.isCloudInit);

/** Data disks that are plugged in (not the ones left over as "unused"). */
export const attachedDisks = (c: VmConfig) => dataDisks(c).filter((d) => /^(scsi|virtio|sata|ide)\d+$/.test(d.name));

/** The volume a disk line points to, for example "vmpool:vm-5000-disk-1". */
export const volumeOf = (value: string | number | undefined): string => String(value ?? '').split(',')[0] ?? '';

/** The disks named in the boot order, for example "order=scsi0;net0". */
export function bootDisks(c: VmConfig): string[] {
  const order = /(?:^|,)order=([^,]*)/.exec(String(c['boot'] ?? ''))?.[1] ?? '';
  const named = order.split(';').filter((n) => /^(scsi|virtio|sata|ide)\d+$/.test(n));
  return named.length > 0 ? named : c['bootdisk'] ? [String(c['bootdisk'])] : [];
}

/**
 * The card's line with its firewall switched on; the MAC address and every other setting stay. A line that already
 * has the flag is returned as it is: Proxmox prints the settings in its own order, so comparing text must not
 * depend on where the flag stands.
 */
export function withFirewall(net: string): string {
  const parts = net.split(',');
  if (parts.includes('firewall=1')) return net;
  return [...parts.filter((part) => !part.startsWith('firewall=')), 'firewall=1'].join(',');
}

/** Memory in MB. Proxmox writes "2048" or "current=2048"; 512 is its default. */
export function memoryMb(c: VmConfig): number {
  const m = /^(?:current=)?(\d+)(?:,|$)/.exec(String(c['memory'] ?? 512));
  return m ? Number(m[1]) : NaN;
}

export const coresOf = (c: VmConfig): number => Number(c['cores'] ?? 1) * Number(c['sockets'] ?? 1);

/** Proxmox wants SSH keys URL-encoded inside the (already encoded) form body. */
export const encodeSshKeys = (keys: string) => encodeURIComponent(keys);

export const taskSucceeded = (exit: string) => exit === 'OK' || /^WARNINGS: \d+$/.test(exit);
