import type { Audit } from '../../../server/src/api-types.ts';
import { plain, when } from '../format.ts';
import { ACTION_LABEL, describeResult, describeTarget } from '../actions.ts';

export function ActivityList({ items, full }: { items: Audit[]; full?: boolean }) {
  if (items.length === 0) return <p className="hint">Nothing here yet.</p>;
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr><th>When</th><th>Who</th><th>What</th><th>On</th><th>Result</th><th>Details</th>{full && <th>From</th>}</tr>
        </thead>
        <tbody>
          {items.map((a) => ({ ...a, ...describeTarget(a) })).map((a) => (
            <tr key={a.id}>
              <td className="nowrap">{when(a.at)}</td>
              <td>{a.actor ?? (a.action === 'login' ? 'Unknown' : 'Console')}</td>
              <td>{ACTION_LABEL[a.action] ?? plain(a.action)}</td>
              <td>{a.on}</td>
              <td className={a.result === 'ok' ? '' : 'text-bad'}>{describeResult(a, a.note)}</td>
              <td className="wrap">{a.note === 'done' || a.note === 'requested' ? '' : a.note}</td>
              {full && <td>{a.address ?? ''}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
