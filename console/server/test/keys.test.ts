import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { SshKey } from '../src/api-types.js';
import { fingerprintOf } from '../src/security/ssh-keys.js';
import { Stack } from './helpers.js';

/** A real, newly made public key in the one-line form. */
function publicKey(comment = 'me@laptop'): string {
  const raw = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).subarray(-32);
  const field = (b: Buffer) => Buffer.concat([Buffer.from([0, 0, 0, b.length]), b]);
  return `ssh-ed25519 ${Buffer.concat([field(Buffer.from('ssh-ed25519')), field(raw)]).toString('base64')} ${comment}`;
}

async function setup() {
  const stack = await Stack.start();
  const admin = await stack.admin();
  const alice = await stack.user(admin, 'alice');
  const bob = await stack.user(admin, 'bob');
  return { stack, admin, alice, bob };
}

describe('saved SSH keys', () => {
  it('are saved, listed and removed, each person seeing only their own', async () => {
    const { stack, admin, alice, bob } = await setup();
    const key = publicKey();
    const made = await alice.post<SshKey>('/api/ssh-keys', { name: 'laptop', publicKey: `  ${key}\n` });
    expect([made.status, made.body.name, made.body.fingerprint]).toEqual([201, 'laptop', fingerprintOf(key)]);
    expect((await alice.get('/api/ssh-keys')).body.items).toEqual([made.body]);
    expect((await bob.get('/api/ssh-keys')).body.items).toEqual([]);
    expect((await admin.get('/api/ssh-keys')).body.items).toEqual([]);

    const theirs = await bob.delete(`/api/ssh-keys/${made.body.id}`);
    const missing = await bob.delete('/api/ssh-keys/999999');
    expect([theirs.status, theirs.body.error.code, theirs.text]).toEqual([404, 'KEY_NOT_FOUND', missing.text]);
    expect((await alice.delete(`/api/ssh-keys/${made.body.id}`)).status).toBe(200);
    expect((await alice.get('/api/ssh-keys')).body.items).toEqual([]);
    const activity = stack.db.prepare("SELECT action FROM audit_log WHERE action LIKE 'key.%'").all();
    expect(activity).toEqual([{ action: 'key.create' }, { action: 'key.delete' }]);
  });

  it('refuses a private or broken key, a used name and an eleventh key', async () => {
    const { alice } = await setup();
    for (const bad of [['-----BEGIN OPENSSH', 'PRIVATE KEY-----'].join(' '), 'ssh-ed25519', 'ssh-ed25519 AAA', `${publicKey()}\n${publicKey()}`]) {
      expect((await alice.post('/api/ssh-keys', { name: 'x', publicKey: bad })).status, bad.slice(0, 20)).toBe(400);
    }
    for (let i = 0; i < 10; i++) expect((await alice.post('/api/ssh-keys', { name: `k${i}`, publicKey: publicKey() })).status).toBe(201);
    expect((await alice.post('/api/ssh-keys', { name: 'K0', publicKey: publicKey() })).body.error.code).toBe('NAME_TAKEN');
    expect((await alice.post('/api/ssh-keys', { name: 'k10', publicKey: publicKey() })).body.error.code).toBe('TOO_MANY_KEYS');
  });

  it('are put into a launched VM, together with pasted ones', async () => {
    const { stack, alice } = await setup();
    const [saved, pasted] = [publicKey('saved'), publicKey('pasted')];
    const { id: keyId } = (await alice.post<SshKey>('/api/ssh-keys', { name: 'laptop', publicKey: saved })).body;
    const vm = await alice.running('web', { password: undefined, sshKeyIds: [keyId], sshKeys: pasted });
    expect(decodeURIComponent(String(stack.simVm(vm.id)?.config['sshkeys'])).split('\n')).toEqual([pasted, saved]);
  });

  it("KY1 another person's key cannot be used, and at most five go into a VM", async () => {
    const { stack, alice, bob } = await setup();
    const { id: hers } = (await alice.post<SshKey>('/api/ssh-keys', { name: 'laptop', publicKey: publicKey() })).body;
    const refused = await bob.launch('web', { sshKeyIds: [hers] });
    expect([refused.status, (refused.body as any).error.code]).toEqual([404, 'KEY_NOT_FOUND']);

    const ids: number[] = [];
    for (const name of ['a', 'b']) ids.push((await bob.post<SshKey>('/api/ssh-keys', { name, publicKey: publicKey(name) })).body.id);
    const pasted = [1, 2, 3, 4].map((i) => publicKey(`p${i}`)).join('\n');
    expect((await bob.launch('web', { sshKeyIds: ids, sshKeys: pasted })).status).toBe(400);
    expect((await bob.get('/api/vms')).body.items).toEqual([]);
    expect(stack.clones()).toHaveLength(0);
  });
});
