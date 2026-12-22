// A list of the VM screens that are open right now, so they can be closed the moment access ends.

export const CLOSE = {
  accessWithdrawn: [4401, 'ACCESS_WITHDRAWN'],
  idle: [4408, 'IDLE'],
  timeLimit: [4409, 'TIME_LIMIT'],
  vmStopped: [4410, 'VM_STOPPED'],
  proxmox: [4500, 'PROXMOX_ERROR'],
  shutdown: [1001, 'SERVER_SHUTDOWN'],
} as const;

/** Open screens per user. */
export const MAX_SCREENS = 2;

export interface ScreenHandle {
  userId: number;
  sessionId: number;
  vmId: number;
  close(code: number, reason: string): void;
}

export class ConsoleHub {
  private readonly open = new Set<ScreenHandle>();

  /** Returns a function that removes the screen from the list again. */
  register(handle: ScreenHandle): () => void {
    this.open.add(handle);
    return () => void this.open.delete(handle);
  }

  countFor(userId: number): number {
    return [...this.open].filter((h) => h.userId === userId).length;
  }

  private closeWhere(match: (h: ScreenHandle) => boolean, [code, reason]: readonly [number, string]): void {
    for (const h of this.open) {
      if (!match(h)) continue;
      this.open.delete(h);
      h.close(code, reason);
    }
  }

  closeByUser(id: number): void {
    this.closeWhere((h) => h.userId === id, CLOSE.accessWithdrawn);
  }
  closeBySession(id: number): void {
    this.closeWhere((h) => h.sessionId === id, CLOSE.accessWithdrawn);
  }
  closeByVm(id: number): void {
    this.closeWhere((h) => h.vmId === id, CLOSE.vmStopped);
  }
  closeAll(): void {
    this.closeWhere(() => true, CLOSE.shutdown);
  }
}
