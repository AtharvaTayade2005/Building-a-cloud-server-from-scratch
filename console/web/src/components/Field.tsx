import { useId, useState, type InputHTMLAttributes, type ReactNode } from 'react';

interface Props extends Omit<InputHTMLAttributes<HTMLInputElement>, 'id'> { label: string; hint?: ReactNode; problem?: string | undefined }

export function Field({ label, hint, problem, type = 'text', ...input }: Props) {
  const id = useId();
  const [shown, setShown] = useState(false);
  const secret = type === 'password';
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="field-row">
        <input id={id} type={secret && shown ? 'text' : type} aria-describedby={`${id}-hint`} aria-invalid={problem ? true : undefined} {...input} />
        {secret && (
          <button type="button" className="quiet" aria-pressed={shown} aria-label={`Show ${label.toLowerCase()}`} onClick={() => setShown(!shown)}>
            {shown ? 'Hide' : 'Show'}
          </button>
        )}
      </div>
      <p id={`${id}-hint`} className={problem ? 'hint hint-bad' : 'hint'}>{problem ?? hint}</p>
    </div>
  );
}
