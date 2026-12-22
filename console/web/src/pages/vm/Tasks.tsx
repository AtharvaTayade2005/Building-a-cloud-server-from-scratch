import type { VmTask } from '../../../../server/src/api-types.ts';
import { api } from '../../api.ts';
import { ErrorAlert } from '../../components/Alert.tsx';
import { Loading } from '../../components/Loading.tsx';
import { plain, when } from '../../format.ts';
import { usePolling } from '../../usePolling.ts';

const TASK_LABEL: Record<string, string> = {
  qmstart: 'Start', qmstop: 'Stop', qmshutdown: 'Shut down', qmreboot: 'Reboot', qmreset: 'Reset', qmpause: 'Pause', qmresume: 'Resume',
  qmconfig: 'Change settings', resize: 'Grow disk', qmdestroy: 'Delete', vncproxy: 'Open screen',
  qmsnapshot: 'Take snapshot', qmdelsnapshot: 'Delete snapshot', qmrollback: 'Roll back', vzdump: 'Back up', qmrestore: 'Restore', imgdel: 'Delete backup',
};
const RESULT: Record<VmTask['result'], string> = { running: 'Running', ok: 'Done', failed: 'Failed' };

/** What Proxmox itself did with this VM. */
export function Tasks({ id, busy }: { id: string; busy: boolean }) {
  const { data, error } = usePolling(() => api.tasks(id), () => busy, id);
  return (
    <section aria-labelledby="tasks-title">
      <h2 id="tasks-title">Proxmox tasks</h2>
      <ErrorAlert error={error} />
      {!data && !error && <Loading />}
      {data?.items.length === 0 && <p>Nothing here yet.</p>}
      {data && data.items.length > 0 && (
        <div className="scroll">
          <table>
            <thead><tr><th>Started</th><th>Task</th><th>Result</th><th>Details</th></tr></thead>
            <tbody>
              {data.items.map((t, i) => (
                <tr key={`${t.startedAt}-${t.type}-${i}`}>
                  <td className="nowrap">{when(t.startedAt)}</td>
                  <td>{TASK_LABEL[t.type] ?? plain(t.type)}</td>
                  <td className={t.result === 'failed' ? 'text-bad' : ''}>{RESULT[t.result]}</td>
                  <td className="wrap">{t.detail ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
