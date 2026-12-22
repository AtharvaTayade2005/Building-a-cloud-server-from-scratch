import { expect, test } from 'vitest';
import { linePath } from '../src/components/LineChart.tsx';
import { JOB_LABEL } from '../src/messages.ts';

test('a graph line leaves gaps for missing values and shows a lone point as a dot', () => {
  expect(linePath([0, 50, 100], 100, 10, 100)).toBe('M0,10L50,5L100,0');
  expect(linePath([10, 10, null, 10, 10], 4, 10, 10)).toBe('M0,0L1,0M3,0L4,0');
  expect(linePath([null, 5, null], 2, 10, 10)).toBe('M1,5h0');
  expect(linePath([null, null], 10, 10, 10)).toBe('');
  expect(linePath([], 10, 10, 10)).toBe('');
});

test('a graph of only zeros stays on the bottom line', () => {
  expect(linePath([0, 0], 10, 10, 0)).toBe('M0,10L10,10');
});

test('every kind of job has words for it', () => {
  const kinds = ['create', 'start', 'stop', 'delete', 'reboot', 'reset', 'pause', 'resume', 'change_size', 'start_at_boot',
    'disk_add', 'disk_grow', 'disk_remove', 'snapshot_create', 'snapshot_delete', 'rollback', 'firewall', 'backup_create', 'backup_delete', 'restore'];
  expect(Object.keys(JOB_LABEL).sort()).toEqual(kinds.sort());
});
