// The VM login password has to wait in the database until the VM is configured, so it is encrypted there
// (AES-256-GCM). The VM's public ID is bound to it, so a box cannot be moved to another VM's job.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export class SecretError extends Error {}

export function seal(key: Buffer, plain: string, aad: string): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad));
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]);
}

export function open(key: Buffer, box: Buffer, aad: string): string {
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, box.subarray(0, 12), { authTagLength: 16 });
    decipher.setAAD(Buffer.from(aad));
    decipher.setAuthTag(box.subarray(12, 28));
    return Buffer.concat([decipher.update(box.subarray(28)), decipher.final()]).toString('utf8');
  } catch {
    throw new SecretError('The stored secret cannot be decrypted.');
  }
}
