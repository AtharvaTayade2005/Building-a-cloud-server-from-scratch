// Security groups: exactly the stored rules in the VM's firewall, whatever goes wrong on the way.
import { describe, expect, it } from 'vitest';
import type { Firewall, FirewallRule } from '../src/api-types.js';
import { ended, run, sent, waitFor, withVm, type Client, type Stack } from './helpers.js';

const rule = (ports: string | null, extra: Partial<FirewallRule> = {}): FirewallRule => ({ protocol: 'tcp', ports, source: null, comment: '', ...extra });
const get = async (c: Client, id: string) => (await c.get<Firewall>(`/api/vms/${id}/firewall`)).body;
const save = (stack: Stack, c: Client, id: string, rules: FirewallRule[], enabled = true) => run(stack, c, id, 'firewall', { enabled, rules });
/** What Proxmox holds, one line per rule, first rule first. */
const rules = (stack: Stack, id: string) => (stack.simVm(id)!.firewall?.rules ?? []).map((r) => [r['proto'], r['dport'] ?? '*', r['source'] ?? '*'].join(' '));
const card = (stack: Stack, id: string) => String(stack.simVm(id)!.config['net0']);
/** The settings of a card line by name; the order Proxmox prints them in does not matter. */
const settings = (line: string) => Object.fromEntries(line.split(',').map((part) => part.split('=')));

const SSH = rule('22', { comment: 'SSH' });
const WEB = rule('8000-8100', { source: '192.168.0.0/16' });
const PING: FirewallRule = { protocol: 'icmp', ports: null, source: null, comment: '' };

