import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { Vm } from '../../../server/src/api-types.ts';
import { api, ApiError } from '../api.ts';
import { useMe } from '../auth.tsx';
import { ActivityList } from '../components/ActivityList.tsx';
import { ErrorAlert } from '../components/Alert.tsx';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { Field } from '../components/Field.tsx';
import { isActive, JobProgress } from '../components/JobProgress.tsx';
import { Loading } from '../components/Loading.tsx';
import { StateBadge } from '../components/StateBadge.tsx';
import { gb, when } from '../format.ts';
import { usePolling } from '../usePolling.ts';

type Dialog = 'shutdown' | 'force' | 'delete' | null;

export function VmDetails() {
  const { id = '' } = useParams();
  const me = useMe();
  const navigate = useNavigate();
  const { data, error, reload } = usePolling(
    async () => {
      const [vm, activity] = await Promise.all([api.vm(id), api.vmActivity(id)]);
      return { vm, activity: activity.items };
    },
    (d) => isActive(d.vm.job),
    id,
  );
  const [dialog, setDialog] = useState<Dialog>(null);
  const [typed, setTyped] = useState('');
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
  if (!data) return error ? <ErrorAlert error={error} /> : <Loading />;

  const { vm, activity } = data;
  const busy = isActive(vm.job);
  const stuck = vm.state === 'cleanup_failed' || vm.state === 'delete_failed';
  const canDelete = me.role === 'admin' || !stuck;
  const waiting = vm.state === 'queued';

  async function act(action: () => Promise<Vm>) {
    setActionError(null);
    await action();
    await reload();
  }
  async function start() {
    try {
      await act(() => api.start(vm.id));
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      setActionError(e);
    }
  }
  const failure = vm.error ?? (vm.job?.status === 'failed' ? vm.job.error : null);

  return (
    <>
      <p className="back"><Link to="/vms">Back to VMs</Link></p>
      <div className="title-row">
        <div className="title-state"><h1>{vm.name}</h1><StateBadge state={vm.state} /></div>
        <div className="actions">
          {vm.state === 'running' && !busy && vm.isMine && <Link className="button primary" to={`/vms/${vm.id}/screen`}>Open screen</Link>}
          {vm.state === 'stopped' && !busy && <button className="primary" onClick={() => void start()}>Start</button>}
          {vm.state === 'running' && !busy && <button onClick={() => setDialog('shutdown')}>Shut down</button>}
          {vm.state === 'running' && !busy && <button className="danger" onClick={() => setDialog('force')}>Force stop</button>}
          {(!busy || waiting) && canDelete && <button className="danger" onClick={() => { setTyped(''); setDialog('delete'); }}>{waiting ? 'Cancel launch' : 'Delete'}</button>}
        </div>
      </div>

      <ErrorAlert error={error} />
      <ErrorAlert error={actionError} />
      {busy && <JobProgress job={vm.job!} />}
      {!busy && failure && <ErrorAlert error={failure} />}
      {vm.state === 'create_failed' && <p>Nothing was left behind in Proxmox, and this VM doesn't count towards your limits. <Link to="/launch">Launch another</Link>, then delete this entry.</p>}

      <dl className="facts">
        {!vm.isMine && <><dt>Owner</dt><dd>{vm.owner}</dd></>}
        <dt>Template</dt><dd>{vm.templateName}</dd>
        <dt>Processors</dt><dd>{vm.cores} vCPU</dd>
        <dt>Memory</dt><dd>{gb(vm.memoryMb)}</dd>
        <dt>Disk</dt><dd>{vm.diskGb} GB</dd>
        <dt>Network</dt><dd>Isolated lab network</dd>
        <dt>Created</dt><dd>{when(vm.createdAt)}</dd>
        {vm.proxmoxId !== undefined && <><dt>Proxmox ID</dt><dd>{vm.proxmoxId}</dd></>}
      </dl>
      {!vm.isMine && vm.state === 'running' && <p className="hint">Only the owner can open this VM's screen, because it may show their private data.</p>}

      <section aria-labelledby="activity-title">
        <h2 id="activity-title">Activity</h2>
        <ActivityList items={activity} />
      </section>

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
            const result = await api.remove(vm.id, typed);
            if (result.state === 'deleted') navigate('/vms');
            else await reload();
          }}>
          <p>{waiting ? 'It leaves the line and nothing is created.' : 'The VM and everything on its disk are removed. This can\'t be undone.'}</p>
          <Field label={`Type ${vm.name} to confirm`} autoComplete="off" autoCapitalize="none" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)} />
        </ConfirmDialog>
      )}
    </>
  );
}
