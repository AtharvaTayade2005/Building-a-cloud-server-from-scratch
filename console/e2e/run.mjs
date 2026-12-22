// A robot that uses the console like people do, in a real browser, against the simulator.
// Needs: npm run build. Run: npm run test:e2e
import { spawn } from 'node:child_process';
import { strict as assert } from 'node:assert';
import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const require = createRequire(process.env.PLAYWRIGHT_ROOT ?? '/opt/node-tools/');
const { chromium } = require('playwright');
const shots = here('./screenshots/');
mkdirSync(shots, { recursive: true });

const demo = spawn(process.execPath, [here('../scripts/demo.mjs'), '--clone-ms', '5000'], { stdio: ['ignore', 'pipe', 'inherit'] });
const info = await new Promise((resolve, reject) => {
  createInterface({ input: demo.stdout }).on('line', (line) => { if (line.startsWith('{')) resolve(JSON.parse(line)); });
  demo.once('exit', (code) => reject(new Error(`demo stopped early (${code})`)));
});
const { url, adminUser, adminPassword } = info;
// The log-in passwords are made up for each run.
const newPassword = () => `e2e ${crypto.randomUUID()}`;
// A public key made for this run.
const publicKey = (() => {
  const raw = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).subarray(-32);
  const field = (b) => Buffer.concat([Buffer.from([0, 0, 0, b.length]), b]);
  return `ssh-ed25519 ${Buffer.concat([field(Buffer.from('ssh-ed25519')), field(raw)]).toString('base64')} asha@laptop`;
})();

const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const problems = [];

async function person(options = {}) {
  const context = await browser.newContext({ baseURL: url, viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, colorScheme: 'light', ...options });
  context.setDefaultTimeout(10_000);
  const page = await context.newPage();
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('console', (m) => {
    // The browser logs every 4xx answer as an error. Those are expected where the robot does something forbidden.
    if (m.type() === 'error' && !/Failed to load resource|WebSocket connection/.test(m.text())) problems.push(`console: ${m.text()}`);
  });
  page.on('request', (r) => {
    if (!r.url().startsWith(url) && !/^(data|blob):/.test(r.url())) problems.push(`request to another host: ${r.url()}`);
  });
  return page;
}
const shot = (page, name) => page.screenshot({ path: `${shots}${name}.png`, fullPage: true });

