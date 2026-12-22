// A VM's own firewall: options, and rules where a new one goes to the top.
import { createHash } from 'node:crypto';
import { ApiError, badParam } from './errors.js';
import type { VmCall } from './snapshots.js';
import type { SimFirewall } from './state.js';

const RULE_KEYS = ['type', 'action', 'enable', 'proto', 'dport', 'source', 'comment'];
const OPTION_KEYS = ['enable', 'policy_in', 'policy_out', 'macfilter', 'dhcp', 'ndp', 'radv'];

function isBlockStart(source: string): boolean {
  const [address = '', bits] = source.split('/');
  if (bits === undefined) return true;
  const value = address.split('.').reduce((n, part) => n * 256 + Number(part), 0);
  return value % 2 ** (32 - Number(bits)) === 0;
}

export const emptyFirewall = (): SimFirewall => ({ options: {}, rules: [] });

/** undefined if the address is not about the firewall. */
export function firewallRoute(c: VmCall): unknown {
  const m = /^\/firewall\/(options|rules)(?:\/(\d+))?$/.exec(c.sub);
  if (!m) return undefined;
  const { vm, method, params } = c;
  const [, what, pos] = m;
  const firewall = (vm.firewall ??= emptyFirewall());
  const digest = () => createHash('sha1').update(JSON.stringify(firewall.rules)).digest('hex');
  const change = () => c.requirePriv(`/vms/${vm.vmid}`, 'VM.Config.Network');

  if (what === 'options' && !pos) {
    if (method === 'GET') return { ...firewall.options };
    if (method === 'PUT') {
      change();
      for (const [key, value] of params) {
        if (!OPTION_KEYS.includes(key)) throw badParam(key, 'property is not defined in schema');
        firewall.options[key] = value;
      }
      return null;
    }
  }
  if (what === 'rules' && !pos) {
    if (method === 'GET') return firewall.rules.map((rule, i) => ({ ...rule, pos: i, digest: digest() }));
    if (method === 'POST') {
      change();
      for (const key of params.keys()) if (!RULE_KEYS.includes(key)) throw badParam(key, 'property is not defined in schema');
      if (!params.has('type') || !params.has('action')) throw badParam('type', 'property is missing and it is not optional');
      // Proxmox's address parser refuses a block with bits set beyond its prefix.
      const source = params.get('source');
      if (source !== undefined && !isBlockStart(source)) throw badParam('source', `invalid format - ${source}`);
      firewall.rules.unshift({ ...Object.fromEntries(params), enable: Number(params.get('enable') ?? 0) });
      return null;
    }
  }
  if (what === 'rules' && pos && method === 'DELETE') {
    change();
    if (params.has('digest') && params.get('digest') !== digest()) {
      throw new ApiError(500, 'detected modified configuration - file changed by other user? Try again.');
    }
    if (!firewall.rules[Number(pos)]) throw new ApiError(500, `no rule at position ${pos}`);
    firewall.rules.splice(Number(pos), 1);
    return null;
  }
  throw new ApiError(501, `Method '${method} ${c.sub}' not implemented`);
}
