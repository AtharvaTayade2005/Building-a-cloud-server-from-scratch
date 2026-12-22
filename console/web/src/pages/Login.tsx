import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../api.ts';
import { useAuth } from '../auth.tsx';
import { ErrorAlert } from '../components/Alert.tsx';
import { Field } from '../components/Field.tsx';
import { Brand } from '../components/Layout.tsx';

export function Login() {
  const { setMe } = useAuth();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setMe(await api.login(username, password));
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      setError(e);
      setBusy(false);
    }
  }

  return (
    <main className="center">
      <form className="door" onSubmit={submit}>
        <Brand />
        <h1>Log in</h1>
        <p>Create and use your own virtual machines on the lab's servers.</p>
        <Field label="User name" autoComplete="username" autoCapitalize="none" spellCheck={false} required autoFocus value={username} onChange={(e) => setUsername(e.target.value)} />
        <Field label="Password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        <ErrorAlert error={error} />
        <button className="primary" disabled={busy}>{busy ? 'Logging in…' : 'Log in'}</button>
        <p className="hint">No account, or forgot your password? Ask a lab admin.</p>
      </form>
    </main>
  );
}
