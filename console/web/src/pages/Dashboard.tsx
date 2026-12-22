import { Link } from 'react-router-dom';
import type { Me, Vm } from '../../../server/src/api-types.ts';
import { api } from '../api.ts';
import { useMe } from '../auth.tsx';
import { ActivityList } from '../components/ActivityList.tsx';
import { Alert, ErrorAlert } from '../components/Alert.tsx';
import { isActive } from '../components/JobProgress.tsx';
import { Loading } from '../components/Loading.tsx';
import { QuotaBar } from '../components/QuotaBar.tsx';
import { StateBadge } from '../components/StateBadge.tsx';
import { specs } from '../format.ts';
import { usePolling } from '../usePolling.ts';

const MAX_EMPTY_SLOTS = 6;

/** The allowance drawn as a rack: one slot for each VM this person may have. */
function Rack({ me, vms }: { me: Me; vms: Vm[] }) {
  const free = Math.max(0, me.limits.vms - me.usage.vms);
  const drawn = Math.min(free, MAX_EMPTY_SLOTS);
  // A failed launch that was cleaned up uses no slot, so it isn't drawn as one.
  const inSlots = vms.filter((vm) => vm.state !== 'create_failed');
  const failed = vms.length - inSlots.length;
  return (
    <section aria-labelledby="rack-title">
      <h2 id="rack-title">Your VMs: {me.usage.vms} of {me.limits.vms} slots used</h2>
      <ul className="rack">
        {inSlots.map((vm) => (
          <li key={vm.id}>
            <Link to={`/vms/${vm.id}`} className={`slot slot-${vm.state}`}>
              <strong>{vm.name}</strong>
              <span className="slot-spec">{specs(vm)}</span>
              <StateBadge state={vm.state} paused={vm.paused} />
              {isActive(vm.job) && vm.job.percent !== null && <span className="slot-fill" style={{ width: `${vm.job.percent}%` }} />}
            </Link>
          </li>
        ))}
        {Array.from({ length: drawn }, (_, i) => (
          <li key={i}>{i === 0 ? <Link to="/launch" className="slot slot-empty">Launch a VM</Link> : <span className="slot slot-empty">Empty</span>}</li>
        ))}
      </ul>
      {failed > 0 && <p className="text-bad">{failed} {failed === 1 ? 'launch' : 'launches'} failed. <Link to="/vms">See why</Link></p>}
      {free > drawn && <p className="hint">and {free - drawn} more empty slots</p>}
      {free === 0 && <p className="hint">All your slots are used. Delete a VM or ask an admin for a higher limit.</p>}
    </section>
  );
}

function AdminNotice() {
  const { data } = usePolling(api.adminStatus);
  if (!data || data.needsAttention.length === 0) return null;
  return (
    <Alert kind="warn" title="VMs that need an admin">
      <ul>
        {data.needsAttention.map((vm) => (
          <li key={vm.id}><Link to={`/vms/${vm.id}`}>{vm.name}</Link> ({vm.owner}): {vm.error?.message ?? 'needs a look'}</li>
        ))}
      </ul>
    </Alert>
  );
}

async function load() {
  const [me, vms, activity, options] = await Promise.all([api.me(), api.vms('mine'), api.activity(undefined, 6), api.options()]);
  return { me, vms: vms.items, activity: activity.items, options };
}

export function Dashboard() {
  const user = useMe();
  const { data, error } = usePolling(load, (d) => d.vms.some((vm) => isActive(vm.job)));
  return (
    <>
      <h1>Dashboard</h1>
      <ErrorAlert error={error} />
      {data && !data.options.proxmoxReachable && (
        <Alert kind="warn" title="The servers aren't answering"><p>Your VMs keep running, but their state below may be out of date.</p></Alert>
      )}
      {user.role === 'admin' && <AdminNotice />}
      {!data && !error && <Loading />}
      {data && (
        <>
          <Rack me={data.me} vms={data.vms} />
          <section aria-labelledby="limits-title">
            <h2 id="limits-title">Your limits</h2>
            <div className="quotas">
              <QuotaBar label="Processors (vCPU)" used={data.me.usage.cores} limit={data.me.limits.cores} />
              <QuotaBar label="Memory" used={data.me.usage.memoryMb / 1024} limit={data.me.limits.memoryMb / 1024} unit="GB" />
              <QuotaBar label="Disk" used={data.me.usage.diskGb} limit={data.me.limits.diskGb} unit="GB" />
              <QuotaBar label="Snapshots" used={data.me.usage.snapshots} limit={data.me.limits.snapshots} />
              <QuotaBar label="Backups" used={data.me.usage.backups} limit={data.me.limits.backups} />
            </div>
            <p className="hint">Stopped VMs count too, because their disk is still there.</p>
          </section>
          <section aria-labelledby="recent-title">
            <h2 id="recent-title">Recent activity</h2>
            <ActivityList items={data.activity} />
          </section>
        </>
      )}
    </>
  );
}
