// startSim(): a fake Proxmox cluster on two random loopback ports, one for the API and one for test control.
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApi, type LoggedRequest } from './api.js';
import { createControl, Injections, INJECT_KINDS, type Injection, type SimControl } from './control.js';
import { initialState, type SimState } from './state.js';
import { TaskRunner } from './tasks.js';

export type { LoggedRequest } from './api.js';
export type { Injection, InjectKind, SimControl, VmPatch } from './control.js';
export type { SimState, SimVm } from './state.js';
export type { SimTask } from './tasks.js';
export { vncResponse } from './rfb.js';

export interface SimOptions {
  cloneMs: number;
  otherMs: number;
  /** 0 picks a free port. */
  apiPort: number;
  controlPort: number;
  /** How long a screen port waits for a connection (Proxmox: 10 s). */
  vncTtlMs: number;
  /** How long the cluster-wide list keeps showing an old running/stopped status (Proxmox: about 10 s). */
  statusLagMs: number;
  /** How long after a reboot task has ended the guest is started again. */
  rebootStartMs: number;
  /** The token also has the optional Sys.Audit rights. */
  audit: boolean;
  /** The token may also use the backup storage. */
  backups: boolean;
}

export interface Sim {
  apiUrl: string;
  controlUrl: string;
  tokenId: string;
  tokenSecret: string;
  requests: LoggedRequest[];
  state: SimState;
  tasks: TaskRunner;
  control: SimControl;
  stop(): Promise<void>;
}

function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}

export async function startSim(opts: Partial<SimOptions> = {}): Promise<Sim> {
  const o: SimOptions = { cloneMs: 200, otherMs: 20, apiPort: 0, controlPort: 0, vncTtlMs: 10_000, statusLagMs: 0, rebootStartMs: 100, audit: false, backups: false, ...opts };
  const state = initialState(o.audit, o.backups);
  const injections = new Injections();
  const tasks = new TaskRunner();
  const requests: LoggedRequest[] = [];
  const tokenId = 'console@pve!sim';
  const tokenSecret = randomUUID();
  const api = createApi({
    state, injections, tasks, requests, tokenId, tokenSecret, cloneMs: o.cloneMs, otherMs: o.otherMs, vncTtlMs: o.vncTtlMs, statusLagMs: o.statusLagMs,
    rebootStartMs: o.rebootStartMs,
  });
  const control = createControl(state, injections, o.statusLagMs, () => initialState(o.audit, o.backups), () => {
    tasks.clear();
    api.closeScreens();
    requests.length = 0;
  }, api.vmChanged);

  const apiServer = createServer((req, res) => void api.handle(req, res));
  apiServer.on('upgrade', api.upgrade);

  const controlServer = createServer((req, res) => {
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    // A web page must not be able to drive the simulator through the developer's browser.
    if (req.method === 'POST' && req.headers['content-type'] !== 'application/json') return reply(415, { error: 'send JSON' });
    let text = '';
    req.on('data', (c) => (text += c));
    req.on('end', () => {
      try {
        const body = text ? JSON.parse(text) : {};
        const route = `${req.method} ${req.url}`;
        if (route === 'GET /requests') return reply(200, requests);
        if (route === 'GET /state') return reply(200, { vms: [...state.vms.values()] });
        if (route === 'POST /inject') {
          if (!INJECT_KINDS.includes(body.kind)) return reply(400, { error: 'unknown kind' });
          control.inject(body as Injection);
        } else if (route === 'POST /reset') control.reset();
        else if (route === 'POST /migrate') control.migrate(body.vmid, body.node);
        else if (route === 'POST /vm/patch') control.patch(body.vmid, body);
        else return reply(404, { error: 'not found' });
        reply(200, { ok: true });
      } catch {
        reply(400, { error: 'bad request' });
      }
    });
  });

  const apiPort = await listen(apiServer, o.apiPort);
  const controlPort = await listen(controlServer, o.controlPort);
  return {
    apiUrl: `http://127.0.0.1:${apiPort}`,
    controlUrl: `http://127.0.0.1:${controlPort}`,
    tokenId,
    tokenSecret,
    requests,
    state,
    tasks,
    control,
    async stop() {
      tasks.clear();
      api.closeScreens();
      await Promise.all([close(apiServer), close(controlServer)]);
    },
  };
}
