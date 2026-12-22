import { useEffect } from 'react';
import { api } from '../../api.ts';
import { ActivityList } from '../../components/ActivityList.tsx';
import { ErrorAlert } from '../../components/Alert.tsx';
import { Loading } from '../../components/Loading.tsx';
import { usePolling } from '../../usePolling.ts';

export function History({ id, busy }: { id: string; busy: boolean }) {
  const { data, error, reload } = usePolling(() => api.vmActivity(id), () => busy, id);
  // Show the outcome as soon as a job ends.
  useEffect(() => void reload(), [busy, reload]);
  return (
    <section aria-labelledby="activity-title">
      <h2 id="activity-title">Activity</h2>
      <ErrorAlert error={error} />
      {data ? <ActivityList items={data.items} /> : !error && <Loading />}
    </section>
  );
}
