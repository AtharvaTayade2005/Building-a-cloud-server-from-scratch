import { useState } from 'react';
import type { AdminUser, Limits, Role } from '../../../server/src/api-types.ts';
import { api } from '../api.ts';
import { useMe } from '../auth.tsx';
import { Alert, ErrorAlert } from '../components/Alert.tsx';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { Field } from '../components/Field.tsx';
import { Loading } from '../components/Loading.tsx';
import { StatusLight } from '../components/StateBadge.tsx';
import { gb } from '../format.ts';
import { usePolling } from '../usePolling.ts';

type Dialog = { kind: 'create' } | { kind: 'limits' | 'role' | 'disable' | 'enable' | 'reset'; user: AdminUser } | null;
const START: Limits = { vms: 2, cores: 4, memoryMb: 8192, diskGb: 100, snapshots: 4, backups: 2 };

function LimitFields({ value, onChange }: { value: Limits; onChange(v: Limits): void }) {
  const field = (key: keyof Limits, label: string, factor = 1) => (
    <Field label={label} type="number" min={0} step={1} required value={value[key] / factor} onChange={(e) => onChange({ ...value, [key]: Math.round(Number(e.target.value) * factor) })} />
  );
  return <div className="limit-fields">{field('vms', 'VMs')}{field('cores', 'vCPU')}{field('memoryMb', 'Memory (GB)', 1024)}{field('diskGb', 'Disk (GB)')}{field('snapshots', 'Snapshots')}{field('backups', 'Backups')}</div>;
}

