// A small line graph drawn as SVG. The numbers that matter are also written out, so nothing depends on seeing it.
import { useId } from 'react';
import { rate, when } from '../format.ts';

/**
 * The SVG path of one line. Points are spread evenly across the width, 0 is at the bottom and `max` at the top.
 * A null leaves a gap; a point on its own becomes a dot.
 */
export function linePath(points: (number | null)[], width: number, height: number, max: number): string {
  const step = points.length > 1 ? width / (points.length - 1) : 0;
  const top = max > 0 ? max : 1;
  const round = (n: number) => Math.round(n * 10) / 10;
  return points
    .map((value, i) => {
      if (value === null) return '';
      const at = `${round(i * step)},${round(height - (Math.min(value, top) / top) * height)}`;
      if (points[i - 1] != null) return `L${at}`;
      return points[i + 1] != null ? `M${at}` : `M${at}h0`;
    })
    .join('');
}

const WIDTH = 600;
const HEIGHT = 120;
const percent = (n: number) => `${n.toFixed(n < 10 ? 1 : 0)}%`;

export interface Series { label: string; values: (number | null)[] }

export function LineChart({ title, times, series, unit }: { title: string; times: number[]; series: Series[]; unit: 'percent' | 'rate' }) {
  const titleId = useId();
  const show = unit === 'percent' ? percent : rate;
  const known = series.map((s) => s.values.filter((v): v is number => v !== null));
  const max = unit === 'percent' ? 100 : Math.max(1, ...known.flat());
  const summary = series.map((s, i) => {
    const values = known[i]!;
    return values.length === 0 ? `${s.label}: no data` : `${s.label}: latest ${show(values.at(-1)!)}, highest ${show(Math.max(...values))}`;
  });
  return (
    <figure className="chart" aria-labelledby={titleId}>
      <figcaption id={titleId}>{title}</figcaption>
      <p className="hint">Top of the graph: {show(max)}</p>
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" role="img" aria-label={`${title}. ${summary.join('. ')}.`}>
        {series.map((s) => <path key={s.label} d={linePath(s.values, WIDTH, HEIGHT, max)} vectorEffect="non-scaling-stroke" />)}
      </svg>
      {times.length > 1 && <p className="chart-times hint"><span>{when(times[0]!)}</span><span>{when(times.at(-1)!)}</span></p>}
      <ul>{summary.map((line) => <li key={line}>{line}</li>)}</ul>
    </figure>
  );
}
