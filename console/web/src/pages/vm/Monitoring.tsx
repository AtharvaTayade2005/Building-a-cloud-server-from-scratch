import { useState } from 'react';
import type { MetricRange, Vm } from '../../../../server/src/api-types.ts';
import { api } from '../../api.ts';
import { ErrorAlert } from '../../components/Alert.tsx';
import { LineChart } from '../../components/LineChart.tsx';
import { Loading } from '../../components/Loading.tsx';
import { usePolling } from '../../usePolling.ts';

const RANGES: Record<MetricRange, string> = { hour: 'Last hour', day: 'Last day', week: 'Last week', month: 'Last month' };

export function Monitoring({ vm }: { vm: Vm }) {
  const [range, setRange] = useState<MetricRange>('hour');
  const { data, error } = usePolling(() => api.metrics(vm.id, range), undefined, `${vm.id}:${range}`);
  const points = data?.items ?? [];
  const times = points.map((p) => p.at);
  const line = (label: string, key: 'cpuPercent' | 'memoryPercent' | 'netIn' | 'netOut' | 'diskRead' | 'diskWrite') => ({
    label, values: points.map((p) => p[key]),
  });
  return (
    <section aria-labelledby="monitoring-title">
      <h2 id="monitoring-title">Monitoring</h2>
      <label>
        Show{' '}
        <select value={range} onChange={(e) => setRange(e.target.value as MetricRange)}>
          {Object.entries(RANGES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <ErrorAlert error={error} />
      {!data && !error && <Loading />}
      {data && (
        <>
          <div className="charts">
            <LineChart title="Processor" unit="percent" times={times} series={[line('Used', 'cpuPercent')]} />
            <LineChart title="Memory" unit="percent" times={times} series={[line('Used', 'memoryPercent')]} />
            <LineChart title="Network" unit="rate" times={times} series={[line('In', 'netIn'), line('Out', 'netOut')]} />
            <LineChart title="Disk" unit="rate" times={times} series={[line('Read', 'diskRead'), line('Write', 'diskWrite')]} />
          </div>
          <p className="hint">The graphs start when this VM was made, so a new VM has little to show at first. A gap means there is no reading for that time, for example because the VM was off.</p>
        </>
      )}
    </section>
  );
}
