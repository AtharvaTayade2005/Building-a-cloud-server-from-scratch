import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { Limits, Me, Options, SizeId, SizeOption, SshKey, TemplateOption } from '../../../server/src/api-types.ts';
import { api, ApiError } from '../api.ts';
import { Alert, ErrorAlert } from '../components/Alert.tsx';
import { Field } from '../components/Field.tsx';
import { Loading } from '../components/Loading.tsx';
import { gb, SIZE_NAME, specs } from '../format.ts';
import { usePolling } from '../usePolling.ts';

const STEPS = ['Name', 'Template', 'Size', 'Login', 'Review'] as const;
const SIZE_USE: Record<SizeId, string> = {
  small: 'Learning Linux, small scripts', medium: 'A web app with a database', large: 'Compiling, several services at once',
};

/** Why this size can't be chosen, or null if it can. The server checks again when the VM is launched. */
export function sizeProblem(size: SizeOption, limits: Limits, usage: Limits, template?: TemplateOption): string | null {
  if (template && size.diskGb < template.minDiskGb) return `This template needs at least ${template.minDiskGb} GB of disk.`;
  if (usage.vms + 1 > limits.vms) return 'You have no VM slots left.';
  if (usage.cores + size.cores > limits.cores) return `You have ${Math.max(0, limits.cores - usage.cores)} vCPU left.`;
  if (usage.memoryMb + size.memoryMb > limits.memoryMb) return `You have ${gb(Math.max(0, limits.memoryMb - usage.memoryMb))} memory left.`;
  if (usage.diskGb + size.diskGb > limits.diskGb) return `You have ${Math.max(0, limits.diskGb - usage.diskGb)} GB disk left.`;
  return null;
}

async function load(): Promise<{ me: Me; options: Options; keys: SshKey[] }> {
  const [me, options, keys] = await Promise.all([api.me(), api.options(), api.keys()]);
  return { me, options, keys: keys.items };
}

export function Launch() {
  const { data, error } = usePolling(load);
  return (
    <>
      <h1>Launch a VM</h1>
      <ErrorAlert error={error} />
      {!data && !error && <Loading />}
      {data && (data.options.templates.length === 0
        ? <Alert kind="warn" title="No templates are approved yet"><p>A template is the ready-made system your VM starts from. Ask an admin to approve one.</p></Alert>
        : <Wizard {...data} />)}
    </>
  );
}

