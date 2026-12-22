// Used by the container's HEALTHCHECK: asks the console's own /healthz over loopback.
// With HTTPS the certificate is still checked: the configured file is trusted, for the name in PUBLIC_URL.
import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { checkServerIdentity } from 'node:tls';

const { LISTEN_HOST, LISTEN_PORT = '8443', TLS_CERT_FILE, PUBLIC_URL } = process.env;
const host = !LISTEN_HOST || LISTEN_HOST === '0.0.0.0' || LISTEN_HOST === '::' ? '127.0.0.1' : LISTEN_HOST;
const options = { host, port: Number(LISTEN_PORT), path: '/healthz', timeout: 4000, agent: false };

function fail(why) {
  console.error(`unhealthy: ${why}`);
  process.exit(1);
}

let transport = http;
if (TLS_CERT_FILE) {
  transport = https;
  const name = new URL(PUBLIC_URL).hostname.replace(/^\[|\]$/g, '');
  Object.assign(options, {
    ca: readFileSync(TLS_CERT_FILE),
    // The file holds our own certificate (maybe without the root above it), so trusting it directly is enough.
    allowPartialTrustChain: true,
    rejectUnauthorized: true,
    // An IP address may not be sent as the TLS server name, but it is still what the certificate must match.
    ...(isIP(name) ? {} : { servername: name }),
    checkServerIdentity: (_host, cert) => checkServerIdentity(name, cert),
  });
}

const request = transport.get(options, (res) => {
  res.resume();
  if (res.statusCode === 200) process.exit(0);
  fail(`HTTP ${res.statusCode}`);
});
request.on('timeout', () => fail('timed out'));
request.on('error', (err) => fail(err.message));
