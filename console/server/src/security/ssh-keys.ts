// What counts as an SSH public key, and its fingerprint as ssh-keygen shows it.
import { createHash } from 'node:crypto';

const SSH_KEY = /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-[a-z0-9-]+) [A-Za-z0-9+/]+={0,2}( [^\p{C}]*)?$/u;

export const isSshPublicKey = (line: string): boolean => SSH_KEY.test(line) && (line.split(' ')[1] as string).length % 4 === 0;

export function fingerprintOf(line: string): string {
  const hash = createHash('sha256').update(Buffer.from(line.split(' ')[1] as string, 'base64')).digest('base64');
  return `SHA256:${hash.replace(/=+$/, '')}`;
}
