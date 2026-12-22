import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { addressKey } from '../src/security/http-guards.js';
import { checkNewPassword, hashPassword, setScryptCost, verifyPassword } from '../src/security/passwords.js';
import { RateLimiter } from '../src/security/rate-limit.js';
import { redact } from '../src/security/redact.js';
import { open, seal, SecretError } from '../src/security/secretbox.js';

describe('passwords', () => {
  it('hashes with a fresh salt and verifies', async () => {
    setScryptCost(10);
    const a = await hashPassword('correct horse battery');
    const b = await hashPassword('correct horse battery');
    expect(a).not.toBe(b);
    expect(a).toMatch(/^scrypt\$10\$8\$1\$/);
    expect(await verifyPassword('correct horse battery', a)).toBe(true);
    expect(await verifyPassword('wrong horse battery', a)).toBe(false);
    expect(await verifyPassword('anything', null)).toBe(false);
  });

  it('refuses weak new passwords', () => {
    for (const bad of ['short', 'x'.repeat(129), 'Longusername1']) expect(() => checkNewPassword(bad, 'longusername1')).toThrow();
    expect(() => checkNewPassword('long enough password', 'someone')).not.toThrow();
  });
});

describe('secretbox', () => {
  const key = randomBytes(32);
  it('gives different bytes for equal plaintexts', () => {
    const boxes = [seal(key, 'same', 'vm1'), seal(key, 'same', 'vm1'), seal(key, 'same', 'vm1')];
    expect(new Set(boxes.map((b) => b.toString('hex'))).size).toBe(3);
    expect(open(key, boxes[0] as Buffer, 'vm1')).toBe('same');
  });

  it('fails with another VM id or another key', () => {
    const box = seal(key, 'secret', 'vm1');
    expect(() => open(key, box, 'vm2')).toThrow(SecretError);
    expect(() => open(randomBytes(32), box, 'vm1')).toThrow(SecretError);
  });
});

describe('redact', () => {
  it('removes token, PVEVNC ticket and password', () => {
    const token = '11111111-2222-3333-4444-555555555555'.replace(/1/g, 'a');
    const text = `PVEAPIToken=console@pve!web=${token} ticket=ab12cd34:PVEVNC:6789::c2lnbmF0dXJl== cipassword=hunter2hunter2 and ${token}`;
    const out = redact(text, [token]);
    for (const secret of [token, 'ab12cd34', 'c2lnbmF0dXJl', 'hunter2']) expect(out).not.toContain(secret);
  });
});

describe('rate limiter', () => {
  it('counts within a sliding window', () => {
    let now = 0;
    const limiter = new RateLimiter(2, 1000, () => now);
    limiter.hit('a');
    limiter.hit('a');
    expect(limiter.isBlocked('a')).toBe(true);
    expect(limiter.isBlocked('b')).toBe(false);
    now = 1001;
    expect(limiter.isBlocked('a')).toBe(false);
  });

  it('keeps at most 10,000 keys, dropping the oldest', () => {
    const limiter = new RateLimiter(1, 1000, () => 0);
    for (let i = 0; i <= 10_000; i++) limiter.hit(`k${i}`);
    expect(limiter.isBlocked('k0')).toBe(false);
    expect(limiter.isBlocked('k10000')).toBe(true);
  });

  it('counts one IPv6 /64 as one address', () => {
    expect(addressKey('2001:db8:1:2:aaaa::1')).toBe(addressKey('2001:db8:1:2:bbbb::2'));
    expect(addressKey('2001:db8:1:3::1')).not.toBe(addressKey('2001:db8:1:2::1'));
    expect(addressKey('::ffff:127.0.0.1')).toBe('127.0.0.1');
  });
});
