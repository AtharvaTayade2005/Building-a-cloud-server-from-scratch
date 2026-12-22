import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../api.ts';
import { useAuth } from '../auth.tsx';
import { Alert, ErrorAlert } from '../components/Alert.tsx';
import { Field } from '../components/Field.tsx';
import { Brand } from '../components/Layout.tsx';

export function ChangePassword({ forced = false }: { forced?: boolean }) {
  const { refresh, setMe } = useAuth();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const mismatch = again !== '' && again !== next;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (next !== again) return;
    setBusy(true);
    setError(null);
    try {
      await api.changePassword(current, next);
      await refresh();
      setDone(true);
      setCurrent(''); setNext(''); setAgain('');
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      setError(e);
    }
    setBusy(false);
  }

  const form = (
    <form className={forced ? 'door' : 'narrow'} onSubmit={submit}>
      {forced && <Brand />}
      <h1>{forced ? 'Choose your own password' : 'Change password'}</h1>
      <p>{forced ? 'You logged in with a temporary password that someone else has seen. Replace it to continue.' : 'This logs you out everywhere else and closes any open VM screens.'}</p>
      {done && <Alert kind="good" title="Password changed" />}
      <Field label={forced ? 'Temporary password' : 'Current password'} type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
      <Field label="New password" type="password" autoComplete="new-password" required minLength={12} maxLength={128} hint="At least 12 characters. A few random words work well." value={next} onChange={(e) => setNext(e.target.value)} />
      <Field label="New password again" type="password" autoComplete="new-password" required problem={mismatch ? "The two passwords don't match." : undefined} value={again} onChange={(e) => setAgain(e.target.value)} />
      <ErrorAlert error={error} />
      <div className="actions">
        <button className="primary" disabled={busy || mismatch}>{busy ? 'Changing…' : 'Change password'}</button>
        {forced && <button type="button" onClick={() => void api.logout().catch(() => {}).then(() => setMe(null))}>Log out</button>}
      </div>
    </form>
  );
  return forced ? <main className="center">{form}</main> : form;
}
