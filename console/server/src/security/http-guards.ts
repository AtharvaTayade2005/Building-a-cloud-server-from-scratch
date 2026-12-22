// Protections that apply to web requests in general.
import { isIPv6 } from 'node:net';

/** A page on another site can make a browser send cookies; the Origin header shows where it came from. */
export function originAllowed(origin: string | undefined, publicUrl: URL): boolean {
  return origin === publicUrl.origin;
}

export const isJson = (contentType: string | undefined) => /^application\/json\s*(;|$)/i.test(contentType ?? '');

export function securityHeaders(publicUrl: URL): Record<string, string> {
  const https = publicUrl.protocol === 'https:';
  const socket = `${https ? 'wss' : 'ws'}://${publicUrl.host}`;
  return {
    'content-security-policy': [
      "default-src 'self'", `connect-src 'self' ${socket}`, "img-src 'self' data: blob:", "style-src 'self' 'unsafe-inline'",
      "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'self'",
    ].join('; '),
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    ...(https ? { 'strict-transport-security': 'max-age=31536000' } : {}),
  };
}

/** The key for per-address limits. One IPv6 user usually has a whole /64, so count that as one. */
export function addressKey(address: string): string {
  const plain = address.replace(/^::ffff:(?=\d+\.)/i, '');
  if (!isIPv6(plain)) return plain;
  const [head = '', tail] = plain.split('%')[0]!.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return `${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':')}::/64`;
}
