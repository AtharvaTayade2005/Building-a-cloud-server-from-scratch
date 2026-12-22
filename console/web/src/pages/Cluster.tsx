import type { ClusterInfo } from '../../../server/src/api-types.ts';
import { api } from '../api.ts';
import { ErrorAlert } from '../components/Alert.tsx';
import { Loading } from '../components/Loading.tsx';
import { QuotaBar } from '../components/QuotaBar.tsx';
import { StatusLight } from '../components/StateBadge.tsx';
import { lasting } from '../format.ts';
import { usePolling } from '../usePolling.ts';

const TIB = 1024 ** 4;
const GIB = 1024 ** 3;

const HEALTH: Record<string, { tone: 'on' | 'wait' | 'bad'; label: string }> = {
  HEALTH_OK: { tone: 'on', label: 'Healthy' },
  HEALTH_WARN: { tone: 'wait', label: 'Needs attention' },
  HEALTH_ERR: { tone: 'bad', label: 'Failing' },
};

const NotPermitted = () => <p className="hint">The console isn't permitted to read this. The install guide, "Cluster page", says which right to add.</p>;

function space(used: number, total: number) {
  const unit = total >= TIB ? { name: 'TB', size: TIB } : { name: 'GB', size: GIB };
  const round = (bytes: number) => Math.round((bytes / unit.size) * 10) / 10;
  return { used: round(used), limit: round(total), unit: unit.name };
}

function Nodes({ data }: { data: ClusterInfo }) {
  const memory = (bytes: number) => `${Math.round(bytes / GIB)} GB`;
  return (
    <div className="scroll">
      <table>
        <thead><tr><th>Node</th><th>State</th><th>Processors</th><th>Memory</th><th>Up for</th></tr></thead>
        <tbody>
          {data.nodes.map((n) => (
            <tr key={n.name}>
              <td className="nowrap">{n.name}</td>
              <td className="nowrap"><StatusLight tone={n.online ? 'on' : 'bad'} label={n.online ? 'Online' : 'Offline'} /></td>
              <td className="nowrap">{n.cpuPercent === null || n.cores === null ? 'Not known' : `${n.cpuPercent}% of ${n.cores}`}</td>
              <td className="nowrap">{n.memoryUsed === null || n.memoryTotal === null ? 'Not known' : `${memory(n.memoryUsed)} of ${memory(n.memoryTotal)}`}</td>
              <td className="nowrap">{n.uptimeSeconds === null ? 'Not known' : lasting(n.uptimeSeconds)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Cluster() {
  const { data, error } = usePolling(() => api.cluster(), () => false, 'cluster');
  const health = data?.ceph ? (HEALTH[data.ceph.health] ?? { tone: 'wait' as const, label: data.ceph.health }) : null;
  return (
    <>
      <h1>Cluster</h1>
      <ErrorAlert error={error} />
      {!data && !error && <Loading />}
      {data && (
        <>
          <section aria-labelledby="nodes-title">
            <h2 id="nodes-title">Nodes</h2>
            <Nodes data={data} />
            {data.notPermitted.includes('nodes') && <NotPermitted />}
          </section>
          <section aria-labelledby="storage-title">
            <h2 id="storage-title">Storage</h2>
            {data.storages.length === 0 ? <p>No storage is visible to the console.</p> : (
              <div className="quotas">
                {data.storages.map((s) => (
                  <QuotaBar key={`${s.name}/${s.node}`} label={s.node ? `${s.name} on ${s.node}` : s.name} {...space(s.used, s.total)} />
                ))}
              </div>
            )}
          </section>
          <section aria-labelledby="ceph-title">
            <h2 id="ceph-title">Ceph</h2>
            {data.ceph && health && (
              <>
                <p><StatusLight tone={health.tone} label={health.label} /></p>
                <p>{data.ceph.osdsUp} of {data.ceph.osdsTotal} storage disks (OSDs) are up.</p>
                {data.ceph.messages.length > 0 && <ul>{data.ceph.messages.map((m) => <li key={m}>{m}</li>)}</ul>}
              </>
            )}
            {data.notPermitted.includes('ceph') ? <NotPermitted /> : !data.ceph && <p>Ceph didn't answer.</p>}
          </section>
          <section aria-labelledby="firewall-title">
            <h2 id="firewall-title">Cluster firewall</h2>
            {data.clusterFirewall === true && <p><StatusLight tone="on" label="On" /></p>}
            {data.clusterFirewall === false && (
              <>
                <p><StatusLight tone="off" label="Off" /></p>
                <p>Security groups on VMs have no effect while it is off. Switching it on can cut off the whole cluster, so leave that to the data centre admin.</p>
              </>
            )}
            {data.notPermitted.includes('firewall') && <NotPermitted />}
          </section>
        </>
      )}
    </>
  );
}
