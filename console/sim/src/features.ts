// Answers about a running VM: usage, history graphs and the guest agent.
import { GIB, memoryBytes, type SimVm } from './state.js';

export function usageOf(vm: SimVm) {
  if (vm.status !== 'running') return { uptime: 0, cpu: 0, mem: 0, maxmem: memoryBytes(vm) };
  const uptime = Math.floor((Date.now() - (vm.startedAt ?? Date.now())) / 1000);
  return { uptime, cpu: 0.07, mem: Math.round(memoryBytes(vm) * 0.42), maxmem: memoryBytes(vm) };
}

const SPAN_SECONDS = { hour: 3600, day: 86_400, week: 604_800, month: 2_592_000 } as const;
export type Timeframe = keyof typeof SPAN_SECONDS;
export const isTimeframe = (value: string): value is Timeframe => Object.hasOwn(SPAN_SECONDS, value);

/** Made-up but steady graphs, with a gap as Proxmox leaves while a VM is off. */
export function rrdData(vm: SimVm, timeframe: Timeframe) {
  const points = 60;
  const step = SPAN_SECONDS[timeframe] / points;
  const now = Math.floor(Date.now() / 1000);
  return Array.from({ length: points }, (_, i) => {
    const time = Math.round(now - (points - 1 - i) * step);
    const off = (i >= 20 && i < 26) || (vm.status !== 'running' && i >= points - 3);
    if (off) return { time, maxmem: memoryBytes(vm) };
    const wave = (period: number) => (Math.sin(i / period) + 1) / 2;
    return {
      time,
      cpu: 0.04 + 0.3 * wave(4),
      mem: memoryBytes(vm) * (0.35 + 0.2 * wave(9)),
      maxmem: memoryBytes(vm),
      netin: 2000 + 90_000 * wave(5),
      netout: 1000 + 30_000 * wave(3),
      diskread: 500 + (GIB / 4096) * wave(7),
      diskwrite: 500 + (GIB / 8192) * wave(6),
    };
  });
}

/** The answer of the guest agent's network-get-interfaces. */
export function agentInterfaces(vm: SimVm) {
  const addresses = vm.agent?.addresses ?? [`192.168.100.${(vm.vmid % 250) + 1}`, 'fe80::be24:11ff:fe00:1'];
  const card = (name: string, list: string[]) => ({
    name,
    'ip-addresses': list.map((ip) => ({ 'ip-address': ip, 'ip-address-type': ip.includes(':') ? 'ipv6' : 'ipv4', prefix: 24 })),
  });
  return { result: [card('lo', ['127.0.0.1', '::1']), card('eth0', addresses)] };
}
