import type { Audit } from '../../../server/src/api-types.ts';
import { plain, when } from '../format.ts';
import { ACTION_LABEL } from '../actions.ts';

const RESULT = { ok: 'Done', denied: 'Refused', failed: 'Failed' } as const;

export function ActivityList({ items, full }: { items: Audit[]; full?: boolean }) {
  if (items.length === 0) return <p className="hint">Nothing here yet.</p>;
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr><th>When</th><th>Who</th><th>What</th><th>On</th><th>Result</th>{full && <><th>From</th><th>Details</th></>}</tr>
        </thead>
        <tbody>
          {items.map((a) => (
            <tr key={a.id}>
              <td className="nowrap">{when(a.at)}</td>
              <td>{a.actor ?? 'Console'}</td>
              <td>{ACTION_LABEL[a.action] ?? plain(a.action)}</td>
              <td>{a.target ?? ''}</td>
              <td className={a.result === 'ok' ? '' : 'text-bad'}>{RESULT[a.result]}</td>
              {full && <><td>{a.address ?? ''}</td><td className="wrap">{a.detail ?? ''}</td></>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