export function Users() {
  const me = useMe();
  const { data, error, reload } = usePolling(api.users);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [secret, setSecret] = useState<{ username: string; password: string } | null>(null);
  const [username, setUsername] = useState('');
  const [role, setRole] = useState<Role>('user');
  const [limits, setLimits] = useState(START);
  const close = () => setDialog(null);

  function open(next: Exclude<Dialog, null>) {
    setUsername('');
    setRole('user');
    setLimits(next.kind === 'create' ? START : next.user.limits);
    setDialog(next);
  }
  const then = (action: () => Promise<unknown>) => async () => { await action(); await reload(); };

  return (
    <>
      <div className="title-row">
        <h1>Users</h1>
        <button className="primary" onClick={() => open({ kind: 'create' })}>Add user</button>
      </div>
      {secret && (
        <Alert kind="good" title={`Temporary password for ${secret.username}`}>
          <p><code className="secret">{secret.password}</code></p>
          <p>Give it to them in person. It's shown only once, and they must replace it when they log in.</p>
          <button onClick={() => setSecret(null)}>I've noted it</button>
        </Alert>
      )}
      <ErrorAlert error={error} />
      {!data && !error && <Loading />}
      {data && (
        <div className="scroll">
          <table>
            <thead><tr><th>User</th><th>Role</th><th>State</th><th>VMs</th><th>vCPU</th><th>Memory</th><th>Disk</th><th>Snapshots</th><th>Backups</th><th>Actions</th></tr></thead>
            <tbody>
              {data.items.map((u) => (
                <tr key={u.id}>
                  <td><strong>{u.username}</strong></td>
                  <td>{u.role === 'admin' ? 'Admin' : 'User'}</td>
                  <td>
                    {u.disabled ? <StatusLight tone="bad" label="Disabled" />
                      : u.mustChangePassword ? <StatusLight tone="wait" label="New password due" />
                      : <StatusLight tone="on" label="Active" />}
                  </td>
                  <td className="nowrap">{u.usage.vms} of {u.limits.vms}</td>
                  <td className="nowrap">{u.usage.cores} of {u.limits.cores}</td>
                  <td className="nowrap">{u.usage.memoryMb / 1024} of {gb(u.limits.memoryMb)}</td>
                  <td className="nowrap">{u.usage.diskGb} of {u.limits.diskGb} GB</td>
                  <td className="nowrap">{u.usage.snapshots} of {u.limits.snapshots}</td>
                  <td className="nowrap">{u.usage.backups} of {u.limits.backups}</td>
                  <td>
                    <div className="actions row-actions can-wrap">
                      <button onClick={() => open({ kind: 'limits', user: u })} aria-label={`Limits of ${u.username}`}>Limits</button>
                      <button onClick={() => open({ kind: 'role', user: u })} aria-label={`${u.role === 'admin' ? 'Make user' : 'Make admin'}: ${u.username}`}>{u.role === 'admin' ? 'Make user' : 'Make admin'}</button>
                      {u.username !== me.username && <button onClick={() => open({ kind: 'reset', user: u })} aria-label={`Reset password of ${u.username}`}>Reset password</button>}
                      <button className={u.disabled ? '' : 'danger'} onClick={() => open({ kind: u.disabled ? 'enable' : 'disable', user: u })} aria-label={`${u.disabled ? 'Enable' : 'Disable'} ${u.username}`}>{u.disabled ? 'Enable' : 'Disable'}</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {dialog?.kind === 'create' && (
        <ConfirmDialog title="Add a user" confirmLabel="Add user" onClose={close}
          onConfirm={async () => {
            const made = await api.createUser({ username, role, limits });
            setSecret({ username: made.user.username, password: made.temporaryPassword });
            await reload();
          }}>
          <Field label="User name" required autoComplete="off" autoCapitalize="none" spellCheck={false} value={username} onChange={(e) => setUsername(e.target.value)} />
          <div className="field">
            <label htmlFor="new-role">Role</label>
            <select id="new-role" value={role} onChange={(e) => setRole(e.target.value as Role)}>
              <option value="user">User: manages their own VMs</option>
              <option value="admin">Admin: also manages users, templates and everyone's VMs</option>
            </select>
          </div>
          <LimitFields value={limits} onChange={setLimits} />
        </ConfirmDialog>
      )}
      {dialog?.kind === 'limits' && (
        <ConfirmDialog title={`Limits for ${dialog.user.username}`} confirmLabel="Save limits" onClose={close} onConfirm={then(() => api.updateUser(dialog.user.id, { limits }))}>
          <LimitFields value={limits} onChange={setLimits} />
          <p className="hint">Lowering a limit doesn't remove existing VMs. It only blocks new ones.</p>
        </ConfirmDialog>
      )}
      {dialog?.kind === 'role' && (
        <ConfirmDialog title={dialog.user.role === 'admin' ? `Make ${dialog.user.username} a normal user?` : `Make ${dialog.user.username} an admin?`} confirmLabel={dialog.user.role === 'admin' ? 'Make user' : 'Make admin'} onClose={close}
          onConfirm={then(() => api.updateUser(dialog.user.id, { role: dialog.user.role === 'admin' ? 'user' : 'admin' }))}>
          <p>{dialog.user.role === 'admin' ? 'They keep their own VMs but lose the admin pages.' : "They can manage users, templates and limits, and stop or delete anyone's VM."}</p>
        </ConfirmDialog>
      )}
      {dialog?.kind === 'disable' && (
        <ConfirmDialog danger title={`Disable ${dialog.user.username}?`} confirmLabel="Disable account" onClose={close} onConfirm={then(() => api.updateUser(dialog.user.id, { disabled: true }))}>
          <p>They are logged out at once, their open VM screens close, and VMs waiting to be created are cancelled. Existing VMs are kept and keep running.</p>
        </ConfirmDialog>
      )}
      {dialog?.kind === 'enable' && (
        <ConfirmDialog title={`Enable ${dialog.user.username}?`} confirmLabel="Enable account" onClose={close} onConfirm={then(() => api.updateUser(dialog.user.id, { disabled: false }))}>
          <p>They can log in again with their old password.</p>
        </ConfirmDialog>
      )}
      {dialog?.kind === 'reset' && (
        <ConfirmDialog title={`Reset the password of ${dialog.user.username}?`} confirmLabel="Reset password" onClose={close}
          onConfirm={async () => {
            const { temporaryPassword } = await api.resetPassword(dialog.user.id);
            setSecret({ username: dialog.user.username, password: temporaryPassword });
            await reload();
          }}>
          <p>They are logged out everywhere and get a temporary password. Passwords inside their VMs don't change.</p>
        </ConfirmDialog>
      )}
    </>
  );
}
