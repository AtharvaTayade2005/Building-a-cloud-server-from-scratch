import { expect, test } from 'vitest';
import { ERROR_MESSAGES, STEP_LABELS } from '../../server/src/errors.ts';
import { describeResult, describeTarget } from '../src/actions.ts';
import { CREATE_STAGES, NEXT_STEP } from '../src/messages.ts';

test('the page has advice for every error the server can send, and none for errors that do not exist', () => {
  const fromPage = ['NETWORK']; // made by the page itself when the server can't be reached
  expect(Object.keys(NEXT_STEP).sort()).toEqual([...Object.keys(ERROR_MESSAGES), ...fromPage].sort());
});

test('every creation step belongs to a stage people can see', () => {
  const shown = CREATE_STAGES.flatMap((s) => s.steps as readonly string[]);
  const notStages = ['cleanup', 'stop', 'delete']; // shown as a single line instead
  expect([...shown, ...notStages].sort()).toEqual(Object.keys(STEP_LABELS).sort());
});

test('the activity log shows a VM by name, not by its random ID', () => {
  const entry = { id: 1, at: 0, actor: 'a', action: 'vm.create', targetType: 'vm', target: 'x9', result: 'ok' as const, address: null };
  expect(describeTarget({ ...entry, detail: 'web-server: requested' })).toEqual({ on: 'web-server', note: 'requested' });
  expect(describeTarget({ ...entry, detail: null }).on).toBe('x9');
  expect(describeResult({ ...entry, detail: null }, 'requested')).toBe('Requested');
  expect(describeResult({ ...entry, detail: null }, 'done')).toBe('Done');
});
