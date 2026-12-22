import type { VmState } from '../../../server/src/api-types.ts';
import { STATE_LABEL } from '../messages.ts';

const TONE: Record<VmState, string> = {
  running: 'on', stopped: 'off', deleted: 'off', queued: 'work', creating: 'work', deleting: 'work',
  create_failed: 'bad', cleanup_failed: 'bad', delete_failed: 'bad',
};

export function StateBadge({ state }: { state: VmState }) {
  return <span className={`state state-${TONE[state]}`}>{STATE_LABEL[state]}</span>;
}
