import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  CALENDAR_CREATE_SCRIPT,
  canonicalDateTime,
  createCalendar,
  invokeCalendarCreate,
} from './src/calendar.mjs';
import { openLedger, resolveStateDir } from './src/ledger.mjs';
import { createRuntime } from './src/runtime.mjs';

const TITLE = 'Q-Siri confirmed check';
const START = '2026-11-29T16:00';
const END = '2026-11-29T16:15';

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const gatewayRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)));

function withRuntime(calendar, run) {
  mkdirSync(path.join(gatewayRoot, '.state'), { recursive: true });
  const parent = mkdtempSync(path.join(gatewayRoot, '.state', 'calendar-create-'));
  const stateDir = resolveStateDir(gatewayRoot, parent);
  const ledger = openLedger(stateDir);
  const runtime = createRuntime(ledger, { calendar });
  return Promise.resolve(run(runtime)).finally(() => {
    runtime.freeze();
    ledger.close();
    rmSync(parent, { recursive: true, force: true });
  });
}

async function until(runtime, id) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const job = runtime.getJob(id);
    if (['completed', 'failed', 'cancelled', 'interrupted'].includes(job.status)) return job;
    await delay(15);
  }
  throw new Error(`job ${id} did not settle`);
}

function createdResult() {
  return { eventId: 'fixture-event-id', calendar: 'Calendar' };
}

test('a missing yes never calls Calendar and stores no job', async () => {
  let calls = 0;
  const calendar = createCalendar({
    invoke: async () => {
      calls += 1;
      return createdResult();
    },
  });
  assert.equal(calendar.usesCalendarCommand, false);
  assert.throws(
    () => calendar.prepare({ title: TITLE, start: START, end: END, confirmed: false }),
    /Spoken confirmation/,
  );
  await withRuntime(calendar, async (runtime) => {
    assert.throws(
      () => runtime.submit({
        key: 'unconfirmed-1',
        command: 'calendar.create',
        args: { title: TITLE, start: START, end: END, confirmed: false },
      }),
      /Spoken confirmation/,
    );
    assert.throws(
      () => runtime.submit({
        key: 'read-1',
        command: 'calendar.read',
        args: {},
      }),
      /Unknown command/,
    );
    assert.equal(runtime.getJobByKey('unconfirmed-1'), null);
    assert.equal(runtime.getJobByKey('read-1'), null);
    assert.equal(calls, 0);
  });
});

test('the same request key creates one event and a replay does not call Calendar again', async () => {
  const handed = [];
  const calendar = createCalendar({
    invoke: async (prepared, meta) => {
      handed.push({ prepared, meta });
      return createdResult();
    },
  });
  const startCanonical = canonicalDateTime(new Date(START));
  const endCanonical = canonicalDateTime(new Date(END));
  await withRuntime(calendar, async (runtime) => {
    const created = runtime.submit({
      key: 'car18-confirmed-check',
      command: 'calendar.create',
      args: { title: `  ${TITLE}  `, start: START, end: `${END}:00`, confirmed: true },
    });
    assert.equal(created.created, true);
    const job = await until(runtime, created.job.id);
    assert.equal(job.status, 'completed');
    assert.equal(job.executionCount, 1);
    assert.equal(job.result.created, true);
    assert.equal(job.result.eventId, 'fixture-event-id');
    assert.equal(job.result.calendar, 'Calendar');
    assert.equal(job.result.title, TITLE);
    assert.equal(job.result.start, startCanonical);
    assert.equal(job.result.end, endCanonical);
    assert.equal(handed.length, 1);
    assert.equal(handed[0].meta.requestKey, 'car18-confirmed-check');
    assert.equal(handed[0].prepared.title, TITLE);

    const sameInstant = new Date(START).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const replay = runtime.submit({
      key: 'car18-confirmed-check',
      command: 'calendar.create',
      args: { title: TITLE, start: sameInstant, end: endCanonical, confirmed: true },
    });
    assert.equal(replay.created, false);
    assert.equal(replay.job.id, created.job.id);
    assert.equal(replay.job.executionCount, 1);
    assert.equal(handed.length, 1);
  });
});

test('a bad span and a different command on the same key do not create an event', async () => {
  let calls = 0;
  const calendar = createCalendar({
    invoke: async () => {
      calls += 1;
      return createdResult();
    },
  });
  await withRuntime(calendar, async (runtime) => {
    assert.throws(
      () => runtime.submit({
        key: 'span-1',
        command: 'calendar.create',
        args: { title: TITLE, start: START, end: START, confirmed: true },
      }),
      /at least a minute/,
    );
    const created = runtime.submit({
      key: 'once-1',
      command: 'calendar.create',
      args: { title: TITLE, start: START, end: END, confirmed: true },
    });
    await until(runtime, created.job.id);
    assert.throws(
      () => runtime.submit({
        key: 'once-1',
        command: 'calendar.create',
        args: { title: 'Other title', start: START, end: END, confirmed: true },
      }),
      /different command/,
    );
    assert.equal(calls, 1);
  });
});

test('cancel before Calendar starts does not hand off the title', async () => {
  let calls = 0;
  const calendar = createCalendar({
    invoke: async () => {
      calls += 1;
      return createdResult();
    },
  });
  const prepared = calendar.prepare({ title: TITLE, start: START, end: END, confirmed: true });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(() => calendar.create(prepared, controller.signal, { requestKey: 'cancel-1' }), /aborted/);
  assert.equal(calls, 0);
});

test('the published create command keeps the title out of the script', async () => {
  const calls = [];
  const prepared = createCalendar().prepare({ title: TITLE, start: START, end: END, confirmed: true });
  const result = await invokeCalendarCreate(
    prepared,
    { requestKey: 'car18-confirmed-check' },
    (command, args) => {
      calls.push({ command, args });
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => {};
      queueMicrotask(() => {
        child.stdout.emit('data', 'created\nfixture-event-id\nCalendar\n');
        child.emit('close', 0);
      });
      return child;
    },
  );
  assert.equal(result.eventId, 'fixture-event-id');
  assert.equal(result.calendar, 'Calendar');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, 'osascript');
  assert.equal(calls[0].args[0], '-e');
  assert.equal(calls[0].args[1], CALENDAR_CREATE_SCRIPT);
  assert.equal(calls[0].args[2], TITLE);
  assert.equal(CALENDAR_CREATE_SCRIPT.includes(TITLE), false);
  assert.equal(calls[0].args.at(-1), 'car18-confirmed-check');
});
