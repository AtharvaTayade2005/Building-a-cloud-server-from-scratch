// Starts a simulator and a console on random ports with a throw-away database, and gives tests small
// clients that keep their cookies like a browser does.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startSim, type Sim, type SimOptions } from '@console/sim';
import { afterEach, expect } from 'vitest';
import type { AdminUser, CreatedUser, Limits, Role, Vm, VmState } from '../src/api-types.js';
import { buildApp, type ConsoleApp } from '../src/app.js';
import { loadConfig, type Config, type Timing } from '../src/config.js';

export const ORIGIN = 'http://console.test';
export const newPassword = () => `pw-${randomBytes(12).toString('base64url')}`;

export interface Reply<T = any> {
  status: number;
  body: T;
  text: string;
  headers: Headers;
}

export class Client {
  cookie = '';
  password = '';
  username = '';
  userId = 0;

  constructor(private readonly stack: Stack) {}

  async request<T = any>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply<T>> {
    const all: Record<string, string> = {
      cookie: this.cookie,
      ...(method === 'GET' ? {} : { origin: this.stack.origin, 'content-type': 'application/json' }),
      ...headers,
    };
    for (const [k, v] of Object.entries(all)) if (v === '') delete all[k];
    const res = await fetch(this.stack.url + path, {
      method,
      headers: all,
      body: method === 'GET' ? undefined : typeof body === 'string' ? body : JSON.stringify(body ?? {}),
    });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0] as string;
    const text = await res.text();
    this.stack.seen.push(`${res.status} ${JSON.stringify([...res.headers])} ${text}`);
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    return { status: res.status, body: parsed as T, text, headers: res.headers };
  }

  get = <T = any>(path: string) => this.request<T>('GET', path);
  post = <T = any>(path: string, body?: unknown) => this.request<T>('POST', path, body);
  patch = <T = any>(path: string, body?: unknown) => this.request<T>('PATCH', path, body);
  delete = <T = any>(path: string, body?: unknown) => this.request<T>('DELETE', path, body);

  login(username: string, password: string) {
    this.username = username;
    this.password = password;
    return this.post('/api/login', { username, password });
  }

  async changePassword(): Promise<void> {
    const next = newPassword();
    const res = await this.post('/api/me/password', { currentPassword: this.password, newPassword: next });
    expect(res.status, res.text).toBe(204);
    this.password = next;
  }

  async launch(name: string, extra: Record<string, unknown> = {}): Promise<Reply<Vm>> {
    return this.post<Vm>('/api/vms', {
      name, templateId: this.stack.templateId, size: 'small', ciUser: 'student', password: 'vm-password-1', ...extra,
    });
  }

  /** Launches and expects the request to be accepted. */
  async create(name: string, extra: Record<string, unknown> = {}): Promise<Vm> {
    const res = await this.launch(name, extra);
    expect(res.status, res.text).toBe(202);
    return res.body;
  }

  async vm(id: string): Promise<Vm> {
    return (await this.get<Vm>(`/api/vms/${id}`)).body;
  }

  /** Waits until the VM is in the state and no job is left running on it. */
  async waitState(id: string, state: VmState): Promise<Vm> {
    return waitFor(async () => {
      const vm = await this.vm(id);
      return vm.state === state && (!vm.job || vm.job.status === 'failed') ? vm : undefined;
    }, () => `VM to become ${state}`);
  }

  async running(name: string, extra: Record<string, unknown> = {}): Promise<Vm> {
    return this.waitState((await this.create(name, extra)).id, 'running');
  }
}

