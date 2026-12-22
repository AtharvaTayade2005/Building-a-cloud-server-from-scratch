import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startSim, type Sim } from '../src/index.js';

let sim: Sim;
beforeEach(async () => {
  sim = await startSim({ cloneMs: 100, otherMs: 10 });
});
afterEach(() => sim.stop());

async function call(method: string, path: string, params?: Record<string, string>, auth?: string) {
  const res = await fetch(`${sim.apiUrl}/api2/json${path}`, {
    method,
    headers: { authorization: auth ?? `PVEAPIToken=${sim.tokenId}=${sim.tokenSecret}` },
    body: params ? new URLSearchParams(params) : undefined,
  });
  const json = (await res.json()) as { data: any; errors?: Record<string, string> };
  return { status: res.status, message: res.statusText, data: json.data, errors: json.errors };
}

const clone = (newid: number, extra: Record<string, string> = {}, source = 9000) =>
  call('POST', `/nodes/pve1/qemu/${source}/clone`, {
    newid: String(newid), name: 'web', description: 'cloud-console:abc', pool: 'console', full: '1', storage: 'vmpool', ...extra,
  });

const resources = async () => (await call('GET', '/cluster/resources?type=vm')).data as { vmid: number; pool?: string }[];

async function finished(upid: string): Promise<string> {
  const node = upid.split(':')[1];
  for (;;) {
    const s = await call('GET', `/nodes/${node}/tasks/${encodeURIComponent(upid)}/status`);
    if (s.data.status === 'stopped') return s.data.exitstatus;
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe('token permissions (design.md section 6)', () => {
  it('refuses a missing or wrong token with 401', async () => {
    expect((await call('GET', '/cluster/resources', undefined, 'PVEAPIToken=console@pve!sim=nope')).status).toBe(401);
  });

  it('has no rights on VM 101', async () => {
    expect((await resources()).map((v) => v.vmid)).not.toContain(101);
    for (const [method, path] of [['GET', '/config'], ['POST', '/status/stop'], ['DELETE', ''], ['POST', '/vncproxy'], ['PUT', '/config']]) {
      expect((await call(method as string, `/nodes/pve3/qemu/101${path}`)).status).toBe(403);
    }
    expect((await call('POST', '/nodes/pve3/qemu/101/clone', { newid: '5000' })).status).toBe(403);
    expect(sim.state.vms.get(101)?.status).toBe('running');
  });

  it('cannot attach anything to vmbr0', async () => {
    const upid = (await clone(5000)).data;
    expect(await finished(upid)).toBe('OK');
    const res = await call('PUT', '/nodes/pve1/qemu/5000/config', { net0: 'virtio,bridge=vmbr0' });
    expect(res.status).toBe(403);
    expect(res.message).toContain('SDN.Use');
    // Cloning a template with a vmbr0 card is refused for the same reason.
    expect((await clone(5001, {}, 9001)).status).toBe(403);
  });

  it('may copy a template but not change or delete it', async () => {
    expect((await call('PUT', '/nodes/pve1/qemu/9000/config', { name: 'x' })).status).toBe(403);
    expect((await call('DELETE', '/nodes/pve1/qemu/9000')).status).toBe(403);
    expect((await resources()).find((v) => v.vmid === 9000)?.pool).toBe('templates');
  });
});

describe('cloning (C1)', () => {
  it('takes the ID at once but shows the VM only when the copy is complete', async () => {
    const upid = (await clone(5000)).data as string;
    expect(upid).toMatch(/^UPID:pve1:[0-9A-F]{8}:[0-9A-F]{8}:[0-9A-F]{8}:qmclone:9000:console@pve!sim:$/);
    const next = await call('GET', '/cluster/nextid?vmid=5000');
    expect(next.status).toBe(400);
    expect(next.errors?.['vmid']).toContain('already exists');
    expect((await resources()).map((v) => v.vmid)).not.toContain(5000);
    expect(sim.state.vms.get(5000)?.lock).toBe('clone');
    expect(await finished(upid)).toBe('OK');
    expect((await resources()).find((v) => v.vmid === 5000)?.pool).toBe('console');
    const config = (await call('GET', '/nodes/pve1/qemu/5000/config?current=1')).data;
    expect(config.description).toBe('cloud-console:abc\n');
  });

  it('keeps a partial copy locked and outside the pool', async () => {
    sim.control.inject({ kind: 'clone_partial' });
    expect(await finished((await clone(5000)).data)).not.toBe('OK');
    expect(sim.state.vms.get(5000)).toMatchObject({ lock: 'clone' });
    expect((await call('DELETE', '/nodes/pve1/qemu/5000')).status).toBe(403);
  });

  it('refuses storage for a linked clone', async () => {
    const res = await clone(5000, { full: '0' });
    expect(res.status).toBe(400);
    expect(res.errors?.['storage']).toBeDefined();
  });
});

describe('errors and validation', () => {
  it('puts the message in the status line', async () => {
    const res = await call('GET', '/nodes/pve1/qemu/5555/config');
    expect(res.message).toBe('Permission check failed (/vms/5555, VM.Audit)');
    expect(res.data).toBeNull();
  });

  it('rejects unknown parameters, shrinking, the wrong node and destroying a running VM', async () => {
    await finished((await clone(5000)).data);
    expect((await call('PUT', '/nodes/pve1/qemu/5000/config', { vga: 'std' })).status).toBe(400);
    expect((await call('PUT', '/nodes/pve1/qemu/5000/resize', { disk: 'scsi0', size: '8G' })).message).toContain('shrinking');
    expect((await call('GET', '/nodes/pve4/qemu/5000/config')).message).toContain('does not exist');
    await finished((await call('POST', '/nodes/pve1/qemu/5000/status/start')).data);
    expect((await call('DELETE', '/nodes/pve1/qemu/5000')).message).toContain('is running');
  });

  it('accepts SSH keys only when they are encoded twice, and masks the password', async () => {
    await finished((await clone(5000)).data);
    const key = 'ssh-ed25519 AAAA+b/c me@laptop';
    expect((await call('PUT', '/nodes/pve1/qemu/5000/config', { sshkeys: key })).status).toBe(400);
    expect((await call('PUT', '/nodes/pve1/qemu/5000/config', { sshkeys: encodeURIComponent(key), cipassword: 'pw-for-test' })).status).toBe(200);
    expect((await call('GET', '/nodes/pve1/qemu/5000/config')).data.cipassword).toBe('**********');
    expect(JSON.stringify(sim.requests)).not.toContain('pw-for-test');
  });

  it('lets the cluster-wide list lag behind the real status, like Proxmox', async () => {
    await sim.stop();
    sim = await startSim({ cloneMs: 20, otherMs: 5, statusLagMs: 150 });
    await finished((await clone(5000)).data);
    await finished((await call('POST', '/nodes/pve1/qemu/5000/status/start')).data);
    const listed = async () => ((await call('GET', '/cluster/resources?type=vm')).data as { vmid: number; status: string }[]).find((v) => v.vmid === 5000)?.status;
    expect((await call('GET', '/nodes/pve1/qemu/5000/status/current')).data.status).toBe('running');
    expect(await listed()).toBe('stopped');
    await new Promise((r) => setTimeout(r, 200));
    expect(await listed()).toBe('running');
  });

  it('can be driven through the control port', async () => {
    const post = (path: string, body: unknown) =>
      fetch(`${sim.controlUrl}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    expect((await post('/inject', { kind: 'api_down', times: 1 })).status).toBe(200);
    await expect(call('GET', '/nodes')).rejects.toThrow();
    expect((await call('GET', '/nodes')).status).toBe(200);
    await post('/migrate', { vmid: 101, node: 'pve4' });
    expect(sim.state.vms.get(101)?.node).toBe('pve4');
    expect((await fetch(`${sim.controlUrl}/requests`)).status).toBe(200);
  });
});
