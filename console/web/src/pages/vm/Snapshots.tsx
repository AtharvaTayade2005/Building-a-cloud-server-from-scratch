import { useState } from 'react';
import type { Snapshot, Vm } from '../../../../server/src/api-types.ts';
import { api } from '../../api.ts';
import { ErrorAlert } from '../../components/Alert.tsx';
import { ConfirmDialog } from '../../components/ConfirmDialog.tsx';
import { Field } from '../../components/Field.tsx';
import { Loading } from '../../components/Loading.tsx';
import { StatusLight } from '../../components/StateBadge.tsx';
import { TypedName } from '../../components/TypedName.tsx';
import { when } from '../../format.ts';
import { useVmData } from './useVmData.ts';

interface Props { vm: Vm; busy: boolean; act(action: () => Promise<Vm>): Promise<void> }
type Dialog = { kind: 'take' } | { kind: 'rollback' | 'delete'; item: Snapshot } | null;

export function ItemState({ state }: { state: Snapshot['state'] }) {
  if (state === 'ready') return <StatusLight tone="on" label="Ready" />;
  if (state === 'working') return <StatusLight tone="work" label="Working" />;
  return <StatusLight tone="wait" label="Not certain" />;
}

export function Snapshots({ vm, busy, act }: Props) {
  const { data, error, reload } = useVmData(() => api.snapshots(vm.id), vm.id, busy);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [text, setText] = useState('');
  const close = () => setDialog(null);
  const off = vm.state === 'stopped';
  const ready = !busy && !vm.paused;
  const then = (action: () => Promise<Vm>) => async () => {
    await act(action);
    await reload();
  };
  const open = (next: Exclude<Dialog, null>) => {
    setText('');
    setDialog(next);
  };

  return (
    <section aria-labelledby="snapshots-title">
      <div className="title-row">
        <h2 id="snapshots-title">Snapshots</h2>
        <button disabled={!ready} onClick={() => open({ kind: 'take' })}>Take snapshot</button>
      </div>
      <p className="hint">A snapshot remembers what the disks hold now, so you can go back to it. It isn't a backup: it sits on the same disks.</p>
      <ErrorAlert error={error} />
      {!data && !error && <Loading />}
      {data?.items.length === 0 && <p>No snapshots yet.</p>}
      {data && data.items.length > 0 && (
        <div className="scroll">
          <table>
            <thead><tr><th>Name</th><th>Taken</th><th>Disks</th><th>State</th><th>Actions</th></tr></thead>
            <tbody>
              {data.items.map((s) => (
                <tr key={s.id}>
                  <td className="wrap">{s.label}</td>
                  <td className="nowrap">{when(s.createdAt)}</td>
                  <td className="nowrap">{s.diskGb} GB</td>
                  <td><ItemState state={s.state} /></td>
                  <td>
                    <div className="actions row-actions">
                      <button className="danger" disabled={!ready || !off || s.state !== 'ready'} onClick={() => open({ kind: 'rollback', item: s })} aria-label={`Roll back to ${s.label}`}>Roll back</button>
                      <button disabled={!ready} onClick={() => open({ kind: 'delete', item: s })} aria-label={`Delete snapshot ${s.label}`}>Delete</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!off && data && data.items.length > 0 && <p className="hint">Shut the VM down to roll back.</p>}

      {dialog?.kind === 'take' && (
        <ConfirmDialog title={`Take a snapshot of ${vm.name}`} confirmLabel="Take snapshot" disabled={!text.trim()} onClose={close} onConfirm={then(() => api.takeSnapshot(vm.id, text))}>
          <Field label="Name" maxLength={60} autoComplete="off" required value={text} onChange={(e) => setText(e.target.value)}
            hint="For example, before the upgrade. Only the disks are saved, not what is in memory." />
        </ConfirmDialog>
      )}
      {dialog?.kind === 'rollback' && (
        <ConfirmDialog danger title={`Roll ${vm.name} back to "${dialog.item.label}"?`} confirmLabel="Roll back" disabled={text !== vm.name} onClose={close} onConfirm={then(() => api.rollback(vm.id, dialog.item.id, text))}>
          <p>Everything written to the disks since {when(dialog.item.createdAt)} is lost. The VM keeps its current size and settings.</p>
          <TypedName name={vm.name} value={text} onChange={setText} />
        </ConfirmDialog>
      )}
      {dialog?.kind === 'delete' && (
        <ConfirmDialog danger title={`Delete the snapshot "${dialog.item.label}"?`} confirmLabel="Delete snapshot" onClose={close} onConfirm={then(() => api.deleteSnapshot(vm.id, dialog.item.id))}>
          <p>The VM and its disks stay as they are. You can no longer roll back to this point.</p>
        </ConfirmDialog>
      )}
    </section>
  );
}
