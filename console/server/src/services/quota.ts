// The one place that compares what someone wants with what they may have.
import type { Limits } from '../api-types.js';
import type { Database } from '../db/open.js';
import { limitsOf, type UserRow } from '../db/users.js';
import { usageOf } from '../db/vms.js';
import { AppError } from '../errors.js';

const RESOURCES: [keyof Limits, string][] = [
  ['vms', 'VMs'], ['cores', 'vCPUs'], ['memoryMb', 'MB of memory'], ['diskGb', 'GB of disk'],
  ['snapshots', 'snapshots'], ['backups', 'backups'],
];

/**
 * Call inside the transaction that reserves. Always with the VM owner's row, also when an admin acts.
 * Only what grows is checked, so someone who is over a lowered limit can still make things smaller.
 */
export function requireQuota(db: Database, owner: UserRow, extra: Partial<Limits>): void {
  const used = usageOf(db, owner.id);
  const limits = limitsOf(owner);
  for (const [key, what] of RESOURCES) {
    const more = extra[key] ?? 0;
    if (more > 0 && used[key] + more > limits[key]) {
      throw new AppError(409, 'QUOTA_EXCEEDED', undefined, `This needs ${used[key] + more} ${what}; your limit is ${limits[key]}.`);
    }
  }
}
