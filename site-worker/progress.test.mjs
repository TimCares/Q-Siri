import assert from 'node:assert/strict';
import test from 'node:test';
import { formatProgress, progressFromWorkerEvent } from './progress.mjs';

test('a tool event keeps the status line and omits a percent the worker did not send', () => {
  const update = progressFromWorkerEvent({
    type: 'tool_execution_start',
    toolName: 'write',
    args: { path: 'notes.txt' },
  });
  const text = formatProgress(update);
  assert.deepEqual(JSON.parse(text), { kind: 'progress', line: 'write notes.txt' });
});

test('a percent is kept only when the worker sends that field', () => {
  const update = progressFromWorkerEvent({
    type: 'tool_execution_update',
    toolName: 'write',
    args: { path: 'notes.txt' },
    partialResult: { percent: 40 },
  });
  assert.deepEqual(JSON.parse(formatProgress(update)), {
    kind: 'progress',
    line: 'write notes.txt',
    percent: 40,
  });
});

test('a retry attempt becomes a step and does not become a percent', () => {
  const update = progressFromWorkerEvent({
    type: 'auto_retry_start',
    attempt: 2,
    maxAttempts: 3,
    delayMs: 2000,
    errorMessage: 'overloaded',
  });
  assert.deepEqual(JSON.parse(formatProgress(update)), {
    kind: 'progress',
    line: 'Retrying',
    step: '2/3',
  });
});

test('assistant text that says done is not progress and does not finish anything', () => {
  assert.equal(progressFromWorkerEvent({
    type: 'message_end',
    message: { role: 'assistant', content: 'I am 100% done' },
  }), null);
  assert.equal(progressFromWorkerEvent({ type: 'agent_end', willRetry: false }), null);
  assert.equal(progressFromWorkerEvent({ type: 'agent_settled', aborted: false }), null);
  assert.equal(formatProgress({ line: 'done', percent: 100 }), null);
  assert.equal(formatProgress({ line: 'completed' }), null);
});

test('a worker percent of 100 is recorded as progress text and is not a status of complete', () => {
  const text = formatProgress(progressFromWorkerEvent({
    type: 'tool_execution_update',
    toolName: 'write',
    args: { path: 'notes.txt' },
    partialResult: { percent: 100 },
  }));
  const parsed = JSON.parse(text);
  assert.equal(parsed.percent, 100);
  assert.equal(parsed.line, 'write notes.txt');
  assert.equal(parsed.kind, 'progress');
});
