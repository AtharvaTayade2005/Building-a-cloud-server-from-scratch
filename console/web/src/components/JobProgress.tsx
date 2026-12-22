import type { Job } from '../../../server/src/api-types.ts';
import { CREATE_STAGES, JOB_LABEL } from '../messages.ts';

export const isActive = (job: Job | null | undefined): job is Job => job?.status === 'queued' || job?.status === 'running';

function stageOf(step: string | null): number {
  const index = CREATE_STAGES.findIndex((s) => (s.steps as readonly string[]).includes(step ?? ''));
  return Math.max(0, index);
}

export function JobProgress({ job }: { job: Job }) {
  const percent = job.percent === null ? null : Math.floor(job.percent);

  if (job.kind !== 'create' || job.step === 'cleanup') {
    return (
      <p className="working" role="status">
        <span className="spinner" aria-hidden="true" />
        {job.step === 'cleanup' ? 'Something went wrong. Removing the unfinished VM…' : `${JOB_LABEL[job.kind]}: ${job.stepLabel}`}
      </p>
    );
  }

  const current = job.status === 'queued' ? 0 : stageOf(job.step);
  const stage = CREATE_STAGES[current]!;
  const line = job.status === 'queued' && job.queuePosition
    ? `Number ${job.queuePosition} in line`
    : percent !== null && current === 1 ? `${stage.label}: ${percent}% done` : stage.label;

  return (
    <section className="track" aria-label="Creation progress">
      <ol>
        {CREATE_STAGES.map((s, i) => (
          <li key={s.label} className={i < current ? 'done' : i === current ? 'now' : ''} aria-current={i === current ? 'step' : undefined}>
            <span className="track-line"><span style={{ width: i < current ? '100%' : i === current ? `${percent ?? 8}%` : 0 }} /></span>
            {s.label}
            {i < current && <span className="sr"> (done)</span>}
          </li>
        ))}
      </ol>
      <p className="track-now" role="status">{line}</p>
      <p className="hint">{stage.about}</p>
    </section>
  );
}
