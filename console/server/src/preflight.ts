// A read-only check of the connection to Proxmox:  node --env-file=<console.env> server/dist/preflight.js
import { preflightCommand } from './services/preflight.js';

// Not process.exit(): the output must be written out first.
process.exitCode = await preflightCommand(process.env, (line) => console.log(line));
