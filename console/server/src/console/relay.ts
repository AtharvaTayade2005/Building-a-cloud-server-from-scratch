// Passes screen data between the browser and Proxmox, without letting a slow side fill up our memory, and
// ends screens that are idle, too old, or no longer allowed.
import type WebSocket from 'ws';
import { CLOSE } from './hub.js';

const HIGH_WATER = 1024 * 1024;
const LOW_WATER = 256 * 1024;

export interface RelayLimits {
  idleMs: number;
  maxMs: number;
  pingMs: number;
  recheckMs: number;
  stillAllowed(): boolean;
  /** The user typed or moved the mouse. */
  onActivity(): void;
  /** Ends the screen, closing both sides. */
  end(code: number, reason: string): void;
  onBuffered?(bytes: number): void;
}

/** When the receiver falls behind, stop reading from the sender until it has caught up. */
function forward(from: WebSocket, to: WebSocket, data: Buffer, onBuffered?: (n: number) => void): void {
  if (to.readyState !== to.OPEN) return;
  to.send(data, { binary: true }, () => {
    if (from.isPaused && to.bufferedAmount < LOW_WATER) from.resume();
  });
  onBuffered?.(to.bufferedAmount);
  if (to.bufferedAmount > HIGH_WATER) from.pause();
}

/** Returns a function that stops the timers. */
export function relay(browser: WebSocket, upstream: WebSocket, limits: RelayLimits): () => void {
  const expire = ([code, reason]: readonly [number, string]) => limits.end(code, reason);
  let idle = setTimeout(() => expire(CLOSE.idle), limits.idleMs);
  const max = setTimeout(() => expire(CLOSE.timeLimit), limits.maxMs);
  const recheck = setInterval(() => {
    if (!limits.stillAllowed()) expire(CLOSE.accessWithdrawn);
  }, limits.recheckMs);
  let answered = true;
  const ping = setInterval(() => {
    if (!answered) return browser.terminate();
    answered = false;
    browser.ping();
  }, limits.pingMs);
  browser.on('pong', () => (answered = true));

  browser.on('message', (data, isBinary) => {
    if (!isBinary) return;
    clearTimeout(idle);
    idle = setTimeout(() => expire(CLOSE.idle), limits.idleMs);
    limits.onActivity();
    forward(browser, upstream, data as Buffer);
  });
  upstream.on('message', (data, isBinary) => {
    if (isBinary) forward(upstream, browser, data as Buffer, limits.onBuffered);
  });

  return () => {
    clearTimeout(idle);
    clearTimeout(max);
    clearInterval(recheck);
    clearInterval(ping);
  };
}
