import { useId, useState, type FormEvent } from 'react';
import type { Vm } from '../../../../server/src/api-types.ts';
import { api, ApiError } from '../../api.ts';
import { ErrorAlert } from '../../components/Alert.tsx';
import { Field } from '../../components/Field.tsx';
import { gb, when } from '../../format.ts';

export function Overview({ vm, onChange }: { vm: Vm; onChange(): Promise<void> }) {
  return (
    <>
      <dl className="facts">
        {!vm.isMine && <><dt>Owner</dt><dd>{vm.owner}</dd></>}
        <dt>Template</dt><dd>{vm.templateName}</dd>
        <dt>Processors</dt><dd>{vm.cores} vCPU</dd>
        <dt>Memory</dt><dd>{gb(vm.memoryMb)}</dd>
        <dt>Disk</dt><dd>{vm.diskGb} GB</dd>
        <dt>Network</dt><dd>Isolated lab network</dd>
        <dt>Start at boot</dt><dd>{vm.startAtBoot ? 'On' : 'Off'}</dd>
        {vm.tags.length > 0 && <><dt>Tags</dt><dd>{vm.tags.join(', ')}</dd></>}
        <dt>Created</dt><dd>{when(vm.createdAt)}</dd>
        {vm.proxmoxId !== undefined && <><dt>Proxmox ID</dt><dd>{vm.proxmoxId}</dd></>}
      </dl>
      {!vm.isMine && vm.state === 'running' && <p className="hint">Only the owner can open this VM's screen, because it may show their private data.</p>}
      <Notes vm={vm} onChange={onChange} />
    </>
  );
}

const splitTags = (text: string) => text.toLowerCase().split(/[\s,]+/).filter(Boolean);

function Notes({ vm, onChange }: { vm: Vm; onChange(): Promise<void> }) {
  const notesId = useId();
  // null while nothing has been typed, so fresh data from the server shows through.
  const [draft, setDraft] = useState<{ notes: string; tags: string } | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [saved, setSaved] = useState(false);
  const value = draft ?? { notes: vm.notes, tags: vm.tags.join(', ') };
  const edit = (change: Partial<typeof value>) => { setSaved(false); setDraft({ ...value, ...change }); };

  async function save(event: FormEvent) {
    event.preventDefault();
    setError(null);
    try {
      await api.updateNotes(vm.id, { notes: value.notes, tags: splitTags(value.tags) });
      await onChange();
      setDraft(null);
      setSaved(true);
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      setError(e);
    }
  }

  return (
    <section aria-labelledby="notes-title">
      <h2 id="notes-title">Notes and tags</h2>
      <form className="form" onSubmit={save}>
        <div className="field">
          <label htmlFor={notesId}>Notes</label>
          <textarea id={notesId} rows={4} maxLength={2000} aria-describedby={`${notesId}-hint`} value={value.notes} onChange={(e) => edit({ notes: e.target.value })} />
          <p id={`${notesId}-hint`} className="hint">Kept by this console only. They don't appear in Proxmox.</p>
        </div>
        <Field label="Tags" autoComplete="off" autoCapitalize="none" spellCheck={false} value={value.tags} onChange={(e) => edit({ tags: e.target.value })}
          hint="Up to 10, separated by commas, for example web, lab-1. Small letters, digits, hyphens and underscores." />
        <ErrorAlert error={error} />
        <div className="actions">
          <button disabled={draft === null}>Save notes and tags</button>
          {saved && <span role="status" className="hint">Saved</span>}
        </div>
      </form>
    </section>
  );
}
