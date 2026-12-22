import { useState } from 'react';
import type { Vm, VmDisk } from '../../../../server/src/api-types.ts';
import { api } from '../../api.ts';
import { ErrorAlert } from '../../components/Alert.tsx';
import { ConfirmDialog } from '../../components/ConfirmDialog.tsx';
import { Field } from '../../components/Field.tsx';
import { Loading } from '../../components/Loading.tsx';
import { useVmData } from './useVmData.ts';

interface Props { vm: Vm; busy: boolean; act(action: () => Promise<Vm>): Promise<void> }
type Dialog = { kind: 'add' } | { kind: 'grow' | 'remove'; disk: VmDisk } | null;

export function Storage({ vm, busy, act }: Props) {
  const disks = useVmData(async () => (await api.live(vm.id)).disks, vm.id, busy);
  const snapshots = useVmData(() => api.snapshots(vm.id), vm.id, busy);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [size, setSize] = useState('10');
  const close = () => setDialog(null);
  const hasSnapshots = (snapshots.data?.items.length ?? 0) > 0;
  const off = vm.state === 'stopped';
  const ready = !busy && !vm.paused && disks.data !== undefined && snapshots.data !== undefined;
  const then = (action: () => Promise<Vm>) => async () => {
    await act(action);
    await disks.reload();
  };
  const open = (next: Exclude<Dialog, null>) => {
    setSize(next.kind === 'grow' ? String(Math.ceil(next.disk.sizeGb) + 10) : '10');
    setDialog(next);
  };

  return (
    <section aria-labelledby="storage-title">
      <div className="title-row">
        <h2 id="storage-title">Disks</h2>
        <button disabled={!ready || hasSnapshots} onClick={() => open({ kind: 'add' })}>Add disk</button>
      </div>
      <ErrorAlert error={disks.error ?? snapshots.error} />
      {!disks.data && !disks.error && <Loading />}
      {disks.data && (
        <div className="scroll">
          <table>
            <thead><tr><th>Disk</th><th>Size</th><th>Use</th><th>Actions</th></tr></thead>
            <tbody>
              {disks.data.map((d) => (
                <tr key={d.id}>
                  <td className="nowrap"><code>{d.id}</code></td>
                  <td className="nowrap">{d.sizeGb} GB</td>
                  <td>{d.boot ? 'System disk' : 'Extra disk'}</td>
                  <td>
                    <div className="actions row-actions narrow-wrap">
                      <button disabled={!ready} onClick={() => open({ kind: 'grow', disk: d })} aria-label={`Grow ${d.id}`}>Grow</button>
                      {!d.boot && <button className="danger" disabled={!ready || !off || hasSnapshots} onClick={() => open({ kind: 'remove', disk: d })} aria-label={`Remove ${d.id}`}>Remove</button>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="hint">A new disk, or new space on a disk, must still be formatted or extended inside the VM. Disks can't be made smaller.</p>
      {hasSnapshots && <p className="hint">This VM has snapshots, so disks can't be added or removed. Delete the snapshots first.</p>}
      {!off && <p className="hint">Shut the VM down to remove a disk.</p>}

      {dialog?.kind === 'add' && (
        <ConfirmDialog title={`Add a disk to ${vm.name}`} confirmLabel="Add disk" onClose={close} onConfirm={then(() => api.addDisk(vm.id, Number(size)))}>
          <Field label="Size (GB)" type="number" min={1} max={1000} step={1} required value={size} onChange={(e) => setSize(e.target.value)}
            hint="It counts towards your disk limit." />
        </ConfirmDialog>
      )}
      {dialog?.kind === 'grow' && (
        <ConfirmDialog title={`Grow ${dialog.disk.id} of ${vm.name}`} confirmLabel="Grow disk" onClose={close} onConfirm={then(() => api.growDisk(vm.id, dialog.disk.id, Number(size)))}>
          <Field label="New size (GB)" type="number" min={Math.floor(dialog.disk.sizeGb) + 1} step={1} required value={size} onChange={(e) => setSize(e.target.value)}
            hint={`It has ${dialog.disk.sizeGb} GB now. A disk can't be made smaller again.`} />
        </ConfirmDialog>
      )}
      {dialog?.kind === 'remove' && (
        <ConfirmDialog danger title={`Remove ${dialog.disk.id} from ${vm.name}?`} confirmLabel="Remove disk" onClose={close} onConfirm={then(() => api.removeDisk(vm.id, dialog.disk.id))}>
          <p>The disk and everything on it ({dialog.disk.sizeGb} GB) are deleted. This can't be undone.</p>
        </ConfirmDialog>
      )}
    </section>
  );
}
