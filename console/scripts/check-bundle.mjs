// Fails if the built web page holds server settings, or would make the browser load something from
// another site (the console must work without internet, and must not tell outsiders who uses it).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = process.argv[2] ?? fileURLToPath(new URL('../web/dist', import.meta.url));

const walk = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });

const EVERYWHERE = [
  ['a server setting name', /PVE_[A-Z]|PVEAPIToken|APP_SECRET/],
];
const BY_TYPE = {
  '.html': [['an external address', /(?:src|href|action)\s*=\s*["']?\s*(?:https?:)?\/\//i]],
  '.css': [['an external address', /(?:url\(\s*["']?|@import\s+["'])\s*(?:https?:)?\/\//i]],
  // Libraries mention addresses in messages and XML namespaces; only the ways of loading one are refused.
  '.js': [['code that loads an external address', /(?:\bfetch|\bimport|\bimportScripts|new\s+(?:WebSocket|Worker|EventSource))\s*\(\s*["'`](?:https?:|wss?:)?\/\//]],
  '.svg': [['an external address', /(?:\bhref|\bsrc)\s*=\s*["']\s*(?:https?:)?\/\//i]],
};

let files;
try {
  files = walk(dist);
} catch {
  console.error(`check:bundle: ${dist} does not exist; run "npm run build" first`);
  process.exit(1);
}

const problems = [];
for (const file of files) {
  const text = readFileSync(file, 'utf8');
  const ext = file.slice(file.lastIndexOf('.'));
  for (const [what, pattern] of [...EVERYWHERE, ...(BY_TYPE[ext] ?? [])]) {
    const found = pattern.exec(text);
    if (found) problems.push(`${relative(dist, file)}: ${what}: ${text.slice(found.index, found.index + 80)}`);
  }
}

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`check:bundle: ${files.length} files, nothing found`);
