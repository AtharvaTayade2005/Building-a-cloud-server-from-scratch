import type { ReactNode } from 'react';
import type { ErrorInfo } from '../../../server/src/api-types.ts';
import { ApiError } from '../api.ts';
import { nextStep } from '../messages.ts';

export function Alert({ kind = 'info', title, children }: { kind?: 'info' | 'warn' | 'bad' | 'good'; title: string; children?: ReactNode }) {
  return (
    <div className={`alert alert-${kind}`} role={kind === 'bad' ? 'alert' : 'status'}>
      <strong>{title}</strong>
      {children}
    </div>
  );
}

/** What happened, what to do next, and Proxmox's own words for whoever has to fix it. */
export function ErrorAlert({ error }: { error: ApiError | ErrorInfo | null }) {
  if (!error) return null;
  const info = error instanceof ApiError ? error.info : error;
  return (
    <Alert kind="bad" title={info.message}>
      <p>{nextStep(info.code)}</p>
      {info.detail && (
        <details>
          <summary>Technical details</summary>
          <code>{info.detail}</code>
        </details>
      )}
    </Alert>
  );
}
