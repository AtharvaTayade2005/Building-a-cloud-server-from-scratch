// Wires everything together. main.ts uses it to run the console, and the tests use it the same way.
import { existsSync, readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import fastifyCookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import type { ApiErrorBody } from './api-types.js';
import { ConfigError, type Config } from './config.js';
import { ConsoleHub } from './console/hub.js';
import { attachUpgrade } from './console/upgrade.js';
import type { Context } from './context.js';
import { addAudit } from './db/audit.js';
import { openDb } from './db/open.js';
import { countUsers, insertUser } from './db/users.js';
import { AppError, ERROR_MESSAGES, type ErrorCode } from './errors.js';
import { JobRunner } from './jobs/runner.js';
import { clientFor, PveError, PveUnreachable } from './proxmox/client.js';
import { GuardError } from './proxmox/guard.js';
import { adminRoutes } from './routes/admin.js';
import { authRoutes } from './routes/auth.js';
import { keyRoutes } from './routes/keys.js';
import { miscRoutes } from './routes/misc.js';
import type { RouteDeps } from './routes/route.js';
import { vmFeatureRoutes } from './routes/vm-features.js';
import { vmRoutes } from './routes/vms.js';
import { isJson, originAllowed, securityHeaders } from './security/http-guards.js';
import { hashPassword, setScryptCost } from './security/passwords.js';
import { redact } from './security/redact.js';
import { AuthService } from './services/auth.js';
import { Monitor } from './services/monitor.js';
import { TemplateService } from './services/templates.js';
import { UserService } from './services/users.js';
import { VmActions } from './services/vm-actions.js';
import { VmService } from './services/vms.js';

export interface BuildOptions {
  /** A fake clock for tests of expiry times. */
  now?: () => number;
  log?: (line: string) => void;
  /** Cheaper password hashing for tests. */
  scryptLogN?: number;
}

export interface ConsoleApp {
  fastify: FastifyInstance;
  ctx: Context;
  routes: { method: string; url: string }[];
  stats: { maxBuffered: number };
  monitor: Monitor;
  /** Listens, resumes unfinished jobs and returns the local address. */
  start(): Promise<string>;
  close(): Promise<void>;
  /** Stops at once, as if the process had been killed (for tests). */
  abort(): Promise<void>;
}

const CHANGES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const errorBody = (code: ErrorCode, message: string = ERROR_MESSAGES[code], detail?: string): ApiErrorBody => ({
  error: { code, message, ...(detail ? { detail } : {}) },
});

export async function buildApp(config: Config, options: BuildOptions = {}): Promise<ConsoleApp> {
  const now = options.now ?? Date.now;
  const sink = options.log ?? ((line: string) => console.log(line));
  const secrets = [config.pveTokenSecret, config.appSecret.toString('base64'), config.bootstrapAdminPassword ?? ''];
  const log = (line: string) => sink(redact(line, secrets));
  if (options.scryptLogN !== undefined) setScryptCost(options.scryptLogN);

  const db = openDb(config.dbPath);
  try {
    if (countUsers(db) === 0) {
      if (!config.bootstrapAdminPassword) {
        throw new ConfigError([config.bootstrapAdminProblem ?? 'BOOTSTRAP_ADMIN_PASSWORD: is required while there are no users']);
      }
      const passwordHash = await hashPassword(config.bootstrapAdminPassword);
      insertUser(db, { username: config.bootstrapAdminUser, passwordHash, role: 'admin', limits: config.defaultLimits, now: now() });
      addAudit(db, { at: now(), action: 'user.create', targetType: 'user', targetId: config.bootstrapAdminUser, result: 'ok', detail: 'first administrator' });
      log(`created the first administrator "${config.bootstrapAdminUser}"`);
    }
  } catch (err) {
    db.close();
    throw err;
  }

  const client = clientFor(config);
  const hub = new ConsoleHub();
  let runner: JobRunner | undefined;
  const ctx: Context = { config, db, client, hub, now, log, wake: () => runner?.wake() };
  const auth = new AuthService(ctx);
  const templates = new TemplateService(ctx);
  const monitor = new Monitor(ctx);
  runner = new JobRunner(ctx, templates);

  const tls = config.tlsCert && config.tlsKey ? { cert: readFileSync(config.tlsCert), key: readFileSync(config.tlsKey) } : null;
  const fastify = Fastify({
    bodyLimit: 64 * 1024,
    // One proxy in front: use the address it added, not one the browser may have made up.
    trustProxy: config.trustProxy ? (_address: string, hop: number) => hop === 0 : false,
    forceCloseConnections: true,
    ...(tls ? { https: tls } : {}),
  }) as unknown as FastifyInstance;

  const routes: ConsoleApp['routes'] = [];
  fastify.addHook('onRoute', (r) => {
    for (const method of [r.method].flat()) routes.push({ method, url: r.url });
  });

  const headers = securityHeaders(config.publicUrl);
  fastify.addHook('onRequest', (req, reply, done) => {
    reply.headers(headers);
    if (req.url.startsWith('/api/') || req.url === '/healthz') reply.header('cache-control', 'no-store');
    if (CHANGES.has(req.method)) {
      // Checked before the session, so another website cannot use the visitor's cookie.
      if (!originAllowed(req.headers.origin, config.publicUrl)) return void reply.code(403).send(errorBody('BAD_ORIGIN'));
      if (!isJson(req.headers['content-type'])) return void reply.code(415).send(errorBody('JSON_REQUIRED'));
    }
    done();
  });
  // Method, path without the query, status and time. Never headers or bodies.
  fastify.addHook('onResponse', (req, reply, done) => {
    log(`${req.method} ${req.url.split('?')[0]} ${reply.statusCode} ${Math.round(reply.elapsedTime)}ms`);
    done();
  });

  fastify.setErrorHandler((err: FastifyError, req, reply) => {
    if (err instanceof AppError) return reply.code(err.status).send(errorBody(err.code, err.message, err.detail));
    if (err instanceof PveUnreachable) return reply.code(502).send(errorBody('PROXMOX_UNREACHABLE'));
    if (err instanceof PveError) {
      const code = err.status === 403 ? 'MISSING_PERMISSION' : 'PROXMOX_ERROR';
      return reply.code(502).send(errorBody(code, undefined, redact(err.pveMessage, secrets)));
    }
    if (err instanceof GuardError) return reply.code(409).send(errorBody('NOT_OUR_VM'));
    if (err.statusCode && err.statusCode >= 400 && err.statusCode < 500) return reply.code(err.statusCode).send(errorBody('INVALID_INPUT'));
    log(`request ${req.id} failed: ${err.stack ?? err.message}`);
    return reply.code(500).send(errorBody('INTERNAL', undefined, `Request ${req.id}`));
  });

  await fastify.register(fastifyCookie);
  const hasWeb = existsSync(join(config.webDir, 'index.html'));
  if (hasWeb) await fastify.register(fastifyStatic, { root: config.webDir, dotfiles: 'ignore' });
  else log('the web page is not built; serving the API only');
  fastify.setNotFoundHandler((req, reply) => {
    // The page handles its own addresses (/vms, /login, ...), so they all get index.html.
    // Not for /assets/: after an update an old tab asks for files that are gone, and must be told so.
    const page = !req.url.startsWith('/api/') && !req.url.startsWith('/assets/');
    if (hasWeb && (req.method === 'GET' || req.method === 'HEAD') && page) return reply.sendFile('index.html');
    return reply.code(404).send(errorBody('NOT_FOUND'));
  });

  const secure = config.publicUrl.protocol === 'https:';
  const cookie = { name: secure ? '__Host-console_session' : 'console_session', secure };
  const deps: RouteDeps = { app: fastify, ctx, auth, users: new UserService(ctx), templates, vms: new VmService(ctx), actions: new VmActions(ctx), monitor, cookie };
  miscRoutes(deps);
  authRoutes(deps);
  vmRoutes(deps);
  vmFeatureRoutes(deps);
  keyRoutes(deps);
  adminRoutes(deps);

  const stats = { maxBuffered: 0 };
  const upgrades = attachUpgrade(fastify.server as Server, {
    ctx, auth, stats,
    cookieOf: (req) => fastify.parseCookie(req.headers.cookie ?? '')[cookie.name],
  });

  let closed = false;
  const shutdown = async (graceMs: number) => {
    if (closed) return;
    closed = true;
    monitor.stop();
    hub.closeAll();
    const stopping = runner.stop(graceMs);
    if (graceMs === 0) client.close();
    await stopping;
    client.close();
    // Give open screens a moment to say goodbye, then cut whatever is left.
    const cut = setTimeout(() => upgrades.destroyAll(), Math.min(graceMs, 500));
    await fastify.close();
    clearTimeout(cut);
    upgrades.destroyAll();
    db.close();
  };

  return {
    fastify, ctx, routes, stats, monitor,
    async start() {
      await fastify.listen({ host: config.listenHost, port: config.listenPort });
      runner.start();
      monitor.start();
      const { port } = fastify.server.address() as AddressInfo;
      return `${tls ? 'https' : 'http'}://127.0.0.1:${port}`;
    },
    close: () => shutdown(5000),
    abort: () => shutdown(0),
  };
}