export async function waitFor<T>(fn: () => T | Promise<T>, what: () => string = () => 'condition', timeoutMs = 5000): Promise<NonNullable<T>> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value as NonNullable<T>;
    if (Date.now() > until) throw new Error(`timed out waiting for ${what()}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

export interface StackOptions {
  env?: Record<string, string>;
  timing?: Partial<Timing>;
  /** Overrides for values that have a minimum of minutes in the environment. */
  config?: Partial<Config>;
  sim?: Partial<SimOptions>;
  now?: () => number;
}

export class Stack {
  app!: ConsoleApp;
  url = '';
  templateId = 0;
  readonly logs: string[] = [];
  /** Every HTTP answer any client received, for the secrets test. */
  readonly seen: string[] = [];
  readonly env: Record<string, string>;
  readonly adminPassword = newPassword();

  private constructor(readonly sim: Sim, readonly dir: string, private readonly options: StackOptions) {
    this.env = {
      PUBLIC_URL: ORIGIN,
      LISTEN_HOST: '127.0.0.1',
      LISTEN_PORT: '0',
      DATA_DIR: dir,
      APP_SECRET: randomBytes(32).toString('base64'),
      PVE_API_URL: sim.apiUrl,
      PVE_TOKEN_ID: sim.tokenId,
      PVE_TOKEN_SECRET: sim.tokenSecret,
      PVE_POOL: 'console',
      PVE_TEMPLATE_POOL: 'templates',
      BOOTSTRAP_ADMIN_PASSWORD: this.adminPassword,
      WEB_DIR: join(dir, 'no-web'),
      ...options.env,
    };
  }

  static async start(options: StackOptions = {}): Promise<Stack> {
    const sim = await startSim({ cloneMs: 100, otherMs: 10, ...options.sim });
    const stack = new Stack(sim, mkdtempSync(join(tmpdir(), 'console-test-')), options);
    stacks.push(stack);
    await stack.boot();
    return stack;
  }

  get origin(): string {
    return new URL(this.env['PUBLIC_URL'] as string).origin;
  }

  get db() {
    return this.app.ctx.db;
  }

  async boot(): Promise<void> {
    const config = loadConfig(this.env);
    Object.assign(config, this.options.config);
    Object.assign(config.timing, {
      taskPollMs: 10, monitorMs: 30, reconcileWaitMs: 300, requestTimeoutMs: 500, visibleWaitMs: 500, ...this.options.timing,
    });
    this.app = await buildApp(config, { now: this.options.now, log: (l) => this.logs.push(l), scryptLogN: 10 });
    this.url = await this.app.start();
  }

  /** Kills the console without any tidying up, then starts it again on the same database and simulator. */
  async restart(env: Record<string, string> = {}): Promise<void> {
    await this.app.abort();
    Object.assign(this.env, env);
    await this.boot();
  }

  client(): Client {
    return new Client(this);
  }

  /** A logged-in administrator who has changed the first password and approved the good template. */
  async admin(): Promise<Client> {
    const admin = this.client();
    expect((await admin.login('admin', this.adminPassword)).status).toBe(200);
    await admin.changePassword();
    expect((await admin.post('/api/admin/templates/9000/approve', { name: 'Rocky 10' })).status).toBe(200);
    this.templateId = (await admin.get('/api/options')).body.templates[0].id;
    admin.userId = (await admin.get('/api/admin/users')).body.items.find((u: AdminUser) => u.username === 'admin').id;
    return admin;
  }

  /** The administrator starts with the normal default limits; some tests need more VMs. */
  async raiseLimits(admin: Client): Promise<void> {
    const limits = { vms: 10, cores: 40, memoryMb: 100_000, diskGb: 2000, snapshots: 40, backups: 40 };
    expect((await admin.patch(`/api/admin/users/${admin.userId}`, { limits })).status).toBe(200);
  }

  async user(admin: Client, username: string, limits?: Partial<Limits>, role: Role = 'user'): Promise<Client> {
    const full = { vms: 10, cores: 40, memoryMb: 100_000, diskGb: 2000, snapshots: 40, backups: 40, ...limits };
    const created = await admin.post<CreatedUser>('/api/admin/users', { username, role, limits: full });
    expect(created.status, created.text).toBe(201);
    const client = this.client();
    expect((await client.login(username, created.body.temporaryPassword)).status).toBe(200);
    await client.changePassword();
    client.userId = created.body.user.id;
    return client;
  }

  step(publicId: string) {
    return this.jobs(publicId).at(-1);
  }

  /** Copy tasks Proxmox actually ran (a request that never arrived does not count). */
  cloneTasks() {
    return [...this.sim.tasks.tasks.values()].filter((t) => t.type === 'qmclone');
  }

  simVm(publicId: string) {
    return this.sim.state.vms.get(this.vmid(publicId));
  }

  /** Requests that changed something (or tried to) in the simulator. */
  mutations() {
    return this.sim.requests.filter((r) => r.method !== 'GET');
  }

  clones() {
    return this.sim.requests.filter((r) => r.method === 'POST' && r.path.endsWith('/clone'));
  }

  vmid(publicId: string): number {
    return (this.db.prepare('SELECT vmid FROM vms WHERE public_id = ?').get(publicId) as { vmid: number }).vmid;
  }

  jobs(publicId: string) {
    return this.db
      .prepare('SELECT j.* FROM jobs j JOIN vms v ON v.id = j.vm_id WHERE v.public_id = ? ORDER BY j.id')
      .all(publicId) as { step: string; status: string; upid: string | null; secret: Buffer | null; submitted_at: number | null; error_code: string | null; failed_step: string | null }[];
  }

  async stop(): Promise<void> {
    await this.app.abort();
    await this.sim.stop();
    rmSync(this.dir, { recursive: true, force: true });
  }
}

/**
 * A throw-away folder made with OpenSSL: two CAs ("ca" and "other") and two server certificates signed by
 * "ca", "server" for 127.0.0.1 and "misnamed" for another name. The caller removes the folder.
 */
export function makeCerts(): string {
  const dir = mkdtempSync(join(tmpdir(), 'console-tls-'));
  const openssl = (...args: string[]) => execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' });
  for (const name of ['ca', 'other']) {
    openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', `/CN=${name}`, '-keyout', `${name}.key`, '-out', `${name}.pem`);
  }
  for (const [name, san] of [['server', 'IP:127.0.0.1'], ['misnamed', 'DNS:other.invalid']] as const) {
    openssl('req', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=pve', '-keyout', `${name}.key`, '-out', `${name}.csr`);
    writeFileSync(join(dir, `${name}.ext`), `subjectAltName=${san}\nbasicConstraints=CA:FALSE\n`);
    openssl('x509', '-req', '-in', `${name}.csr`, '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-days', '1', '-extfile', `${name}.ext`, '-out', `${name}.pem`);
  }
  return dir;
}

/** Waits for the newest job on the VM to end and returns the VM as the client then sees it. */
export async function ended(stack: Stack, client: Client, id: string): Promise<Vm> {
  await waitFor(() => ['succeeded', 'failed'].includes(stack.step(id)!.status), () => `the job to end (${JSON.stringify(stack.step(id))})`);
  return client.vm(id);
}

/** Sends a change below the VM, expects it to be accepted and waits for it to end. */
export async function run(stack: Stack, client: Client, id: string, path: string, body: unknown = {}, method = 'POST'): Promise<Vm> {
  const res = await client.request(method, `/api/vms/${id}/${path}`, body);
  expect(res.status, res.text).toBe(202);
  return ended(stack, client, id);
}

/** Changing requests whose path ends like this. */
export const sent = (stack: Stack, tail: string, method?: string) =>
  stack.mutations().filter((r) => r.path.endsWith(tail) && (!method || r.method === method)).length;

/** A stack with an administrator and a user "bob" who has one running VM called "web". */
export async function withVm(options: StackOptions = {}, limits?: Partial<Limits>) {
  const stack = await Stack.start(options);
  const admin = await stack.admin();
  const bob = await stack.user(admin, 'bob', limits);
  const { id } = await bob.running('web');
  const stop = () => run(stack, bob, id, 'stop', { mode: 'force' });
  const usage = async () => (await bob.get('/api/me')).body.usage as Limits;
  return { stack, admin, bob, id, stop, usage };
}

const stacks: Stack[] = [];

/** VM 101 is the real test VM. No request the console sends may even mention it. */
export function assertVm101Untouched(stack: Stack): void {
  const named = stack.sim.requests.filter(
    (r) => r.vmids.includes(101) || /\/101(\/|$)/.test(r.path) || /-101-/.test(r.path + Object.values(r.values).join(' ')),
  );
  expect(named).toEqual([]);
}

afterEach(async () => {
  const all = stacks.splice(0);
  try {
    for (const s of all) assertVm101Untouched(s);
  } finally {
    for (const s of all) await s.stop();
  }
});
