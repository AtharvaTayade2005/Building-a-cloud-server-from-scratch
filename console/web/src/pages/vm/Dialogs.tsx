// The questions asked before something is done to a VM.
import { useEffect, useState } from 'react';
import type { SizeId, SizeOption, Vm } from '../../../../server/src/api-types.ts';
import { api, ApiError } from '../../api.ts';
import { ErrorAlert } from '../../components/Alert.tsx';
import { ConfirmDialog } from '../../components/ConfirmDialog.tsx';
import { Loading } from '../../components/Loading.tsx';
import { SIZE_NAME, specs } from '../../format.ts';

interface Props { vm: Vm; onClose(): void; act(action: () => Promise<Vm>): Promise<void> }

export function ChangeSizeDialog({ vm, onClose, act }: Props) {
  const [sizes, setSizes] = useState<SizeOption[]>();
  const [error, setError] = useState<ApiError | null>(null);
  const [size, setSize] = useState<SizeId>(vm.size);

  useEffect(() => {
    api.options().then((o) => setSizes(o.sizes), (e: unknown) => {
      if (!(e instanceof ApiError)) throw e;
      setError(e);
    });
  }, []);

  return (
    <ConfirmDialog title={`Change the size of ${vm.name}`} confirmLabel="Change size" disabled={!sizes} onClose={onClose} onConfirm={() => act(() => api.changeSize(vm.id, size))}>
      <ErrorAlert error={error} />
      {!sizes && !error && <Loading />}
      {sizes && (
        <fieldset className="choices">
          <legend>Processors and memory change. The disk stays as it is.</legend>
          {sizes.map((s) => (
            <label key={s.id} className="choice">
              <input type="radio" name="size" checked={s.id === size} onChange={() => setSize(s.id)} />
              <span><strong>{SIZE_NAME[s.id]}</strong> {specs({ ...s, diskGb: vm.diskGb })}</span>
            </label>
          ))}
        </fieldset>
      )}
    </ConfirmDialog>
  );
}

export function StartAtBootDialog({ vm, onClose, act }: Props) {
  const on = !vm.startAtBoot;
  return (
    <ConfirmDialog title={`Turn start at boot ${on ? 'on' : 'off'} for ${vm.name}?`} confirmLabel={on ? 'Turn on' : 'Turn off'} onClose={onClose}
      onConfirm={() => act(() => api.startAtBoot(vm.id, on))}>
      <p>{on ? 'The VM will start by itself when the server it is on is switched on.' : 'The VM will stay off after its server is restarted, until someone starts it.'}</p>
    </ConfirmDialog>
  );
}
