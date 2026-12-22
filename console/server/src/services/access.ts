// The ONLY way a route gets hold of a VM. Someone else's VM and a VM that does not exist give exactly the
// same answer, so nobody can find out which IDs exist.
import type { Database } from '../db/open.js';
import type { UserRow } from '../db/users.js';
import { findVm, type VmRow } from '../db/vms.js';
import { AppError } from '../errors.js';

export type Need = 'view' | 'control' | 'screen';

export function loadVmFor(db: Database, user: UserRow, publicId: string, need: Need): VmRow {
  const vm = findVm(db, publicId);
  const owner = vm?.owner_id === user.id;
  // An admin may look at and control any VM, but may not see inside it.
  const allowed = owner || (user.role === 'admin' && need !== 'screen');
  if (!vm || vm.state === 'deleted' || !allowed) throw new AppError(404, 'VM_NOT_FOUND');
  return vm;
}
