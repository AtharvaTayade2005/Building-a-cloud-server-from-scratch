import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { Vm } from '../../../server/src/api-types.ts';
import { api, ApiError } from '../api.ts';
import { useMe } from '../auth.tsx';
import { ErrorAlert } from '../components/Alert.tsx';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { isActive, JobProgress } from '../components/JobProgress.tsx';
import { Loading } from '../components/Loading.tsx';
import { StateBadge } from '../components/StateBadge.tsx';
import { Tabs } from '../components/Tabs.tsx';
import { TypedName } from '../components/TypedName.tsx';
import { usePolling } from '../usePolling.ts';
import { Backups } from './vm/Backups.tsx';
import { ChangeSizeDialog, StartAtBootDialog } from './vm/Dialogs.tsx';
import { History } from './vm/History.tsx';
import { Monitoring } from './vm/Monitoring.tsx';
import { Tasks } from './vm/Tasks.tsx';
import { Overview } from './vm/Overview.tsx';
import { Security } from './vm/Security.tsx';
import { Snapshots } from './vm/Snapshots.tsx';
import { Storage } from './vm/Storage.tsx';
import { NotFound } from './NotFound.tsx';

type Dialog = 'shutdown' | 'force' | 'delete' | 'reboot' | 'reset' | 'pause' | 'size' | 'boot' | null;

const TABS = ['monitoring', 'storage', 'security', 'snapshots', 'activity'];

/** For an administrator, when the backups cannot be removed any more (the right or the storage is gone). */
function LeaveBackups({ id, checked, onChange }: { id: string; checked: boolean; onChange(v: boolean): void }) {
  const { data } = usePolling(() => api.backups(id), () => false, id);
  if (!data?.items.length) return null;
  return (
    <label className="check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>Leave its backups in storage (only if they cannot be removed)</span>
    </label>
  );
}

