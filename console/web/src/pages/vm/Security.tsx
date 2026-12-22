import { useState } from 'react';
import type { FirewallRule, Vm } from '../../../../server/src/api-types.ts';
import { api, ApiError } from '../../api.ts';
import { Alert, ErrorAlert } from '../../components/Alert.tsx';
import { ConfirmDialog } from '../../components/ConfirmDialog.tsx';
import { Field } from '../../components/Field.tsx';
import { Loading } from '../../components/Loading.tsx';
import { useVmData } from './useVmData.ts';

interface Props { vm: Vm; busy: boolean; act(action: () => Promise<Vm>): Promise<void> }
interface Group { enabled: boolean; rules: FirewallRule[] }

const MAX_RULES = 20;
const PROTOCOL: Record<FirewallRule['protocol'], string> = { tcp: 'TCP', udp: 'UDP', icmp: 'Ping (ICMP)' };
const NEW_RULE = { protocol: 'tcp' as FirewallRule['protocol'], ports: '22', source: '', comment: '' };

export function Security({ vm, busy, act }: Props) {
  const { data, error, reload } = useVmData(() => api.firewall(vm.id), vm.id, busy);
  // null until something is changed here, so fresh data from the server shows through.
  const [draft, setDraft] = useState<Group | null>(null);
  const [rule, setRule] = useState<typeof NEW_RULE | null>(null);
  const [saveError, setSaveError] = useState<ApiError | null>(null);
  const group: Group | undefined = draft ?? data;
  const ready = !busy && !vm.paused;

  async function save() {
    if (!group) return;
    setSaveError(null);
    try {
      await act(() => api.setFirewall(vm.id, group.enabled, group.rules));
      await reload();
      setDraft(null);
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      setSaveError(e);
    }
  }
  const change = (next: Partial<Group>) => group && setDraft({ enabled: group.enabled, rules: group.rules, ...next });

  return (
    <section aria-labelledby="security-title">
      <div className="title-row">
        <h2 id="security-title">Security group</h2>
        <button disabled={!group || group.rules.length >= MAX_RULES} onClick={() => setRule(NEW_RULE)}>Add rule</button>
      </div>
      <p className="hint">Which connections may come in to this VM. Everything the VM starts itself is allowed out.</p>
      <ErrorAlert error={error} />
      {!data && !error && <Loading />}
      {data?.clusterFirewall === false && (
        <Alert kind="warn" title="These rules are saved but not active: the cluster firewall is off."><p>Only an admin of the cluster can change that.</p></Alert>
      )}
      {data?.clusterFirewall === null && (
        <Alert title="Ask an admin whether the cluster firewall is on; without it these rules do nothing." />
      )}
      {data?.applied === false && !busy && !draft && (
        <Alert kind="warn" title="The VM's firewall in Proxmox does not match this security group.">
          <p>It may let in more than the rules below say. Press "Save security group" to apply them; the console also does so before it starts or restarts the VM.</p>
        </Alert>
      )}
      {group && (
        <>
          <label className="check">
            <input type="checkbox" checked={group.enabled} onChange={(e) => change({ enabled: e.target.checked })} />
            <span>Block incoming connections, except those the rules allow</span>
          </label>
          {!group.enabled && <p className="hint">While this is off, every incoming connection is allowed. The rules below are kept for later.</p>}
          {group.rules.length === 0 ? <p>No rules yet.{group.enabled && ' Nothing can connect to this VM.'}</p> : (
            <div className="scroll">
              <table>
                <thead><tr><th>Protocol</th><th>Ports</th><th>From</th><th>Note</th><th>Actions</th></tr></thead>
                <tbody>
                  {group.rules.map((r, i) => (
                    <tr key={i}>
                      <td className="nowrap">{PROTOCOL[r.protocol]}</td>
                      <td className="nowrap">{r.protocol === 'icmp' ? '' : (r.ports ?? 'All')}</td>
                      <td className="nowrap">{r.source ?? 'Anywhere'}</td>
                      <td className="wrap">{r.comment}</td>
                      <td>
                        <div className="actions row-actions">
                          <button onClick={() => change({ rules: group.rules.filter((_, at) => at !== i) })} aria-label={`Remove rule ${i + 1}`}>Remove</button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <ErrorAlert error={saveError} />
          <div className="actions save-row">
            <button className="primary" disabled={!ready} onClick={() => void save()}>Save security group</button>
            {draft && <span role="status" className="hint">Not saved yet</span>}
          </div>
        </>
      )}

      {rule && group && (
        <ConfirmDialog title="Add an inbound rule" confirmLabel="Add to the list" onClose={() => setRule(null)}
          onConfirm={async () => {
            const added: FirewallRule = {
              protocol: rule.protocol, ports: rule.protocol === 'icmp' ? null : rule.ports.trim() || null,
              source: rule.source.trim() || null, comment: rule.comment.trim(),
            };
            change({ rules: [...group.rules, added] });
          }}>
          <div className="field">
            <label htmlFor="rule-protocol">Protocol</label>
            <select id="rule-protocol" value={rule.protocol} onChange={(e) => setRule({ ...rule, protocol: e.target.value as FirewallRule['protocol'] })}>
              {Object.entries(PROTOCOL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </div>
          {rule.protocol !== 'icmp' && (
            <Field label="Ports" autoComplete="off" pattern="\d{1,5}(-\d{1,5})?" value={rule.ports} onChange={(e) => setRule({ ...rule, ports: e.target.value })}
              hint="One port, such as 22 for SSH, or a range such as 8000-8100. Empty means all ports." />
          )}
          <Field label="From" autoComplete="off" pattern="(\d{1,3}\.){3}\d{1,3}(/\d{1,2})?" value={rule.source} onChange={(e) => setRule({ ...rule, source: e.target.value })}
            hint="An IPv4 address or a block such as 192.168.0.0/16. Empty means anywhere." />
          <Field label="Note" maxLength={100} autoComplete="off" value={rule.comment} onChange={(e) => setRule({ ...rule, comment: e.target.value })} />
        </ConfirmDialog>
      )}
    </section>
  );
}
