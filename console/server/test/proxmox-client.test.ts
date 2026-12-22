import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type RequestListener, type Server } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ProxmoxClient, PveError, PveUnreachable, type ClientOptions } from '../src/proxmox/client.js';
import { encodeSshKeys, findDisks, parseNet, taskSucceeded } from '../src/proxmox/parse.js';
import { Stack, waitFor } from './helpers.js';

const servers: Server[] = [];
async function fake(handler: RequestListener, tls?: { cert: Buffer; key: Buffer }): Promise<URL> {
  const server = (tls ? createHttpsServer(tls, handler) : createServer(handler)) as Server;
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return new URL(`${tls ? 'https' : 'http'}://127.0.0.1:${(server.address() as AddressInfo).port}`);
}

const client = (baseUrl: URL, extra: Partial<ClientOptions> = {}) =>
  new ProxmoxClient({
    baseUrl, tokenId: 'console@pve!test', tokenSecret: randomUUID(), timeoutMs: 200, pool: 'console', storage: 'vmpool',
    cloneMode: 'full', vmidMin: 5000, vmidMax: 5999, ...extra,
  });

afterAll(() => {
  for (const s of servers) {
    s.closeAllConnections();
    s.close();
  }
});

describe('parsing', () => {
  it('reads network cards, disks and task results', () => {
    expect(parseNet('virtio=BC:24:11:00:00:01,bridge=labnet,mtu=1')).toEqual({ model: 'virtio', bridge: 'labnet' });
    expect(parseNet('model=e1000,firewall=1')).toEqual({ model: 'e1000' });
    expect(findDisks({ scsi0: 'vmpool:vm-1-disk-0,size=3584M', ide2: 'vmpool:vm-1-cloudinit,media=cdrom' })).toMatchObject([
      { name: 'scsi0', sizeGb: 3.5, isCdrom: false },
      { name: 'ide2', isCdrom: true, isCloudInit: true },
    ]);
    expect([taskSucceeded('OK'), taskSucceeded('WARNINGS: 2'), taskSucceeded('interrupted')]).toEqual([true, true, false]);
  });
});

describe('client against the simulator', () => {
  it('sshkeys: a key with "+" and spaces arrives unchanged (double encoding)', async () => {
    const stack = await Stack.start();
    const admin = await stack.admin();
    const key = 'ssh-ed25519 AAAAC3Nz+aC1lZDI1/NTE5AA my laptop +key';
    const vm = await admin.running('web', { password: undefined, sshKeys: key });
    const stored = String(stack.sim.state.vms.get(stack.vmid(vm.id))?.config['sshkeys']);
    expect(decodeURIComponent(stored)).toBe(key);
    expect(stored).toBe(encodeSshKeys(key));
  });

  it('a linked clone sends no storage and full=0; a full clone sends both', async () => {
    const stack = await Stack.start();
    const base = { templateNode: 'pve1', templateVmid: 9000, name: 'x', marker: 'cloud-console:x' };
    const real = { tokenId: stack.sim.tokenId, tokenSecret: stack.sim.tokenSecret };
    await client(new URL(stack.sim.apiUrl), { ...real, cloneMode: 'linked' }).clone({ ...base, newid: 5000 });
    await client(new URL(stack.sim.apiUrl), real).clone({ ...base, newid: 5001 });
    const [linked, full] = stack.clones();
    expect(linked?.values).toMatchObject({ full: '0' });
    expect(linked?.params).not.toContain('storage');
    expect(full?.values).toMatchObject({ full: '1', storage: 'vmpool' });
  });

  it('refuses to create a VM outside the reserved range', () => {
    const c = client(new URL('http://127.0.0.1:1'));
    expect(() => c.clone({ templateNode: 'pve1', templateVmid: 9000, newid: 101, name: 'x', marker: 'm' })).toThrow('outside');
  });
});

describe('errors and retries', () => {
  it('a POST that times out is not retried', async () => {
    let posts = 0;
    const url = await fake((req) => {
      if (req.method === 'POST') posts += 1; // never answer
    });
    const err = await client(url).clone({ templateNode: 'pve1', templateVmid: 9000, newid: 5000, name: 'x', marker: 'm' }).catch((e) => e);
    expect(err).toBeInstanceOf(PveUnreachable);
    expect(err.maybeSent).toBe(true);
    await new Promise((r) => setTimeout(r, 300));
    expect(posts).toBe(1);
  });

  it('a GET is tried three times, and a refused connection is known not to have been sent', async () => {
    let gets = 0;
    const url = await fake((req) => {
      gets += 1;
      req.socket.destroy();
    });
    await expect(client(url).listNodes()).rejects.toBeInstanceOf(PveUnreachable);
    expect(gets).toBe(3);
    const err = await client(new URL('http://127.0.0.1:1')).listNodes().catch((e) => e);
    expect(err.maybeSent).toBe(false);
  });

  it('C5: a next-id settings error is thrown, not read as "in use"', async () => {
    const url = await fake((_req, res) => {
      res.writeHead(400, 'Parameter verification failed.');
      res.end(JSON.stringify({ data: null, errors: { vmid: 'value is below the configured next-id range' } }));
    });
    await expect(client(url).isVmidFree(5000)).rejects.toBeInstanceOf(PveError);
  });

  it('keeps the token out of error text', async () => {
    const secret = randomUUID();
    const url = await fake((req, res) => {
      res.writeHead(500, `echo ${req.headers.authorization}`);
      res.end('{}');
    });
    const err = await client(url, { tokenSecret: secret }).stopTask('UPID:pve1:0:0:0:x:1:u:').catch((e) => e);
    expect(err.pveMessage).not.toContain(secret);
  });
});

describe('TLS', () => {
  let dir: string;
  const openssl = (...args: string[]) => execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' });
  const makeCa = (name: string) =>
    openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', `/CN=${name}`, '-keyout', `${name}.key`, '-out', `${name}.pem`);

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'console-tls-'));
    makeCa('ca');
    makeCa('other');
    openssl('req', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=pve', '-keyout', 'server.key', '-out', 'server.csr');
    writeFileSync(join(dir, 'ext'), 'subjectAltName=IP:127.0.0.1\nbasicConstraints=CA:FALSE\n');
    openssl('x509', '-req', '-in', 'server.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-days', '1', '-extfile', 'ext', '-out', 'server.pem');
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('accepts the right CA and refuses any other, with no bypass', async () => {
    const file = (n: string) => readFileSync(join(dir, n));
    let requests = 0;
    const url = await fake((_req, res) => {
      requests += 1;
      res.end(JSON.stringify({ data: [] }));
    }, { cert: file('server.pem'), key: file('server.key') });
    await expect(client(url, { ca: file('ca.pem') }).listNodes()).resolves.toEqual([]);
    for (const ca of [file('other.pem'), undefined]) {
      const err = await client(url, { ca }).listNodes().catch((e) => e);
      expect(err).toBeInstanceOf(PveUnreachable);
      expect(err.maybeSent).toBe(false);
    }
    await waitFor(() => requests === 1);
  });
});