function Wizard({ me, options, keys }: { me: Me; options: Options; keys: SshKey[] }) {
  const navigate = useNavigate();
  const keysId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [step, setStep] = useState(0);
  const [name, setName] = useState('');
  const [templateId, setTemplateId] = useState(options.templates[0]!.id);
  const [size, setSize] = useState<SizeId | ''>('');
  const [ciUser, setCiUser] = useState('student');
  const [password, setPassword] = useState('');
  const [sshKeys, setSshKeys] = useState('');
  const [keyIds, setKeyIds] = useState<number[]>([]);
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);

  // Move keyboard and screen-reader focus to the new step.
  const moved = useRef(false);
  useEffect(() => {
    if (moved.current) heading.current?.focus();
  }, [step]);
  const go = (to: number) => { moved.current = true; setStep(to); };

  const template = options.templates.find((t) => t.id === templateId);
  const chosen = options.sizes.find((s) => s.id === size);
  const ahead = options.createsRunning + options.createsQueued;
  const chosenKeys = keys.filter((k) => keyIds.includes(k.id));
  const hasKeys = chosenKeys.length > 0 || sshKeys.trim() !== '';
  const noLogin = password === '' && !hasKeys;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (step < STEPS.length - 1) return go(step + 1);
    if (!chosen) return go(2);
    setBusy(true);
    setError(null);
    try {
      const vm = await api.launch({
        name, templateId, size: chosen.id, ciUser,
        ...(password ? { password } : {}),
        ...(sshKeys.trim() ? { sshKeys: sshKeys.trim() } : {}),
        ...(chosenKeys.length ? { sshKeyIds: chosenKeys.map((k) => k.id) } : {}),
      });
      navigate(`/vms/${vm.id}`);
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      setError(e);
      setBusy(false);
    }
  }

  return (
    <form className="wizard" onSubmit={submit}>
      <ol className="steps" aria-label="Steps">
        {STEPS.map((label, i) => (
          <li key={label} aria-current={i === step ? 'step' : undefined} className={i < step ? 'done' : ''}>
            {i < step ? <button type="button" className="link" onClick={() => go(i)}>{label}</button> : label}
          </li>
        ))}
      </ol>
      <div className="wizard-body">
        <h2 ref={heading} tabIndex={-1}>
          {['Name your VM', 'Choose what it starts from', 'Choose a size', 'Choose how you log in to the VM', 'Check and launch'][step]}
        </h2>

        {step === 0 && (
          <Field label="Name" required autoFocus maxLength={40} pattern="[a-z]([a-z0-9\-]{0,38}[a-z0-9])?" autoComplete="off" autoCapitalize="none" spellCheck={false}
            title="Small letters, digits and hyphens. Start with a letter; don't end with a hyphen."
            hint="Small letters, digits and hyphens, for example web-server. This is also the VM's own host name."
            value={name} onChange={(e) => setName(e.target.value)} />
        )}

        {step === 1 && (
          <fieldset className="choices">
            <legend>A template is a ready-installed system. Your VM gets its own copy.</legend>
            {options.templates.map((t) => (
              <label key={t.id} className="choice">
                <input type="radio" name="template" checked={t.id === templateId} onChange={() => setTemplateId(t.id)} />
                <span><strong>{t.name}</strong><span className="hint">Needs at least {t.minDiskGb} GB disk</span></span>
              </label>
            ))}
          </fieldset>
        )}

        {step === 2 && (
          <fieldset className="choices">
            <legend>Processors and memory can be changed later while the VM is off. The disk can't be made smaller.</legend>
            {options.sizes.map((s) => {
              const problem = sizeProblem(s, me.limits, me.usage, template);
              return (
                <label key={s.id} className={`choice${problem ? ' choice-off' : ''}`}>
                  <input type="radio" name="size" required disabled={problem !== null} checked={s.id === size} onChange={() => setSize(s.id)} />
                  <span>
                    <strong>{SIZE_NAME[s.id]}</strong> {specs(s)}
                    <span className="hint">{problem ?? SIZE_USE[s.id]}</span>
                  </span>
                </label>
              );
            })}
          </fieldset>
        )}

        {step === 3 && (
          <>
            <p>This login is for the VM itself. It's separate from your account here. Give a password, an SSH key, or both.</p>
            <Field label="User name in the VM" required maxLength={32} pattern="(?!root$)[a-z_][a-z0-9_\-]*" title="Small letters, digits, hyphens and underscores. Not root." autoComplete="off" autoCapitalize="none" spellCheck={false}
              hint="Not root. This user can run admin commands with sudo." value={ciUser} onChange={(e) => setCiUser(e.target.value)} />
            <Field label="Password in the VM" type="password" autoComplete="new-password" minLength={8} maxLength={128} required={noLogin}
              hint="At least 8 characters. You need it to log in on the VM screen. The console doesn't keep it, so remember it." value={password} onChange={(e) => setPassword(e.target.value)} />
            {keys.length > 0 ? (
              <fieldset className="choices">
                <legend>Your saved SSH keys</legend>
                {keys.map((k) => (
                  <label key={k.id} className="choice">
                    <input type="checkbox" checked={keyIds.includes(k.id)} onChange={(e) => setKeyIds(e.target.checked ? [...keyIds, k.id] : keyIds.filter((id) => id !== k.id))} />
                    <span><strong>{k.name}</strong><span className="hint">{k.fingerprint}</span></span>
                  </label>
                ))}
              </fieldset>
            ) : <p className="hint">You can save a key under <Link to="/keys">SSH keys</Link> to use it again and again.</p>}
            <div className="field">
              <label htmlFor={keysId}>{keys.length > 0 ? 'Other SSH public keys (optional)' : 'SSH public keys (optional)'}</label>
              <textarea id={keysId} rows={3} spellCheck={false} aria-describedby={`${keysId}-hint`} placeholder="ssh-ed25519 AAAA… you@laptop" value={sshKeys} onChange={(e) => setSshKeys(e.target.value)} />
              <p id={`${keysId}-hint`} className="hint">One per line. Paste the file that ends in .pub, never the private key.</p>
            </div>
          </>
        )}

        {step === 4 && (
          <>
            <dl className="facts">
              <dt>Name</dt><dd>{name}</dd>
              <dt>Template</dt><dd>{template?.name ?? 'No longer available. Go back and choose another.'}</dd>
              <dt>Size</dt><dd>{chosen ? `${SIZE_NAME[chosen.id]}: ${specs(chosen)}` : 'Not chosen'}</dd>
              <dt>VM login</dt><dd>{ciUser}, with {[password && 'a password', hasKeys && 'SSH keys'].filter(Boolean).join(' and ')}</dd>
              <dt>Network</dt><dd>Isolated lab network</dd>
            </dl>
            <p>{ahead > 0 ? `${ahead} other ${ahead === 1 ? 'VM is' : 'VMs are'} being created first. ` : ''}Copying the template can take many minutes. You can close this page while it runs.</p>
          </>
        )}

        <ErrorAlert error={error} />
        <div className="actions">
          {step > 0 ? <button type="button" onClick={() => go(step - 1)}>Back</button> : <Link className="button" to="/vms">Cancel</Link>}
          <button className="primary" disabled={busy}>{step < 4 ? 'Next' : busy ? 'Launching…' : 'Launch VM'}</button>
        </div>
      </div>
    </form>
  );
}
