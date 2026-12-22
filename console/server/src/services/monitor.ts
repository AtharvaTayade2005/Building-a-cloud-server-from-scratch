// Copies the real running/stopped status from Proxmox, so changes made elsewhere show up. It only reads.
import type { Context } from '../context.js';
import type { VmRow } from '../db/vms.js';
import type { ClusterVm } from '../proxmox/types.js';

const IDLE = "state IN ('running','stopped') AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.vm_id = vms.id AND j.status IN ('queued','running'))";

export class Monitor {
  reachable = false;
  lastContactAt: number | null = null;
  private timer?: NodeJS.Timeout;
  private stopped = false;

  constructor(private readonly ctx: Context) {}

  start(): void {
    const loop = async () => {
      await this.tick();
      if (!this.stopped) this.timer = setTimeout(loop, this.ctx.config.timing.monitorMs);
    };
    void loop();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  async tick(): Promise<void> {
    const { db, client, hub, now, log } = this.ctx;
    // Rows are read before asking Proxmox: a VM made after the question was asked must not look "missing".
    try {
      const rows = () => db.prepare<[], VmRow>(`SELECT * FROM vms WHERE ${IDLE}`).all();
      const before = new Map(rows().map((r) => [r.id, r.updated_at]));
      const vms = new Map<number, ClusterVm>((await client.listVms()).map((v) => [v.vmid, v]));
      if (this.stopped) return;
      this.reachable = true;
      this.lastContactAt = now();
      for (const row of rows()) {
        if (this.stopped) return;
        if (before.get(row.id) !== row.updated_at) continue; // changed meanwhile; look again next time
        const real = vms.get(row.vmid);
        if (!real) {
          // Never conclude that it was deleted: it may only be hidden. Keep the state and flag it.
          if (row.error_code !== 'NOT_FOUND_IN_PROXMOX') {
            db.prepare("UPDATE vms SET error_code = 'NOT_FOUND_IN_PROXMOX', error_detail = NULL WHERE id = ?").run(row.id);
          }
          continue;
        }
        if (row.error_code === 'NOT_FOUND_IN_PROXMOX') db.prepare('UPDATE vms SET error_code = NULL WHERE id = ?').run(row.id);
        // The list shows a paused VM as "paused".
        const listed = real.status === 'paused' ? { state: 'running', paused: 1 } : { state: real.status, paused: 0 };
        if (listed.state !== 'running' && listed.state !== 'stopped') continue;
        if (listed.state === row.state && listed.paused === row.paused) continue;
        // The list can be seconds old, so a difference is only a hint. Ask the VM's node before believing it.
        let answer: { status: string; qmpstatus?: string };
        try {
          answer = await client.getStatus(real.node, real.vmid);
        } catch {
          continue; // moved or node busy: look again next time
        }
        if (this.stopped) return;
        const { status } = answer;
        const paused = status === 'running' && answer.qmpstatus === 'paused' ? 1 : 0;
        if ((status !== 'running' && status !== 'stopped') || (status === row.state && paused === row.paused)) continue;
        // A job may have touched the row while we were asking.
        const changed = db
          .prepare(`UPDATE vms SET state = ?, paused = ?, updated_at = ? WHERE id = ? AND updated_at = ? AND ${IDLE}`)
          .run(status, paused, now(), row.id, row.updated_at).changes;
        if (changed && status === 'stopped') hub.closeByVm(row.id);
      }
    } catch (err) {
      if (this.stopped) return;
      this.reachable = false;
      log(`monitor: ${err instanceof Error ? err.message : 'failed'}`);
    }
  }
}
