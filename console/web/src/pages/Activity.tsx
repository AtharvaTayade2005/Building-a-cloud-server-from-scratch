import { useEffect, useState, type FormEvent } from 'react';
import type { Audit } from '../../../server/src/api-types.ts';
import { api, ApiError, type AuditFilter } from '../api.ts';
import { ACTION_LABEL } from '../actions.ts';
import { ActivityList } from '../components/ActivityList.tsx';
import { ErrorAlert } from '../components/Alert.tsx';
import { Loading } from '../components/Loading.tsx';

const PAGE = 50;

export function Activity() {
  const [actor, setActor] = useState('');
  const [action, setAction] = useState('');
  const [result, setResult] = useState('');
  const [filter, setFilter] = useState<AuditFilter>({});
  const [items, setItems] = useState<Audit[] | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  async function load(before: number | undefined, isCurrent: () => boolean) {
    try {
      const page = (await api.audit({ ...filter, limit: PAGE, ...(before ? { before } : {}) })).items;
      if (!isCurrent()) return;
      setItems((old) => (before && old ? [...old, ...page] : page));
      setMore(page.length === PAGE);
      setError(null);
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      if (isCurrent()) setError(e);
    }
  }
  useEffect(() => {
    let current = true;
    void load(undefined, () => current);
    return () => { current = false; };
  }, [filter]);

  function submit(event: FormEvent) {
    event.preventDefault();
    setFilter({ actor: actor.trim(), action, result });
  }

  return (
    <>
      <h1>Activity log</h1>
      <p>Every login, launch, stop, deletion and admin change. Entries can't be edited or removed from here.</p>
      <form className="filters" onSubmit={submit}>
        <label>Who <input value={actor} onChange={(e) => setActor(e.target.value)} autoCapitalize="none" spellCheck={false} /></label>
        <label>What{' '}
          <select value={action} onChange={(e) => setAction(e.target.value)}>
            <option value="">Anything</option>
            {Object.entries(ACTION_LABEL).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
          </select>
        </label>
        <label>Result{' '}
          <select value={result} onChange={(e) => setResult(e.target.value)}>
            <option value="">Any</option><option value="ok">Done</option><option value="denied">Refused</option><option value="failed">Failed</option>
          </select>
        </label>
        <button>Show</button>
      </form>
      <ErrorAlert error={error} />
      {items ? <ActivityList items={items} full /> : !error && <Loading />}
      {more && items && <button onClick={() => void load(items.at(-1)!.id, () => true)}>Show older entries</button>}
    </>
  );
}
