import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.ts';
import { useMe } from '../auth.tsx';
import { ErrorAlert } from '../components/Alert.tsx';
import { isActive } from '../components/JobProgress.tsx';
import { Loading } from '../components/Loading.tsx';
import { StateBadge } from '../components/StateBadge.tsx';
import { specs, when } from '../format.ts';
import { usePolling } from '../usePolling.ts';

export function Vms() {
  const me = useMe();
  const [scope, setScope] = useState<'mine' | 'all'>('mine');
  const { data, error } = usePolling(() => api.vms(scope), (d) => d.items.some((vm) => isActive(vm.job)), scope);
  const all = scope === 'all';
  return (
    <>
      <div className="title-row">
        <h1>VMs</h1>
        <Link className="button primary" to="/launch">Launch a VM</Link>
      </div>
      {me.role === 'admin' && (
        <label className="inline">
          Show{' '}
          <select value={scope} onChange={(e) => setScope(e.target.value as 'mine' | 'all')}>
            <option value="mine">my VMs</option>
            <option value="all">everyone's VMs</option>
          </select>
        </label>
      )}
      <ErrorAlert error={error} />
      {!data && !error && <Loading />}
      {data?.items.length === 0 && <p>{all ? 'Nobody has a VM yet.' : "You don't have any VMs yet. Launch one to get started."}</p>}
      {data && data.items.length > 0 && (
        <div className="scroll">
          <table>
            <thead>
              <tr><th>Name</th>{all && <th>Owner</th>}<th>State</th><th>Size</th><th>Template</th><th>Created</th>{all && <th>Proxmox ID</th>}</tr>
            </thead>
            <tbody>
              {data.items.map((vm) => (
                <tr key={vm.id}>
                  <td><Link to={`/vms/${vm.id}`}>{vm.name}</Link></td>
                  {all && <td>{vm.owner}</td>}
                  <td>
                    <StateBadge state={vm.state} paused={vm.paused} />
                    {isActive(vm.job) && vm.job.percent !== null && ` ${Math.floor(vm.job.percent)}%`}
                  </td>
                  <td>{specs(vm)}</td>
                  <td>{vm.templateName}</td>
                  <td className="nowrap">{when(vm.createdAt)}</td>
                  {all && <td>{vm.proxmoxId}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
