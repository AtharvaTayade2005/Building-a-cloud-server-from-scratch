// Shared helpers for job steps: retrying while Proxmox is away, and waiting for a Proxmox task.
import { setTimeout as delay } from 'node:timers/promises';
import type { Context } from '../context.js';
import { updateJob, type JobPatch, type JobRow } from '../db/jobs.js';
import { AppError, type ErrorCode } from '../errors.js';
import { PveError, PveUnreachable } from '../proxmox/client.js';
import { GuardError } from '../proxmox/guard.js';
import { taskSucceeded } from '../proxmox/parse.js';
import { SecretError } from '../security/secretbox.js';
import type { TemplateService } from '../services/templates.js';

/** The console is shutting down: leave everything as it is, the next start carries on. */
export class Stopped extends Error {}
/** The job was changed by someone else (for example cancelled): do nothing more with it. */
export class Superseded extends Error {}

/** A step failed for a known reason. */
export class JobFailure extends Error {
  constructor(readonly code: ErrorCode, readonly detail?: string) {
    super(code);
  }
}

export interface JobCtx extends Context {
  templates: TemplateService;
  signal: AbortSignal;
  /** Only one clone request may be "in flight or unknown" at a time, so a lost one can be recognised. */
  cloneLock: () => Promise<() => void>;
}

export const MINUTE = 60_000;

export function check(ctx: JobCtx): void {
  if (ctx.signal.aborted) throw new Stopped();
}

export async function sleep(ctx: JobCtx, ms: number): Promise<void> {
  try {
    await delay(ms, undefined, { signal: ctx.signal });
  } catch {
    throw new Stopped();
  }
}

export function save(ctx: JobCtx, job: JobRow, patch: JobPatch): void {
  check(ctx);
  if (!updateJob(ctx.db, job, patch)) throw new Superseded();
}

/** Worth trying again for a read: Proxmox or a node is not answering properly. */
export const transientRead = (e: unknown) => e instanceof PveUnreachable || (e instanceof PveError && e.status >= 500);
/** For a change that is safe to repeat: only when there was no answer at all. */
export const transientWrite = (e: unknown) => e instanceof PveUnreachable;

export async function retry<T>(ctx: JobCtx, deadline: number, fn: () => Promise<T>, transient = transientRead): Promise<T> {
  let wait = ctx.config.timing.taskPollMs;
  for (;;) {
    check(ctx);
    try {
      const result = await fn();
      check(ctx);
      return result;
    } catch (err) {
      check(ctx);
      if (!transient(err) || ctx.now() >= deadline) throw err;
      await sleep(ctx, wait);
      wait = Math.min(wait * 2, ctx.config.timing.taskPollMs * 15);
    }
  }
}

/** Polls a task until it ends. null when the deadline passes first. */
export async function waitTask(
  ctx: JobCtx,
  upid: string,
  deadline: number,
  onTick?: () => Promise<void>,
): Promise<{ ok: boolean; exit: string } | null> {
  for (;;) {
    try {
      const status = await retry(ctx, deadline, () => ctx.client.taskStatus(upid));
      if (!status.running) {
        const exit = status.exitstatus ?? 'unknown';
        return { ok: taskSucceeded(exit), exit };
      }
      await onTick?.();
    } catch (err) {
      if (!transientRead(err)) throw err;
    }
    if (ctx.now() >= deadline) return null;
    await sleep(ctx, ctx.config.timing.taskPollMs);
  }
}

/** Turns whatever went wrong into an error code for the user and Proxmox's own words as detail. */
export function describeError(ctx: JobCtx, err: unknown, fallback: ErrorCode): { code: ErrorCode; detail: string | null } {
  // Proxmox often reports a lock as the result of the task rather than as an HTTP error.
  if (err instanceof JobFailure) return { code: /is locked/.test(err.detail ?? '') ? 'VM_LOCKED' : err.code, detail: err.detail ?? null };
  if (err instanceof AppError) return { code: err.code, detail: err.detail ?? null };
  if (err instanceof PveError) {
    const detail = [err.pveMessage, ...Object.entries(err.fieldErrors).map(([k, v]) => `${k}: ${v}`)].join('; ');
    if (err.status === 403) return { code: 'MISSING_PERMISSION', detail };
    return { code: /is locked/.test(err.pveMessage) ? 'VM_LOCKED' : fallback, detail };
  }
  // The network error names the management address, which students must not see: log it, don't show it.
  if (err instanceof PveUnreachable) {
    ctx.log(`job: ${err.message}`);
    return { code: 'PROXMOX_UNREACHABLE', detail: null };
  }
  if (err instanceof GuardError) return { code: 'NOT_OUR_VM', detail: err.reason };
  if (err instanceof SecretError) return { code: 'SECRET_LOST', detail: null };
  ctx.log(`job error: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
  return { code: 'INTERNAL', detail: null };
}
