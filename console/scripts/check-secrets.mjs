// Fails if a tracked file of the console holds something that must never be committed:
// a management network address, an API token, a private key or an .env file.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const files = execFileSync('git', ['ls-files', '-z', '--', 'console', 'docs/console'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);

const RULES = [
  ['a 10.x address', /(?<![\d.])10\.\d{1,3}\.\d{1,3}\.\d{1,3}(?![\d.])/],
  ['a UUID (looks like an API token secret)', /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i],
  ['a private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
];

const problems = [];
for (const file of files) {
  const name = file.split('/').pop();
  if (/^\.env(\.|$)/.test(name) && name !== '.env.example') problems.push(`${file}: an .env file must not be committed`);
  let text;
  try {
    text = readFileSync(`${root}/${file}`, 'utf8');
  } catch {
    continue; // deleted but not yet committed
  }
  text.split('\n').forEach((line, i) => {
    for (const [what, pattern] of RULES) if (pattern.test(line)) problems.push(`${file}:${i + 1}: ${what}`);
  });
}

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`check:secrets: ${files.length} tracked files, nothing found`);
