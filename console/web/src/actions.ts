import type { Audit } from '../../server/src/api-types.ts';

/** Plain names for the action codes in the activity log. */
export const ACTION_LABEL: Record<string, string> = {
  login: 'Log in',
  logout: 'Log out',
  'password.change': 'Change password',
  'vm.create': 'Launch VM',
  'vm.start': 'Start VM',
  'vm.stop': 'Stop VM',
  'vm.delete': 'Delete VM',
  'vm.screen': 'Open VM screen',
  'vm.reboot': 'Reboot VM',
  'vm.reset': 'Reset VM',
  'vm.pause': 'Pause VM',
  'vm.resume': 'Resume VM',
  'vm.change_size': 'Change VM size',
  'vm.start_at_boot': 'Change start at boot',
  'vm.disk_add': 'Add disk',
  'vm.disk_grow': 'Grow disk',
  'vm.disk_remove': 'Remove disk',
  'vm.snapshot_create': 'Take snapshot',
  'vm.snapshot_delete': 'Delete snapshot',
  'vm.rollback': 'Roll back to snapshot',
  'vm.backup_create': 'Make backup',
  'vm.backup_delete': 'Delete backup',
  'vm.restore': 'Restore backup',
  'backup.left_behind': 'Backups left in storage',
  'vm.firewall': 'Change security group',
  'vm.notes': 'Edit notes and tags',
  'key.create': 'Save SSH key',
  'key.delete': 'Remove SSH key',
  'user.create': 'Add user',
  'user.disable': 'Disable user',
  'user.enable': 'Enable user',
  'user.role': 'Change role',
  'user.limits': 'Change limits',
  'user.reset_password': 'Reset password',
  'template.approve': 'Approve template',
  'template.withdraw': 'Withdraw template',
};

/** The log stores a VM's random ID as target, and "name" or "name: more" as detail. People want the name. */
export function describeTarget(a: Audit): { on: string; note: string } {
  if (a.targetType !== 'vm' || !a.detail) return { on: a.target ?? '', note: a.detail ?? '' };
  const [name = '', ...rest] = a.detail.split(': ');
  return { on: name, note: rest.join(': ') };
}

const JOB_ACTIONS = new Set([
  'vm.create', 'vm.start', 'vm.stop', 'vm.delete', 'vm.reboot', 'vm.reset', 'vm.pause', 'vm.resume', 'vm.change_size', 'vm.start_at_boot',
  'vm.disk_add', 'vm.disk_grow', 'vm.disk_remove', 'vm.snapshot_create', 'vm.snapshot_delete', 'vm.rollback', 'vm.firewall', 'vm.backup_create', 'vm.backup_delete', 'vm.restore',
]);

/** Work on a VM is logged twice: when someone asks for it, and when it ends. Only the second means it happened. */
export function describeResult(a: Audit, note: string): string {
  if (a.result === 'denied') return 'Refused';
  if (a.result === 'failed') return 'Failed';
  const isRequest = JOB_ACTIONS.has(a.action) && (note === '' || note === 'requested' || note === 'force');
  return isRequest ? 'Requested' : 'Done';
}
