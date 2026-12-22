// Every error code the browser can receive, with the plain-language message that goes with it.

export const ERROR_MESSAGES = {
  // Requests
  INVALID_INPUT: 'Some of the information sent is not valid.',
  JSON_REQUIRED: 'The request must be sent as JSON.',
  BAD_ORIGIN: 'The request did not come from this web page, so it was refused.',
  NOT_LOGGED_IN: 'Please log in.',
  PASSWORD_CHANGE_REQUIRED: 'Change your temporary password first.',
  ADMIN_ONLY: 'Only an administrator can do this.',
  NOT_FOUND: 'There is nothing at this address.',
  INTERNAL: 'Something went wrong in the console.',
  BAD_LOGIN: 'The user name or password is wrong.',
  TOO_MANY_ATTEMPTS: 'Too many attempts. Wait a while and try again.',
  WEAK_PASSWORD: 'The new password must have 12 to 128 characters and must not be your user name.',
  WRONG_PASSWORD: 'The current password is wrong.',
  VM_NOT_FOUND: 'This VM does not exist.',
  USER_NOT_FOUND: 'This user does not exist.',
  TEMPLATE_NOT_FOUND: 'This template does not exist.',
  QUOTA_EXCEEDED: 'This would take you over your limit.',
  TEMPLATE_NOT_AVAILABLE: 'This template is not available.',
  DISK_TOO_SMALL: 'The disk of this size is smaller than the template needs.',
  NAME_TAKEN: 'This name is already in use.',
  NO_VMID_LEFT: 'There is no free VM number left. Ask the administrator.',
  VM_BUSY: 'Something is already being done with this VM. Wait until it has finished.',
  WRONG_STATE: 'The VM is not in the right state for this.',
  NAME_MISMATCH: 'The name you typed does not match the VM.',
  TEMPLATE_UNSUITABLE: 'This VM cannot be used as a template.',
  LAST_ADMIN: 'This is the last active administrator.',
  USE_CHANGE_PASSWORD: 'To change your own password, use "Change password".',
  TOO_MANY_SCREENS: 'Too many VM screens are open. Close one first.',
  PROXMOX_UNREACHABLE: 'The virtualisation cluster cannot be reached at the moment.',
  PROXMOX_ERROR: 'The virtualisation cluster refused the request.',
  MISSING_PERMISSION: "The console's Proxmox token is not allowed to do this.",
  // Jobs and VMs
  OWNER_DISABLED: 'The account that owns this VM is disabled.',
  CLONE_FAILED: 'Copying the template failed.',
  CLONE_TIMEOUT: 'Copying the template took too long and was stopped.',
  CLONE_UNKNOWN: 'The console cannot tell whether the copy was made. An administrator has to check.',
  CONFIGURE_FAILED: 'Setting up CPU, memory, network or login failed.',
  RESIZE_FAILED: 'Making the disk bigger failed.',
  NETWORK_NOT_ALLOWED: 'The VM has a network card on a network that is not allowed, so it was not started.',
  VERIFY_FAILED: 'The finished VM does not match what was asked for.',
  START_FAILED: 'The VM could not be started. You can try again.',
  STOP_FAILED: 'The VM could not be stopped.',
  SHUTDOWN_TIMEOUT: 'The VM did not switch off in time. Use "Force stop".',
  DELETE_FAILED: 'Deleting the VM failed.',
  CLEANUP_FAILED: 'Removing the unfinished VM failed. An administrator has to check.',
  VM_LOCKED: 'Proxmox is using this VM, perhaps for the nightly backup. Try again later.',
  SECRET_LOST: "The saved login password can no longer be read (the console's secret key changed).",
  NOT_OUR_VM: 'The console could not confirm that this VM is one it created, so it did not touch it.',
  NOT_FOUND_IN_PROXMOX: 'The VM was not found on the cluster. An administrator has to check.',
  SIZE_MISMATCH: "The VM's processors or memory differ from what the console allows.",
  ACTION_UNKNOWN: 'The console cannot tell whether this happened.',
  POWER_FAILED: 'The VM did not do what was asked of it.',
  KEY_NOT_FOUND: 'This SSH key does not exist.',
  TOO_MANY_KEYS: 'You can save at most 10 SSH keys.',
  HAS_SNAPSHOTS: 'This VM has snapshots, so its disks cannot be added, removed or restored.',
  DISK_NOT_FOUND: 'This disk does not exist.',
  BOOT_DISK: 'The system disk cannot be removed.',
  TOO_MANY_DISKS: 'A VM can have at most 4 extra disks.',
  SNAPSHOT_NOT_FOUND: 'This snapshot does not exist.',
  DISK_FAILED: 'Changing the disk failed.',
  SNAPSHOT_FAILED: 'The snapshot could not be taken or removed.',
  ROLLBACK_FAILED: 'Rolling back to the snapshot failed.',
  FIREWALL_FAILED: 'The security group could not be applied.',
  DISKS_CHANGED: 'This VM now has a disk that the backup does not contain.',
  BACKUP_NOT_FOUND: 'This backup does not exist.',
  BACKUPS_OFF: 'Backups are not switched on in this console.',
  BACKUP_FAILED: 'The backup could not be made or removed.',
  RESTORE_FAILED: "Restoring failed. The VM's disks may be incomplete.",
} as const;

export type ErrorCode = keyof typeof ERROR_MESSAGES;

export const STEP_LABELS = {
  queued: 'Waiting in the queue',
  prepare: 'Checking the request',
  clone: 'Starting the copy',
  reconcile: 'Finding out whether the copy started',
  clone_wait: 'Copying the template',
  configure: 'Setting up CPU, memory, network and login',
  resize: 'Growing the disk',
  verify: 'Checking the network',
  start: 'Starting the VM',
  cleanup: 'Removing the unfinished VM',
  stop: 'Stopping the VM',
  delete: 'Deleting the VM',
  reboot: 'Restarting the VM',
  reset: 'Resetting the VM',
  pause: 'Pausing the VM',
  resume: 'Resuming the VM',
  apply_config: 'Saving the settings',
  disk: 'Changing the disk',
  snapshot: 'Working on the snapshot',
  rollback: 'Rolling back the disks',
  normalise: "Putting the VM's settings back",
  firewall: 'Applying the security group',
  backup: 'Working on the backup',
  restore: 'Restoring the disks',
  delete_backups: 'Deleting its backups',
} as const;

export type JobStep = keyof typeof STEP_LABELS;

export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string = ERROR_MESSAGES[code],
    readonly detail?: string,
  ) {
    super(message);
  }
}

export function messageFor(code: string): string {
  return ERROR_MESSAGES[code as ErrorCode] ?? ERROR_MESSAGES.INTERNAL;
}