export function VmDetails() {
  const { id = '', tab } = useParams();
  const me = useMe();
  const navigate = useNavigate();
  const { data: vm, error, reload } = usePolling(() => api.vm(id), (v) => isActive(v.job), id);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [typed, setTyped] = useState('');
  const [leaveBackups, setLeaveBackups] = useState(false);
  const [actionError, setActionError] = useState<ApiError | null>(null);

  if (error?.status === 404) {
    return (
      <>
        <h1>VM not found</h1>
        <p>It has been deleted, or the link is wrong.</p>
        <Link className="button" to="/vms">Go to your VMs</Link>
      </>
    );
  }
  if (!vm) return error ? <ErrorAlert error={error} /> : <Loading />;
  if (tab !== undefined && !TABS.includes(tab)) return <NotFound />;

  const busy = isActive(vm.job);
  const stuck = vm.state === 'cleanup_failed' || vm.state === 'delete_failed';
  const canDelete = me.role === 'admin' || !stuck;
  const waiting = vm.state === 'queued';

  async function act(action: () => Promise<Vm>) {
    setActionError(null);
    await action();
    await reload();
  }
  // For the two actions that need no question first.
  async function now(action: () => Promise<Vm>) {
    try {
      await act(action);
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      setActionError(e);
    }
  }
  const failure = vm.error ?? (vm.job?.status === 'failed' ? vm.job.error : null);
  const paused = vm.paused;
  const awake = vm.state === 'running' && !paused;
  const off = vm.state === 'stopped';
  // Proxmox can only be asked about a VM that has finished being made.
  const exists = awake || paused || off;
  const close = () => setDialog(null);

  return (
    <>
      <p className="back"><Link to="/vms">Back to VMs</Link></p>
      <div className="title-row">
        <div className="title-state"><h1>{vm.name}</h1><StateBadge state={vm.state} paused={paused} /></div>
        <div className="actions">
          {awake && !busy && vm.isMine && <Link className="button primary" to={`/vms/${vm.id}/screen`}>Open screen</Link>}
          {off && !busy && <button className="primary" onClick={() => void now(() => api.start(vm.id))}>Start</button>}
          {paused && !busy && <button className="primary" onClick={() => void now(() => api.power(vm.id, 'resume'))}>Resume</button>}
          {awake && !busy && <button onClick={() => setDialog('shutdown')}>Shut down</button>}
          {awake && !busy && <button onClick={() => setDialog('reboot')}>Reboot</button>}
          {vm.state === 'running' && !busy && <button className="danger" onClick={() => setDialog('force')}>Force stop</button>}
          {(!busy || waiting) && canDelete && <button className="danger" onClick={() => { setTyped(''); setLeaveBackups(false); setDialog('delete'); }}>{waiting ? 'Cancel launch' : 'Delete'}</button>}
          {(awake || off) && !busy && (
            <details className="menu" key={vm.state}>
              <summary className="button">More</summary>
              {/* Choosing something closes the menu again. */}
              <div onClick={(e) => e.currentTarget.parentElement!.removeAttribute('open')}>
                {awake && <button onClick={() => setDialog('reset')}>Reset</button>}
                {awake && <button onClick={() => setDialog('pause')}>Pause</button>}
                <button disabled={!off} onClick={() => setDialog('size')}>Change size</button>
                {!off && <span className="hint">Shut the VM down to change its size.</span>}
                <button onClick={() => setDialog('boot')}>{vm.startAtBoot ? 'Turn start at boot off' : 'Turn start at boot on'}</button>
              </div>
            </details>
          )}
        </div>
      </div>

      <ErrorAlert error={error} />
      <ErrorAlert error={actionError} />
      {busy && <JobProgress job={vm.job!} />}
      {!busy && failure && <ErrorAlert error={failure} />}
      {vm.state === 'create_failed' && <p>Nothing was left behind in Proxmox, and this VM doesn't count towards your limits. <Link to="/launch">Launch another</Link>, then delete this entry.</p>}

      <Tabs label="About this VM" tabs={[
        { to: `/vms/${vm.id}`, label: 'Details' },
        { to: `/vms/${vm.id}/monitoring`, label: 'Monitoring' },
        { to: `/vms/${vm.id}/storage`, label: 'Storage' },
        { to: `/vms/${vm.id}/security`, label: 'Security' },
        { to: `/vms/${vm.id}/snapshots`, label: 'Snapshots and backups' },
        { to: `/vms/${vm.id}/activity`, label: 'Activity' },
      ]} />
      {tab === undefined && <Overview key={vm.id} vm={vm} onChange={reload} />}
      {tab === 'monitoring' && (exists ? <Monitoring vm={vm} /> : <p>There is nothing to show until the VM exists.</p>)}
      {tab === 'storage' && (exists ? <Storage key={vm.id} vm={vm} busy={busy} act={act} /> : <p>There is nothing to show until the VM exists.</p>)}
      {tab === 'security' && (exists ? <Security key={vm.id} vm={vm} busy={busy} act={act} /> : <p>There is nothing to show until the VM exists.</p>)}
      {tab === 'snapshots' && (exists ? (
        <>
          <Snapshots key={`s-${vm.id}`} vm={vm} busy={busy} act={act} />
          <Backups key={`b-${vm.id}`} vm={vm} busy={busy} act={act} />
        </>
      ) : <p>There is nothing to show until the VM exists.</p>)}
      {tab === 'activity' && <History id={vm.id} busy={busy} />}
      {tab === 'activity' && exists && <Tasks id={vm.id} busy={busy} />}

      {dialog === 'reboot' && (
        <ConfirmDialog title={`Reboot ${vm.name}?`} confirmLabel="Reboot" onClose={close} onConfirm={() => act(() => api.power(vm.id, 'reboot'))}>
          <p>The VM is asked to shut itself down and start again. It can take a minute.</p>
        </ConfirmDialog>
      )}
      {dialog === 'reset' && (
        <ConfirmDialog danger title={`Reset ${vm.name}?`} confirmLabel="Reset" onClose={close} onConfirm={() => act(() => api.power(vm.id, 'reset'))}>
          <p>This is like pressing the reset button. Unsaved work in the VM is lost. Use it only if Reboot doesn't work.</p>
        </ConfirmDialog>
      )}
      {dialog === 'pause' && (
        <ConfirmDialog title={`Pause ${vm.name}?`} confirmLabel="Pause" onClose={close} onConfirm={() => act(() => api.power(vm.id, 'pause'))}>
          <p>The VM freezes where it is and keeps its memory until you resume it. It still counts towards your limits.</p>
        </ConfirmDialog>
      )}
      {dialog === 'size' && <ChangeSizeDialog vm={vm} onClose={close} act={act} />}
      {dialog === 'boot' && <StartAtBootDialog vm={vm} onClose={close} act={act} />}
      {dialog === 'shutdown' && (
        <ConfirmDialog title={`Shut down ${vm.name}?`} confirmLabel="Shut down" onClose={() => setDialog(null)} onConfirm={() => act(() => api.stop(vm.id, 'shutdown'))}>
          <p>The VM is asked to switch itself off, like choosing "Shut down" on a laptop. It can take up to a minute.</p>
        </ConfirmDialog>
      )}
      {dialog === 'force' && (
        <ConfirmDialog danger title={`Force stop ${vm.name}?`} confirmLabel="Force stop" onClose={() => setDialog(null)} onConfirm={() => act(() => api.stop(vm.id, 'force'))}>
          <p>This is like pulling the power cable. Unsaved work in the VM is lost. Use it only if Shut down doesn't work.</p>
        </ConfirmDialog>
      )}
      {dialog === 'delete' && (
        <ConfirmDialog danger title={waiting ? `Cancel launching ${vm.name}?` : `Delete ${vm.name}?`} confirmLabel={waiting ? 'Cancel launch' : 'Delete VM'} disabled={typed !== vm.name} onClose={() => setDialog(null)}
          onConfirm={async () => {
            const result = await api.remove(vm.id, typed, leaveBackups || undefined);
            if (result.state === 'deleted') navigate('/vms');
            else await reload();
          }}>
          <p>{waiting ? 'It leaves the line and nothing is created.' : 'The VM, everything on its disks and its backups are removed. This can\'t be undone.'}</p>
          {me.role === 'admin' && !waiting && <LeaveBackups id={vm.id} checked={leaveBackups} onChange={setLeaveBackups} />}
          <TypedName name={vm.name} value={typed} onChange={setTyped} />
        </ConfirmDialog>
      )}
    </>
  );
}
