import { useId, useState, type FormEvent } from 'react';
import type { SshKey } from '../../../server/src/api-types.ts';
import { api, ApiError } from '../api.ts';
import { ErrorAlert } from '../components/Alert.tsx';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { Field } from '../components/Field.tsx';
import { Loading } from '../components/Loading.tsx';
import { when } from '../format.ts';
import { usePolling } from '../usePolling.ts';

export function SshKeys() {
  const { data, error, reload } = usePolling(api.keys);
  const [removing, setRemoving] = useState<SshKey | null>(null);
  return (
    <>
      <h1>SSH keys</h1>
      <p>A key lets you log in to a new VM without typing a password. Save the public half here once, and tick it when you launch.</p>
      <ErrorAlert error={error} />
      {!data && !error && <Loading />}
      {data?.items.length === 0 && <p>You haven't saved any keys yet.</p>}
      {data && data.items.length > 0 && (
        <div className="scroll">
          <table>
            <thead><tr><th>Name</th><th>Fingerprint</th><th>Added</th><th>Actions</th></tr></thead>
            <tbody>
              {data.items.map((k) => (
                <tr key={k.id}>
                  <td><strong>{k.name}</strong></td>
                  <td className="wrap"><code>{k.fingerprint}</code></td>
                  <td className="nowrap">{when(k.createdAt)}</td>
                  <td>
                    <div className="actions row-actions">
                      <button className="danger" aria-label={`Remove ${k.name}`} onClick={() => setRemoving(k)}>Remove</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <AddKey onAdded={reload} />
      {removing && (
        <ConfirmDialog danger title={`Remove ${removing.name}?`} confirmLabel="Remove key" onClose={() => setRemoving(null)}
          onConfirm={async () => { await api.removeKey(removing.id); await reload(); }}>
          <p>You can't choose it for new VMs any more. VMs that already have it keep it.</p>
        </ConfirmDialog>
      )}
    </>
  );
}

function AddKey({ onAdded }: { onAdded(): Promise<void> }) {
  const keyId = useId();
  const [name, setName] = useState('');
  const [publicKey, setPublicKey] = useState('');
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.addKey(name, publicKey.trim());
      setName('');
      setPublicKey('');
      await onAdded();
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      setError(e);
    }
    setBusy(false);
  }

  return (
    <section aria-labelledby="add-title">
      <h2 id="add-title">Add a key</h2>
      <p>No key yet? Make one on your own computer with <code>ssh-keygen -t ed25519</code>. It writes two files. The private one stays on your computer.</p>
      <p>Show the public one with <code>cat ~/.ssh/id_ed25519.pub</code>, or in Windows PowerShell with <code>type $env:USERPROFILE\.ssh\id_ed25519.pub</code>.</p>
      <form className="form" onSubmit={submit}>
        <Field label="Name" required maxLength={60} autoComplete="off" hint="For your own use, for example laptop." value={name} onChange={(e) => setName(e.target.value)} />
        <div className="field">
          <label htmlFor={keyId}>Public key</label>
          <textarea id={keyId} rows={3} required spellCheck={false} aria-describedby={`${keyId}-hint`} placeholder="ssh-ed25519 AAAA… you@laptop" value={publicKey} onChange={(e) => setPublicKey(e.target.value)} />
          <p id={`${keyId}-hint`} className="hint">One line, from the file that ends in .pub. Never paste the private key.</p>
        </div>
        <ErrorAlert error={error} />
        <button className="primary" disabled={busy}>Save key</button>
      </form>
    </section>
  );
}
