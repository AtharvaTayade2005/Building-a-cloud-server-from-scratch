import { useState } from 'react';
import type { AdminTemplate } from '../../../server/src/api-types.ts';
import { api } from '../api.ts';
import { ErrorAlert } from '../components/Alert.tsx';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { Field } from '../components/Field.tsx';
import { Loading } from '../components/Loading.tsx';
import { StatusLight } from '../components/StateBadge.tsx';
import { usePolling } from '../usePolling.ts';

export function Templates() {
  const { data, error, reload } = usePolling(api.templates);
  const [dialog, setDialog] = useState<{ kind: 'approve' | 'withdraw'; template: AdminTemplate } | null>(null);
  const [name, setName] = useState('');
  const close = () => setDialog(null);
  return (
    <>
      <h1>Templates</h1>
      <p>Users can only launch VMs from templates you approve here. The console checks each one first: it must be on the lab network only, and set up for cloud-init, which creates the VM's login.</p>
      <ErrorAlert error={error} />
      {!data && !error && <Loading />}
      {data?.items.length === 0 && <p>No templates found. Create one in Proxmox and put it in the console's template pool; it then appears here.</p>}
      {data && data.items.length > 0 && (
        <div className="scroll">
          <table>
            <thead><tr><th>Name</th><th>Proxmox ID</th><th>Smallest disk</th><th>State</th><th>Actions</th></tr></thead>
            <tbody>
              {data.items.map((t) => (
                <tr key={t.vmid}>
                  <td><strong>{t.name}</strong></td>
                  <td>{t.vmid}</td>
                  <td>{t.minDiskGb === null ? 'Unknown' : `${t.minDiskGb} GB`}</td>
                  <td>
                    {!t.seenInProxmox ? <StatusLight tone="bad" label="Missing in Proxmox" />
                      : t.approved ? <StatusLight tone="on" label="Approved" />
                      : <StatusLight tone="off" label="Not approved" />}
                    {t.problems.length > 0 && <ul className="problems">{t.problems.map((p) => <li key={p}>{p}</li>)}</ul>}
                  </td>
                  <td>
                    <div className="actions row-actions">
                      {t.approved
                        ? <button className="danger" onClick={() => setDialog({ kind: 'withdraw', template: t })} aria-label={`Withdraw ${t.name}`}>Withdraw</button>
                        : <button disabled={t.problems.length > 0 || !t.seenInProxmox} onClick={() => { setName(t.name); setDialog({ kind: 'approve', template: t }); }} aria-label={`Approve ${t.name}`}>Approve</button>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {dialog?.kind === 'approve' && (
        <ConfirmDialog title="Approve this template?" confirmLabel="Approve" onClose={close} onConfirm={async () => { await api.approveTemplate(dialog.template.vmid, name); await reload(); }}>
          <Field label="Name users will see" required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
          <p className="hint">Everyone can copy it, so make sure it holds no passwords, keys or private files.</p>
        </ConfirmDialog>
      )}
      {dialog?.kind === 'withdraw' && (
        <ConfirmDialog danger title={`Withdraw ${dialog.template.name}?`} confirmLabel="Withdraw" onClose={close} onConfirm={async () => { await api.withdrawTemplate(dialog.template.vmid); await reload(); }}>
          <p>Nobody can launch new VMs from it, and launches still waiting in line will fail. Existing VMs aren't affected.</p>
        </ConfirmDialog>
      )}
    </>
  );
}