describe('security groups', () => {
  it('FW1 puts exactly the new list into Proxmox, in order, with the MAC filter on', async () => {
    const { stack, bob, id } = await withVm();
    const before = card(stack, id);
    await save(stack, bob, id, [SSH, WEB]);
    expect(rules(stack, id)).toEqual(['tcp 22 *', 'tcp 8000:8100 192.168.0.0/16']);
    expect(await save(stack, bob, id, [PING, rule('443')])).toMatchObject({ state: 'running', job: null, error: null });
    expect(rules(stack, id)).toEqual(['icmp * *', 'tcp 443 *']);
    expect(stack.simVm(id)!.firewall!.options).toMatchObject({ enable: '1', policy_in: 'DROP', policy_out: 'ACCEPT', macfilter: '1', dhcp: '1' });
    // Every setting and the MAC address (the value of "virtio") stay; only the flag is new.
    expect(settings(card(stack, id))).toEqual({ ...settings(before), firewall: '1' });
    expect(await get(bob, id)).toEqual({ enabled: true, rules: [PING, rule('443')], clusterFirewall: null, applied: true });
  });

  it('keeps comments here and stores "anywhere" as no source', async () => {
    const { stack, bob, id } = await withVm();
    await save(stack, bob, id, [rule('22', { source: '0.0.0.0/0', comment: 'from "home"' })]);
    expect((await get(bob, id)).rules).toEqual([rule('22', { comment: 'from "home"' })]);
    expect(stack.mutations().some((r) => JSON.stringify(r.values).includes('home'))).toBe(false);
  });

  it('says whether the cluster firewall is on, when allowed to look', async () => {
    const { stack, bob, id } = await withVm({ sim: { audit: true } });
    expect(await get(bob, id)).toEqual({ enabled: false, rules: [], clusterFirewall: false, applied: null });
    stack.sim.state.clusterFirewall = true;
    expect((await get(bob, id)).clusterFirewall).toBe(true);
  });

  it.each(['/firewall/rules', '/firewall/options'])('FW2 a lost reply at "%s" still ends with the exact list', async (match) => {
    const { stack, bob, id } = await withVm();
    await save(stack, bob, id, [SSH]);
    stack.sim.control.inject({ kind: 'reply_lost', match, times: 2 });
    expect(await save(stack, bob, id, [SSH, WEB, rule('443')])).toMatchObject({ job: null });
    expect(rules(stack, id)).toEqual(['tcp 22 *', 'tcp 8000:8100 192.168.0.0/16', 'tcp 443 *']);
  });

  it('FW2 a console killed between two rules ends with the exact list', async () => {
    const { stack, bob, id } = await withVm();
    stack.sim.control.inject({ kind: 'slow', method: 'POST', match: '/firewall/rules', ms: 200 });
    await bob.post(`/api/vms/${id}/firewall`, { enabled: true, rules: [SSH, WEB] });
    await waitFor(() => sent(stack, '/firewall/rules', 'POST') === 1);
    await stack.restart();
    expect(await ended(stack, bob, id)).toMatchObject({ job: null });
    expect(rules(stack, id)).toEqual(['tcp 22 *', 'tcp 8000:8100 192.168.0.0/16']);
  });

  it('FW3 refuses names, bad ports, ping with ports and too many rules', async () => {
    const { stack, bob, id } = await withVm();
    const before = stack.mutations().length;
    const bad = [
      [rule('22', { source: '+dc/x' })], [rule('22', { source: 'dc/x' })], [rule('22', { source: '192.168.0.0/33' })], [rule('22', { source: '::1' })],
      // Host bits: Proxmox refuses these.
      [rule('22', { source: '192.168.1.5/24' })], [rule('22', { source: '172.16.0.1/12' })],
      [rule('0')], [rule('9-1')], [rule('65536')], [rule('22,80')], [{ ...PING, ports: '1' }], Array.from({ length: 21 }, () => SSH),
    ];
    for (const list of bad) {
      const res = await bob.post(`/api/vms/${id}/firewall`, { enabled: true, rules: list });
      expect([JSON.stringify(list[0]), res.status]).toEqual([JSON.stringify(list[0]), 400]);
    }
    expect(stack.mutations()).toHaveLength(before);
    expect((await get(bob, id)).rules).toEqual([]);
  });

  it('R9 says which block to use, and treats any /0 as anywhere', async () => {
    const { stack, bob, id } = await withVm();
    await save(stack, bob, id, [SSH]);
    const res = await bob.post(`/api/vms/${id}/firewall`, { enabled: true, rules: [rule('22', { source: '192.168.1.5/24' })] });
    expect([res.status, res.body.error.message]).toEqual([400, expect.stringContaining('Use 192.168.1.0/24')]);
    expect(rules(stack, id)).toEqual(['tcp 22 *']);
    await save(stack, bob, id, [rule('80', { source: '1.2.3.4/0' })]);
    expect(rules(stack, id)).toEqual(['tcp 80 *']);
  });

  it('FW4 turning it off allows everything in, keeps the MAC filter and remembers the rules', async () => {
    const { stack, bob, id } = await withVm();
    await save(stack, bob, id, [SSH]);
    await save(stack, bob, id, [SSH], false);
    expect(rules(stack, id)).toEqual([]);
    expect(stack.simVm(id)!.firewall!.options).toMatchObject({ enable: '1', policy_in: 'ACCEPT', macfilter: '1' });
    expect(card(stack, id)).toContain('firewall=1');
    expect((await get(bob, id)).rules).toEqual([SSH]);
  });

  it('a card on another network is not rewritten', async () => {
    const { stack, bob, id } = await withVm();
    stack.sim.control.patch(stack.vmid(id), { config: { net0: 'virtio=BC:24:11:00:00:09,bridge=vmbr0' } });
    const before = stack.mutations().length;
    expect((await save(stack, bob, id, [SSH])).job?.error?.code).toBe('NETWORK_NOT_ALLOWED');
    expect(stack.mutations()).toHaveLength(before);
  });

  it('a locked VM and a missing right are named', async () => {
    const { stack, bob, id } = await withVm();
    stack.sim.control.patch(stack.vmid(id), { lock: 'backup' });
    expect((await save(stack, bob, id, [SSH])).job?.error?.code).toBe('VM_LOCKED');
    stack.sim.control.patch(stack.vmid(id), { lock: null });
    stack.sim.control.setAcl('/pool/console', ['VM.Audit', 'Pool.Audit']);
    expect((await save(stack, bob, id, [SSH])).job?.error?.code).toBe('MISSING_PERMISSION');
  });

  /** A snapshot from before the first save: going back to it leaves the card without its firewall flag. */
  async function unfiltered(startAtBoot = false) {
    const env = await withVm();
    const { stack, bob, id, stop } = env;
    if (startAtBoot) await run(stack, bob, id, 'start-at-boot', { enabled: true });
    await run(stack, bob, id, 'snapshots', { label: 'before' });
    await save(stack, bob, id, [SSH]);
    await stop();
    const all = stack.sim.state.acl.get('/pool/console')!.privs;
    // The rollback works, but writing the security group back afterwards is refused.
    stack.sim.control.setAcl('/pool/console', all.filter((p) => p !== 'VM.Config.Network'));
    stack.simVm(id)!.firewall = { options: {}, rules: [] };
    const item = (await bob.get(`/api/vms/${id}/snapshots`)).body.items[0].id;
    expect((await run(stack, bob, id, `snapshots/${item}/rollback`, { confirmName: 'web' })).job?.error?.code).toBe('MISSING_PERMISSION');
    expect(card(stack, id)).not.toContain('firewall=1');
    return { ...env, restoreRights: () => stack.sim.control.setAcl('/pool/console', all) };
  }

  it('R5 a VM whose security group cannot be applied is not started, and the page says so', async () => {
    const { stack, bob, id } = await unfiltered();
    expect((await get(bob, id)).applied).toBe(false);
    const starts = sent(stack, '/status/start');
    const vm = await run(stack, bob, id, 'start');
    expect(vm).toMatchObject({ state: 'stopped', job: { error: { code: 'MISSING_PERMISSION' } } });
    expect(sent(stack, '/status/start')).toBe(starts);
  });

  it('R5 starting applies the security group first', async () => {
    const { stack, bob, id, restoreRights } = await unfiltered();
    restoreRights();
    expect(await run(stack, bob, id, 'start')).toMatchObject({ state: 'running', job: null });
    expect(card(stack, id)).toContain('firewall=1');
    expect(rules(stack, id)).toEqual(['tcp 22 *']);
    expect((await get(bob, id)).applied).toBe(true);
  });

  it('R5 a reboot applies the security group first', async () => {
    const { stack, bob, id } = await withVm();
    await save(stack, bob, id, [SSH]);
    stack.simVm(id)!.firewall = { options: {}, rules: [] };
    expect((await get(bob, id)).applied).toBe(false);
    expect(await run(stack, bob, id, 'reboot')).toMatchObject({ job: null });
    expect(rules(stack, id)).toEqual(['tcp 22 *']);
  });

  it('R5 a token with only the rights of version 1 starts a VM with or without a security group', async () => {
    const { stack, bob, id, stop } = await withVm();
    const newer = ['VM.Snapshot', 'VM.GuestAgent.Audit', 'VM.Backup'];
    stack.sim.control.setAcl('/pool/console', stack.sim.state.acl.get('/pool/console')!.privs.filter((p) => !newer.includes(p)));
    await stop();
    expect(await run(stack, bob, id, 'start')).toMatchObject({ state: 'running', job: null });
    expect(sent(stack, '/firewall/options')).toBe(0);
    await save(stack, bob, id, [SSH]);
    await stop();
    expect(await run(stack, bob, id, 'start')).toMatchObject({ state: 'running', job: null });
  });

  it('N3 an unfiltered VM is left with start at boot off, and the page says so', async () => {
    const { stack, bob, id } = await unfiltered(true);
    expect(stack.simVm(id)!.config['onboot']).toBe(0);
    expect(await bob.vm(id)).toMatchObject({ state: 'stopped', startAtBoot: false });
  });

  it('N3 start at boot cannot be switched on for a VM whose security group cannot be applied', async () => {
    const { stack, bob, id, restoreRights } = await unfiltered();
    const vm = await run(stack, bob, id, 'start-at-boot', { enabled: true });
    expect(vm).toMatchObject({ startAtBoot: false, job: { error: { code: 'MISSING_PERMISSION' } } });
    expect(stack.simVm(id)!.config['onboot'] ?? 0).toBe(0);
    restoreRights();
    expect(await run(stack, bob, id, 'start-at-boot', { enabled: true })).toMatchObject({ startAtBoot: true, job: null });
    expect(card(stack, id)).toContain('firewall=1');
    expect(stack.simVm(id)!.config['onboot']).toBe(1);
  });

  it('N3 a token with only the rights of version 1 can use start at boot without a security group', async () => {
    const { stack, bob, id } = await withVm();
    const newer = ['VM.Snapshot', 'VM.GuestAgent.Audit', 'VM.Backup'];
    stack.sim.control.setAcl('/pool/console', stack.sim.state.acl.get('/pool/console')!.privs.filter((p) => !newer.includes(p)));
    expect(await run(stack, bob, id, 'start-at-boot', { enabled: true })).toMatchObject({ startAtBoot: true, job: null });
    expect(await run(stack, bob, id, 'start-at-boot', { enabled: false })).toMatchObject({ startAtBoot: false, job: null });
    expect(sent(stack, '/firewall/options')).toBe(0);
  });

  it('after a rollback the security group is as now', async () => {
    const { stack, bob, id, stop } = await withVm();
    await save(stack, bob, id, [SSH]);
    await run(stack, bob, id, 'snapshots', { label: 'before' });
    await save(stack, bob, id, [WEB]);
    await stop();
    // As if the old firewall had come back with the disks.
    stack.simVm(id)!.firewall = { options: {}, rules: [] };
    const item = (await bob.get(`/api/vms/${id}/snapshots`)).body.items[0].id;
    expect(await run(stack, bob, id, `snapshots/${item}/rollback`, { confirmName: 'web' })).toMatchObject({ job: null });
    expect(rules(stack, id)).toEqual(['tcp 8000:8100 192.168.0.0/16']);
    expect(card(stack, id)).toContain('firewall=1');
  });
});
