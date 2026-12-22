import type { JobKind, VmState } from '../../server/src/api-types.ts';

/** What the person can do about a problem. The server's own message says what happened. */
export const NEXT_STEP: Record<string, string> = {
  NETWORK: 'Check that you are on the campus network, then try again.',
  INTERNAL: 'Try again. If it keeps happening, give an admin the time and the page you were on.',
  INVALID_INPUT: 'Check the fields and try again.',
  JSON_REQUIRED: 'Reload the page and try again.',
  BAD_ORIGIN: 'Open the console at its usual address, then try again.',
  NOT_FOUND: 'Go back and choose the item again.',
  NOT_LOGGED_IN: 'Log in again.',
  PASSWORD_CHANGE_REQUIRED: 'Choose your own password first.',
  ADMIN_ONLY: 'Ask an admin to do this.',
  BAD_LOGIN: 'Check the user name and password. If you forgot it, ask an admin for a new one.',
  TOO_MANY_ATTEMPTS: 'Wait a few minutes, then try again.',
  WRONG_PASSWORD: 'Type the password you logged in with.',
  WEAK_PASSWORD: 'Use at least 12 characters. A few random words work well.',
  VM_NOT_FOUND: 'It may have been deleted. Go back to your VMs.',
  USER_NOT_FOUND: 'Reload the page to see the current users.',
  TEMPLATE_NOT_FOUND: 'Reload the page to see the current templates.',
  TOO_MANY_SCREENS: 'Close another VM screen, then open this one again.',
  VM_BUSY: 'Wait for the current action to finish, then try again.',
  WRONG_STATE: 'The VM has changed since this page loaded. Look at its state and try again.',
  NAME_MISMATCH: "Type the VM's name exactly as shown.",
  QUOTA_EXCEEDED: 'Choose a smaller size, delete a VM you no longer need, or ask an admin for a higher limit.',
  TEMPLATE_NOT_AVAILABLE: 'Choose another template.',
  DISK_TOO_SMALL: 'Choose a larger size.',
  NAME_TAKEN: 'Choose another name.',
  NO_VMID_LEFT: 'Ask an admin to free some VMs or widen the VM number range.',
  LAST_ADMIN: 'Make someone else an admin first.',
  USE_CHANGE_PASSWORD: 'Use "Change password" in your own menu.',
  TEMPLATE_UNSUITABLE: 'Fix the listed problems in Proxmox, then approve it again.',
  PROXMOX_UNREACHABLE: 'Your VMs keep running. Try again in a minute; if it stays like this, tell an admin.',
  PROXMOX_ERROR: 'Try again. If it keeps happening, show an admin the details.',
  OWNER_DISABLED: 'An admin has to enable the account first.',
  NETWORK_NOT_ALLOWED: 'The VM was not started, for safety. Tell an admin: the template needs checking.',
  VERIFY_FAILED: 'The VM did not come out as ordered, so it was not started. Launch it again; if it repeats, tell an admin.',
  START_FAILED: 'The VM was created and kept. Press Start to try again.',
  STOP_FAILED: 'Try again, or use Force stop.',
  SHUTDOWN_TIMEOUT: 'Use Force stop. It is like pulling the power cable, so save your work first if you can.',
  VM_LOCKED: 'Proxmox is using this VM, perhaps for the nightly backup. Try again later.',
  CLONE_FAILED: 'Launch it again. If copying keeps failing, the storage may be overloaded: tell an admin.',
  CLONE_TIMEOUT: 'The storage is very slow right now. Try again later.',
  CLONE_UNKNOWN: 'An admin needs to look in Proxmox, because the console could not tell what was left behind.',
  CONFIGURE_FAILED: 'Try again, or launch it again if it was being created. If it repeats, tell an admin.',
  RESIZE_FAILED: 'Launch it again. If it repeats, tell an admin.',
  CLEANUP_FAILED: 'An admin needs to look at what is left in Proxmox.',
  DELETE_FAILED: 'An admin needs to retry the deletion.',
  NOT_OUR_VM: 'The console could not prove this VM is its own, so it changed nothing. Tell an admin.',
  SECRET_LOST: 'Launch it again and type the VM password again.',
  MISSING_PERMISSION: 'An admin should run the preflight check.',
  SIZE_MISMATCH: 'Choose "Change size" to set them again.',
  ACTION_UNKNOWN: 'Look at the VM, then try again if needed.',
  POWER_FAILED: 'Try again; if it repeats, tell an admin.',
  KEY_NOT_FOUND: 'Reload the page to see your current keys.',
  TOO_MANY_KEYS: "Delete one you don't use.",
  NOT_FOUND_IN_PROXMOX: 'It may have been removed directly in Proxmox. Ask an admin.',
};

export function nextStep(code: string): string {
  return NEXT_STEP[code] ?? NEXT_STEP.INTERNAL!;
}

export const STATE_LABEL: Record<VmState, string> = {
  queued: 'Waiting in line',
  creating: 'Being created',
  running: 'Running',
  stopped: 'Stopped',
  deleting: 'Being deleted',
  deleted: 'Deleted',
  create_failed: 'Creation failed',
  cleanup_failed: 'Needs an admin',
  delete_failed: 'Deletion failed',
};

/** The stages a person sees, and which of the server's job steps belong to each. */
export const CREATE_STAGES = [
  { label: 'Wait in line', steps: ['queued', 'prepare'], about: 'VMs are created one at a time, because the storage is slow.' },
  { label: 'Copy template', steps: ['clone', 'reconcile', 'clone_wait'], about: "This is the long part. It can take many minutes, and you don't have to stay on this page." },
  { label: 'Set up', steps: ['configure'], about: 'Setting processors, memory, network and your login.' },
  { label: 'Grow disk', steps: ['resize'], about: 'Making the disk as large as you chose.' },
  { label: 'Safety check', steps: ['verify'], about: 'Checking the VM is only on the lab network.' },
  { label: 'Start', steps: ['start'], about: 'Switching it on.' },
] as const;

export const JOB_LABEL: Record<JobKind, string> = {
  create: 'Creating', start: 'Starting', stop: 'Stopping', delete: 'Deleting',
  reboot: 'Rebooting', reset: 'Resetting', pause: 'Pausing', resume: 'Resuming',
  change_size: 'Changing size', start_at_boot: 'Changing start at boot',
};
