import { useState } from 'react';
import type { Backup, Vm } from '../../../../server/src/api-types.ts';
import { api } from '../../api.ts';
import { ErrorAlert } from '../../components/Alert.tsx';
import { ConfirmDialog } from '../../components/ConfirmDialog.tsx';
import { Field } from '../../components/Field.tsx';
import { Loading } from '../../components/Loading.tsx';
import { StatusLight } from '../../components/StateBadge.tsx';
import { TypedName } from '../../components/TypedName.tsx';
import { when } from '../../format.ts';
import { usePolling } from '../../usePolling.ts';
import { ItemState } from './Snapshots.tsx';
import { useVmData } from './useVmData.ts';

interface Props { vm: Vm; busy: boolean; act(action: () => Promise<Vm>): Promise<void> }
type Dialog = { kind: 'make' } | { kind: 'restore' | 'delete'; item: Backup } | null;

const size = (bytes: number | null) => (bytes === null ? '' : `${(bytes / 1024 ** 3).toFixed(1)} GB`);

export function Backups({ vm, busy, act }: Props) {
  const { data, error, reload } = useVmData(() => api.backups(vm.id), vm.id, busy);
  const { data: options } = usePolling(() => api.options(), () => false, 'options');
  const [dialog, setDialog] = useState<Dialog>(null);
  const [text, setText] = useState('');
  const close = () => setDialog(null);
  const off = vm.state === 'stopped';
  const ready = !busy && !vm.paused;
  const enabled = options?.backupsEnabled === true;
  const then = (action: () => Promise<Vm>) => async () => {
    await act(action);
    await reload();
  };
  const open = (next: Exclude<Dialog, null>) => {
    setText('');
    setDialog(next);
  };

  return (
    <section aria-labelledby="backups-title">
      <div className="title-row">
        <h2 id="backups-title">Backups</h2>
        {enabled && <button disabled={!ready} onClick={() => open({ kind: 'make' })}>Make backup</button>}
      </div>
      <p className="hint">A backup is a full copy of the disks, for going back after something broke the VM. It takes longer than a snapshot. It may sit on the same physical disks as the VM, so don't count on it if those fail. Deleting the VM deletes its backups.</p>
      {options && !enabled && <p>Backups aren't switched on in this console.</p>}
      <ErrorAlert error={error} />
      {!data && !error && <Loading />}
      {enabled && data?.items.length === 0 && <p>No backups yet.</p>}
      {data && data.items.length > 0 && (
        <div className="scroll">
          <table>
            <thead><tr><th>Name</th><th>Made</th><th>Size</th><th>State</th><th>Actions</th></tr></thead>
            <tbody>
              {data.items.map((b) => (
                <tr key={b.id}>
                  <td className="wrap">{b.label}</td>
                  <td className="nowrap">{when(b.createdAt)}</td>
                  <td className="nowrap">{size(b.sizeBytes)}</td>
                  <td>{b.missing ? <StatusLight tone="wait" label="Missing from storage" /> : <ItemState state={b.state} />}</td>
                  <td>
                    <div className="actions row-actions">
                      <button className="danger" disabled={!ready || !off || b.state !== 'ready' || b.missing} onClick={() => open({ kind: 'restore', item: b })} aria-label={`Restore ${b.label}`}>Restore</button>
                      <button disabled={!ready} onClick={() => open({ kind: 'delete', item: b })} aria-label={`Delete backup ${b.label}`}>Delete</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!off && data && data.items.length > 0 && <p className="hint">Shut the VM down to restore a backup.</p>}

      {dialog?.kind === 'make' && (
        <ConfirmDialog title={`Back up ${vm.name}`} confirmLabel="Make backup" disabled={!text.trim()} onClose={close} onConfirm={then(() => api.makeBackup(vm.id, text))}>
          <Field label="Name" maxLength={60} autoComplete="off" required value={text} onChange={(e) => setText(e.target.value)}
            hint="For example, end of term. The VM can stay on while the copy is made." />
        </ConfirmDialog>
      )}
      {dialog?.kind === 'restore' && (
        <ConfirmDialog danger title={`Restore ${vm.name} from "${dialog.item.label}"?`} confirmLabel="Restore" disabled={text !== vm.name} onClose={close} onConfirm={then(() => api.restore(vm.id, dialog.item.id, text))}>
          <p>The disks are replaced by the copy from {when(dialog.item.createdAt)}. Everything written since then is lost. The VM keeps its current size and settings.</p>
          <TypedName name={vm.name} value={text} onChange={setText} />
        </ConfirmDialog>
      )}
      {dialog?.kind === 'delete' && (
        <ConfirmDialog danger title={`Delete the backup "${dialog.item.label}"?`} confirmLabel="Delete backup" onClose={close} onConfirm={then(() => api.deleteBackup(vm.id, dialog.item.id))}>
          <p>The VM stays as it is. This copy can't be brought back.</p>
        </ConfirmDialog>
      )}
    </section>
  );
}