async function login(page, username, password) {
  await page.goto('/');
  await page.getByLabel('User name').fill(username);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Log in' }).click();
}
async function firstLogin(page, username, temporary) {
  const password = newPassword();
  await login(page, username, temporary);
  await page.getByLabel('Temporary password', { exact: true }).fill(temporary);
  await page.getByLabel('New password', { exact: true }).fill(password);
  await page.getByLabel('New password again', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Change password' }).click();
  await page.getByRole('heading', { name: 'Dashboard' }).waitFor();
  return password;
}
async function addUser(admin, username) {
  await admin.getByRole('button', { name: 'Add user' }).click();
  await admin.getByRole('dialog').getByLabel('User name').fill(username);
  await admin.getByRole('dialog').getByRole('button', { name: 'Add user' }).click();
  await admin.getByText(`Temporary password for ${username}`).waitFor();
  const password = await admin.locator('.secret').innerText();
  await admin.getByRole('button', { name: "I've noted it" }).click();
  return password;
}
const pixels = (page) => page.locator('.screen-area canvas').evaluate((c) => c.toDataURL());

try {
  const admin = await person();
  await admin.goto('/');
  await admin.getByRole('heading', { name: 'Log in' }).waitFor();
  await shot(admin, '01-login');
  await firstLogin(admin, adminUser, adminPassword);

  // Admin: only a safe template can be approved.
  await admin.getByRole('link', { name: 'Templates' }).click();
  await admin.getByRole('row').nth(1).waitFor();
  const bad = admin.getByRole('row').filter({ hasText: '9001' });
  assert(await bad.getByRole('button').isDisabled(), 'a template on vmbr0 must not be approvable');
  await admin.getByRole('row').filter({ hasText: '9000' }).getByRole('button').click();
  await admin.getByLabel('Name users will see').fill('Rocky Linux 10');
  await admin.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
  await admin.getByText('Approved', { exact: true }).waitFor();
  await shot(admin, '02-admin-templates');
  await admin.getByRole('link', { name: 'Cluster', exact: true }).click();
  await admin.getByRole('cell', { name: 'pve1', exact: true }).waitFor();
  await admin.getByText('Healthy', { exact: true }).waitFor();
  await shot(admin, '38-admin-cluster');
  await admin.emulateMedia({ colorScheme: 'dark' });
  await shot(admin, '39-admin-cluster-dark');
  await admin.emulateMedia({ colorScheme: 'light' });
  const desktop = admin.viewportSize();
  await admin.setViewportSize({ width: 360, height: 760 });
  const width = await admin.evaluate(() => document.documentElement.scrollWidth);
  assert(width <= 360, `the cluster page is ${width}px wide and scrolls sideways`);
  await shot(admin, '40-admin-cluster-phone');
  await admin.setViewportSize(desktop);

  await admin.getByRole('link', { name: 'Users' }).click();
  const aliceTemp = await addUser(admin, 'asha');
  const bobTemp = await addUser(admin, 'ravi');

  // Asha launches a VM.
  const asha = await person();
  await firstLogin(asha, 'asha', aliceTemp);
  await shot(asha, '03-dashboard-empty');
  // She saves a public key first, to tick it when launching.
  await asha.getByRole('link', { name: 'SSH keys' }).click();
  await asha.getByLabel('Name', { exact: true }).fill('laptop');
  await asha.getByLabel('Public key').fill(publicKey);
  await asha.getByRole('button', { name: 'Save key' }).click();
  await asha.getByRole('cell', { name: /SHA256:/ }).waitFor();
  await shot(asha, '22-ssh-keys');
  await asha.getByRole('link', { name: 'Dashboard', exact: true }).click();
  await asha.getByRole('link', { name: 'Launch a VM' }).first().click();
  const next = () => asha.getByRole('button', { name: 'Next' }).click();
  await asha.getByLabel('Name', { exact: true }).fill('web-server');
  await next();
  await next();
  await asha.getByText('Medium').click();
  await shot(asha, '04-launch-size');
  await next();
  await asha.getByLabel('Password in the VM', { exact: true }).fill(newPassword());
  await asha.getByRole('checkbox', { name: /laptop/ }).check();
  await shot(asha, '05-launch-login');
  await next();
  await shot(asha, '06-launch-review');
  await asha.getByRole('button', { name: 'Launch VM' }).click();
  await asha.getByText(/Copy template: [1-9]\d*% done/).waitFor();
  await shot(asha, '07-vm-creating');
  await asha.getByRole('link', { name: 'Open screen' }).waitFor({ timeout: 20_000 });
  await shot(asha, '08-vm-running');
  const vmUrl = asha.url();
  await asha.getByRole('link', { name: 'Dashboard', exact: true }).click();
  await asha.getByRole('heading', { name: /slots used/ }).waitFor();
  await shot(asha, '09-dashboard');

  // The screen really works: typing changes the picture.
  await asha.goto(vmUrl);
  await asha.getByRole('link', { name: 'Open screen' }).click();
  await asha.getByText('Connected', { exact: true }).waitFor();
  await asha.waitForTimeout(500);
  const before = await pixels(asha);
  await asha.locator('.screen-area canvas').click();
  await asha.keyboard.type('hello');
  await asha.waitForFunction((old) => document.querySelector('.screen-area canvas').toDataURL() !== old, before);
  await asha.waitForTimeout(300);
  await asha.screenshot({ path: `${shots}10-vm-screen.png` });

  // Power actions, notes and size on the VM page.
  await asha.goto(vmUrl);
  const header = asha.locator('.title-row');
  const dialog = asha.getByRole('dialog');
  const more = async (item) => {
    await header.getByText('More', { exact: true }).click();
    await header.getByRole('button', { name: item }).click();
  };
  const idle = () => header.getByText('More', { exact: true }).waitFor();
  await header.getByRole('button', { name: 'Reboot' }).click();
  await dialog.getByRole('button', { name: 'Reboot' }).click();
  await header.getByRole('button', { name: 'Reboot' }).waitFor();
  await more('Pause');
  await dialog.getByRole('button', { name: 'Pause' }).click();
  await header.getByRole('button', { name: 'Resume' }).waitFor();
  await header.getByText('Paused', { exact: true }).waitFor();
  await shot(asha, '17-vm-paused');
  await header.getByRole('button', { name: 'Resume' }).click();
  await header.getByRole('button', { name: 'Shut down' }).waitFor();
  await asha.getByLabel('Notes', { exact: true }).fill('Web server for the lab assignment.\nAsk before stopping it.');
  await asha.getByLabel('Tags', { exact: true }).fill('web, lab-1');
  await asha.getByRole('button', { name: 'Save notes and tags' }).click();
  await asha.getByText('Saved', { exact: true }).waitFor();
  await header.getByRole('button', { name: 'Shut down' }).click();
  await dialog.getByRole('button', { name: 'Shut down' }).click();
  await header.getByRole('button', { name: 'Start', exact: true }).waitFor();
  await more('Change size');
  await dialog.getByRole('radio', { name: /Small/ }).check();
  await shot(asha, '18-change-size');
  await dialog.getByRole('button', { name: 'Change size' }).click();
  await asha.locator('.facts').getByText('1 vCPU').waitFor();
  await idle();
  await more('Turn start at boot on');
  await dialog.getByRole('button', { name: 'Turn on' }).click();
  await asha.locator('.facts').getByText('On', { exact: true }).waitFor();
  await header.getByRole('button', { name: 'Start', exact: true }).click();
  await header.getByRole('button', { name: 'Shut down' }).waitFor();
  await header.getByText('More', { exact: true }).click();
  await shot(asha, '19-vm-details');
  await header.getByText('More', { exact: true }).click();
  const vmPhone = await person({ viewport: { width: 360, height: 740 }, storageState: await asha.context().storageState() });
  await vmPhone.goto(vmUrl);
  await vmPhone.locator('.facts').waitFor();
  await shot(vmPhone, '20-vm-phone');
  const vmWide = await vmPhone.evaluate(() => document.documentElement.scrollWidth);
  assert(vmWide <= 360, `the VM page is ${vmWide}px wide and scrolls sideways`);
  await vmPhone.getByText('More', { exact: true }).click();
  await shot(vmPhone, '21-vm-phone-menu');
  // Graphs and Proxmox's own task list.
  await asha.locator('.facts').getByText(/192\.168\.100\./).waitFor();
  await asha.getByRole('link', { name: 'Monitoring' }).click();
  await asha.getByRole('img', { name: /^Processor\./ }).waitFor();
  await shot(asha, '23-vm-monitoring');
  await asha.getByRole('link', { name: 'Activity', exact: true }).click();
  await asha.getByRole('heading', { name: 'Proxmox tasks' }).waitFor();
  await asha.getByRole('cell', { name: 'Reboot', exact: true }).waitFor();
  await shot(asha, '24-vm-activity');
  await vmPhone.goto(`${vmUrl}/monitoring`);
  await vmPhone.getByRole('img', { name: /^Disk\./ }).waitFor();
  await shot(vmPhone, '25-vm-monitoring-phone');
  for (const tab of ['monitoring', 'activity']) {
    await vmPhone.goto(`${vmUrl}/${tab}`);
    await vmPhone.getByRole('heading', { name: tab === 'monitoring' ? 'Monitoring' : 'Proxmox tasks' }).waitFor();
    const size = await vmPhone.evaluate(() => document.documentElement.scrollWidth);
    assert(size <= 360, `the ${tab} tab is ${size}px wide and scrolls sideways`);
  }
  await asha.emulateMedia({ colorScheme: 'dark' });
  await asha.goto(`${vmUrl}/monitoring`);
  await asha.getByRole('img', { name: /^Processor\./ }).waitFor();
  await shot(asha, '26-vm-monitoring-dark');
  await asha.emulateMedia({ colorScheme: 'light' });
  await asha.goto(vmUrl);
  // Disks and snapshots. Each tab is also looked at on a phone.
  const tab = (name) => asha.getByRole('navigation', { name: 'About this VM' }).getByRole('link', { name, exact: true }).click();
  const act = async (button, confirm = button) => {
    await asha.getByRole('button', { name: button, exact: true }).click();
    await dialog.getByRole('button', { name: confirm, exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
  };
  const onPhone = async (path, ready, name) => {
    await vmPhone.goto(`${vmUrl}/${path}`);
    await ready(vmPhone).waitFor();
    const size = await vmPhone.evaluate(() => document.documentElement.scrollWidth);
    assert(size <= 360, `the ${path} tab is ${size}px wide and scrolls sideways`);
    await shot(vmPhone, name);
  };
  await tab('Storage');
  await act('Add disk');
  await asha.getByRole('cell', { name: 'scsi1', exact: true }).waitFor();
  await idle();
  await shot(asha, '27-vm-storage');
  await onPhone('storage', (p) => p.getByRole('cell', { name: 'scsi1', exact: true }), '28-vm-storage-phone');
  const lines = await vmPhone.locator('td code').evaluateAll((names) => names.map((n) => n.getClientRects().length));
  assert.deepEqual(lines, lines.map(() => 1), 'a disk name breaks over two lines on a phone');
  const cut = await vmPhone.locator('.scroll').first().evaluate((box) => box.scrollWidth - box.clientWidth);
  assert(cut <= 0, `${cut}px of the disk table are out of view on a phone`);
  await header.getByRole('button', { name: 'Shut down' }).click();
  await dialog.getByRole('button', { name: 'Shut down' }).click();
  await header.getByRole('button', { name: 'Start', exact: true }).waitFor();
  await asha.getByRole('button', { name: 'Remove scsi1' }).click();
  await dialog.getByRole('button', { name: 'Remove disk' }).click();
  await asha.getByRole('cell', { name: 'scsi1', exact: true }).waitFor({ state: 'detached' });
  await idle();
  await tab('Security');
  await asha.getByText(/the cluster firewall is off/).waitFor();
  await asha.getByRole('button', { name: 'Add rule' }).click();
  await dialog.getByLabel('Note', { exact: true }).fill('SSH');
  await dialog.getByRole('button', { name: 'Add to the list' }).click();
  await asha.getByLabel(/Block incoming connections/).check();
  await asha.getByRole('button', { name: 'Save security group' }).click();
  await asha.getByText('Not saved yet').waitFor({ state: 'detached' });
  await idle();
  await asha.getByRole('cell', { name: '22', exact: true }).waitFor();
  await shot(asha, '32-vm-security');
  await onPhone('security', (p) => p.getByRole('cell', { name: '22', exact: true }), '33-vm-security-phone');
  await asha.emulateMedia({ colorScheme: 'dark' });
  await shot(asha, '34-vm-security-dark');
  await asha.emulateMedia({ colorScheme: 'light' });
  await tab('Snapshots and backups');
  await asha.getByRole('button', { name: 'Take snapshot', exact: true }).click();
  await dialog.getByLabel('Name', { exact: true }).fill('Before the upgrade');
  await dialog.getByRole('button', { name: 'Take snapshot' }).click();
  await asha.getByRole('cell').getByText('Ready', { exact: true }).waitFor();
  await idle();
  await shot(asha, '29-vm-snapshots');
  await onPhone('snapshots', (p) => p.getByRole('cell', { name: 'Before the upgrade', exact: true }), '30-vm-snapshots-phone');
  await asha.getByRole('button', { name: 'Make backup', exact: true }).click();
  await dialog.getByLabel('Name', { exact: true }).fill('End of term');
  await dialog.getByRole('button', { name: 'Make backup' }).click();
  await asha.getByRole('cell', { name: 'End of term', exact: true }).waitFor();
  await idle();
  await asha.getByRole('button', { name: 'Restore End of term' }).and(asha.locator(':enabled')).waitFor();
  await shot(asha, '35-vm-backups');
  await onPhone('snapshots', (p) => p.getByRole('cell', { name: 'End of term', exact: true }), '36-vm-backups-phone');
  await asha.emulateMedia({ colorScheme: 'dark' });
  await shot(asha, '37-vm-backups-dark');
  await asha.emulateMedia({ colorScheme: 'light' });
  await more('Change size');
  await dialog.getByRole('radio', { name: /Medium/ }).check();
  await dialog.getByRole('button', { name: 'Change size' }).click();
  await asha.getByText('Changing size', { exact: false }).waitFor({ state: 'detached' });
  await idle();
  await asha.getByRole('button', { name: 'Roll back to Before the upgrade' }).click();
  await dialog.getByLabel('Type web-server to confirm').fill('web-server');
  await shot(asha, '31-rollback-dialog');
  await dialog.getByRole('button', { name: 'Roll back' }).click();
  await dialog.waitFor({ state: 'detached' });
  await idle();
  await header.getByRole('button', { name: 'Start', exact: true }).click();
  await header.getByRole('button', { name: 'Shut down' }).waitFor();
  await tab('Details');
  // Back to the screen, for the check below that disabling the account closes it.
  await header.getByRole('link', { name: 'Open screen' }).click();
  await asha.getByText('Connected', { exact: true }).waitFor();

  // Ravi can't find Asha's VM, even with its address.
  const ravi = await person();
  await firstLogin(ravi, 'ravi', bobTemp);
  await ravi.getByRole('link', { name: 'VMs', exact: true }).click();
  await ravi.getByText("You don't have any VMs yet.").waitFor();
  await ravi.goto(vmUrl);
  await ravi.getByRole('heading', { name: 'VM not found' }).waitFor();
  await ravi.goto('/admin/users');
  await ravi.getByRole('heading', { name: "This page doesn't exist" }).waitFor();

  // Dark mode and a small phone.
  const dark = await person({ colorScheme: 'dark', storageState: await ravi.context().storageState() });
  await dark.goto('/launch');
  await dark.getByLabel('Name', { exact: true }).waitFor();
  await shot(dark, '11-launch-dark');
  const phone = await person({ viewport: { width: 360, height: 740 }, storageState: await ravi.context().storageState() });
  await phone.goto('/');
  await phone.getByRole('heading', { name: 'Recent activity' }).waitFor();
  await shot(phone, '12-dashboard-phone');
  const wide = await phone.evaluate(() => document.documentElement.scrollWidth);
  assert(wide <= 360, `the phone page is ${wide}px wide and scrolls sideways`);

  // Disabling Asha closes her open screen at once.
  await shot(admin, '13-admin-users');
  await admin.getByRole('button', { name: 'Disable asha' }).click();
  await admin.getByRole('dialog').getByRole('button', { name: 'Disable account' }).click();
  await asha.getByText(/Your access has ended/).waitFor({ timeout: 3000 });

  // Admin deletes the VM, and the log shows it all.
  await admin.goto(vmUrl);
  assert.equal(await admin.getByRole('link', { name: 'Open screen' }).count(), 0, "an admin must not open a user's screen");
  await admin.getByRole('button', { name: 'Delete' }).click();
  await admin.getByLabel('Type web-server to confirm').fill('web-server');
  // An admin may leave the backups behind, but has to choose it.
  assert(!(await admin.getByRole('checkbox', { name: /Leave its backups in storage/ }).isChecked()));
  await shot(admin, '14-delete-dialog');
  await admin.getByRole('button', { name: 'Delete VM' }).click();
  await admin.getByRole('heading', { name: 'VM not found' }).waitFor();
  await admin.goto('/admin/activity');
  await admin.getByRole('row').nth(5).waitFor();
  await shot(admin, '15-activity-log');
  await admin.emulateMedia({ colorScheme: 'dark' });
  await admin.goto('/admin/users');
  await admin.getByRole('row').nth(1).waitFor();
  await shot(admin, '16-admin-users-dark');

  assert.deepEqual(problems, []);
  console.log('e2e: passed');
} finally {
  await browser.close();
  demo.kill('SIGTERM');
}
