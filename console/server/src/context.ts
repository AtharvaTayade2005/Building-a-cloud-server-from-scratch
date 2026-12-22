// The things most parts of the server need, passed around as one object.
import type { Config } from './config.js';
import type { ConsoleHub } from './console/hub.js';
import type { Database } from './db/open.js';
import type { ProxmoxClient } from './proxmox/client.js';

export interface Context {
  config: Config;
  db: Database;
  client: ProxmoxClient;
  hub: ConsoleHub;
  now: () => number;
  log: (line: string) => void;
  /** Tells the job runner there may be new work. */
  wake: () => void;
}
