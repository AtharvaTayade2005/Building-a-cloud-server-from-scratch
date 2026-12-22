// Passwords are stored as salted scrypt hashes: slow on purpose, so a stolen database is hard to crack.
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { AppError } from '../errors.js';

const R = 8;
const P = 1;
let logN = 17;

/** Tests lower the cost so they run quickly. The cost is stored in each hash, so old hashes still work. */
export function setScryptCost(value: number): void {
  logN = value;
}

// Each hash needs about 128 MiB of memory, so only two run at once.
let running = 0;
const waiting: (() => void)[] = [];
async function limited<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= 2) await new Promise<void>((resolve) => waiting.push(resolve));
  else running += 1;
  try {
    return await fn();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running -= 1;
  }
}

function derive(plain: string, salt: Buffer, ln: number, r: number, p: number): Promise<Buffer> {
  return limited(
    () =>
      new Promise((resolve, reject) => {
        scrypt(plain, salt, 32, { N: 2 ** ln, r, p, maxmem: 256 * 1024 * 1024 }, (err, key) => (err ? reject(err) : resolve(key)));
      }),
  );
}

export async function hashPassword(plain: string): Promise<string> {
  const salt = randomBytes(16);
  const cost = logN;
  const key = await derive(plain, salt, cost, R, P);
  return `scrypt$${cost}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

let dummy: { cost: number; hash: Promise<string> } | undefined;

export async function verifyPassword(plain: string, stored: string | null): Promise<boolean> {
  if (stored === null) {
    // Do the same work for a user that does not exist, so the answer time reveals nothing.
    if (dummy?.cost !== logN) dummy = { cost: logN, hash: hashPassword('dummy password, never matches') };
    await verifyPassword(plain, await dummy.hash);
    return false;
  }
  const [kind, ln, r, p, salt, key] = stored.split('$');
  if (kind !== 'scrypt' || !salt || !key) return false;
  const expected = Buffer.from(key, 'base64');
  const actual = await derive(plain, Buffer.from(salt, 'base64'), Number(ln), Number(r), Number(p));
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function checkNewPassword(plain: string, username: string): void {
  if (plain.length < 12 || plain.length > 128 || plain.toLowerCase() === username.toLowerCase()) {
    throw new AppError(400, 'WEAK_PASSWORD');
  }
}
