// Last line of defence for logs and error texts: cut out anything that looks like a credential.
export function redact(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const s of secrets) if (s.length >= 4) out = out.replaceAll(s, '[redacted]');
  return out
    .replace(/PVEAPIToken=[^\s"',;]+/g, 'PVEAPIToken=[redacted]')
    .replace(/([A-Za-z0-9_-]+:)?PVEVNC:[^\s"',;&]+/g, 'PVEVNC:[redacted]')
    .replace(/((?:vncticket|password|cipassword)["']?\s*[=:]\s*["']?)[^\s"',;&}]+/gi, '$1[redacted]');
}
