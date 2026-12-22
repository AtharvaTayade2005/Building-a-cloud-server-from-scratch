import { Field } from './Field.tsx';

/** For what cannot be undone: the VM's name has to be typed. */
export function TypedName({ name, value, onChange }: { name: string; value: string; onChange(v: string): void }) {
  return <Field label={`Type ${name} to confirm`} autoComplete="off" autoCapitalize="none" spellCheck={false} value={value} onChange={(e) => onChange(e.target.value)} />;
}
