// Proxmox runs long work as "tasks": the request returns a task ID (UPID) and the client polls it.

export interface SimTask {
  upid: string;
  node: string;
  type: string;
  id: string;
  user: string;
  starttime: number;
  endtime?: number;
  running: boolean;
  exitstatus?: string;
  log: string[];
}

export interface TaskPlan {
  /** Total run time in milliseconds. */
  durationMs: number;
  /** Error text if the task should fail. */
  fail?: string;
  /** Runs when the task ends successfully. */
  onOk?: () => void;
  /** Runs when the task fails or is stopped. */
  onFail?: () => void;
  /** Called with 0..1 at a few points while the task runs. */
  onStep?: (fraction: number) => string | void;
}

const hex = (n: number) => n.toString(16).toUpperCase().padStart(8, '0');
const STEPS = 10;

export class TaskRunner {
  readonly tasks = new Map<string, SimTask>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly aborts = new Map<string, () => void>();
  private counter = 0;

  start(node: string, type: string, id: string, user: string, plan: TaskPlan): string {
    this.counter += 1;
    const now = Math.floor(Date.now() / 1000);
    const upid = `UPID:${node}:${hex(1000 + this.counter)}:${hex(this.counter * 100)}:${hex(now)}:${type}:${id}:${user}:`;
    const task: SimTask = { upid, node, type, id, user, starttime: now, running: true, log: [] };
    this.tasks.set(upid, task);

    let step = 0;
    const tick = () => {
      step += 1;
      const fraction = step / STEPS;
      // A failing task gets halfway, then stops with its error.
      if (plan.fail !== undefined && fraction >= 0.5) return this.finish(task, plan.fail, plan.onFail);
      const line = plan.onStep?.(fraction);
      if (line) task.log.push(line);
      if (step >= STEPS) return this.finish(task, 'OK', plan.onOk);
      this.timers.set(upid, setTimeout(tick, plan.durationMs / STEPS));
    };
    this.timers.set(upid, setTimeout(tick, plan.durationMs / STEPS));
    this.aborts.set(upid, () => this.finish(task, 'unexpected status', plan.onFail));
    return upid;
  }

  private finish(task: SimTask, exitstatus: string, then?: () => void): void {
    if (!task.running) return;
    clearTimeout(this.timers.get(task.upid));
    then?.();
    task.running = false;
    task.exitstatus = exitstatus;
    task.endtime = Math.floor(Date.now() / 1000);
    task.log.push(exitstatus === 'OK' ? 'TASK OK' : `TASK ERROR: ${exitstatus}`);
    this.timers.delete(task.upid);
    this.aborts.delete(task.upid);
  }

  abort(upid: string): void {
    this.aborts.get(upid)?.();
  }

  clear(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    this.aborts.clear();
    this.tasks.clear();
  }
}
