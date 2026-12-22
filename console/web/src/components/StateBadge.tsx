import type { VmState } from '../../../server/src/api-types.ts';
import { STATE_LABEL } from '../messages.ts';

/** on: fine. work: busy, the light blinks. wait: someone has to do something. bad: failed or blocked. off: not in use. */
type Tone = 'on' | 'work' | 'wait' | 'bad' | 'off';

const TONE: Record<VmState, Tone> = {
  running: 'on', stopped: 'off', deleted: 'off', queued: 'work', creating: 'work', deleting: 'work',
  create_failed: 'bad', cleanup_failed: 'bad', delete_failed: 'bad',
};

/** The one status light used for VMs, accounts and templates. */
export function StatusLight({ tone, label }: { tone: Tone; label: string }) {
  return <span className={`state state-${tone}`}>{label}</span>;
}

export function StateBadge({ state, paused }: { state: VmState; paused?: boolean }) {
  // Someone has to resume it, so it is not "running" to the person looking.
  if (paused) return <StatusLight tone="wait" label="Paused" />;
  return <StatusLight tone={TONE[state]} label={STATE_LABEL[state]} />;
}
