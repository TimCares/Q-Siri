import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { openLedger, resolveStateDir } from './src/ledger.mjs';
import { createRuntime } from './src/runtime.mjs';
import { createMessagesSender } from './src/messages.mjs';
import { prepareOpenArgs } from './src/open-request.mjs';
import { startServer } from './src/server.mjs';
import { createJobDir } from '../site-worker/run.mjs';

const gatewayRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
const GATEWAY_TOKEN = 'gateway-bearer-test-token';
const UNKNOWN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function abortError() {
  const error = new Error('aborted');
  error.code = 'ABORT';
  return error;
}

function refuseOutside(jobDir, target) {
  const relative = path.relative(realpathSync(jobDir), path.resolve(target));
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    const error = new Error('Outside write was refused');
    error.code = 'EPERM';
    throw error;
  }
}

async function until(runtime, id) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const job = runtime.getJob(id);
    if (['completed', 'failed', 'cancelled', 'interrupted'].includes(job.status)) return job;
    await delay(20);
  }
  throw new Error(`job ${id} did not settle`);
}

function withHarness({ requests, messages } = {}, run) {
  mkdirSync(path.join(gatewayRoot, '.state'), { recursive: true });
  const parent = mkdtempSync(path.join(gatewayRoot, '.state', 'open-cancel-'));
  const stateDir = resolveStateDir(gatewayRoot, parent);
  const ledger = openLedger(stateDir);
  const runtime = createRuntime(ledger, {
    messages: messages ?? createMessagesSender({ contact: '' }),
    requests: requests ?? {
      prepare: prepareOpenArgs,
      async run() {
        return { previewPath: null };
      },
    },
  });
  const server = startServer({
    host: '127.0.0.1',
    port: 0,
    token: GATEWAY_TOKEN,
    runtime,
  });
  return new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  }).then(async () => {
    const { port } = server.address();
    try {
      return await run({
        runtime,
        ledger,
        base: `http://127.0.0.1:${port}`,
      });
    } finally {
      runtime.freeze();
      await new Promise((resolve) => server.close(resolve));
      ledger.close();
      rmSync(parent, { recursive: true, force: true });
    }
  });
}

async function request(base, method, pathname, body) {
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers: {
      authorization: `Bearer ${GATEWAY_TOKEN}`,
      'content-type': 'application/json',
    },
    body: body == null ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, json: text ? JSON.parse(text) : null };
}

function holdingOpenRequest(repo) {
  let calls = 0;
  let release;
  const started = new Promise((resolve) => { release = resolve; });
  const requests = {
    prepare: prepareOpenArgs,
    async run(args, signal, progress, meta) {
      calls += 1;
      const { jobDir } = createJobDir(repo, meta.jobId);
      writeFileSync(path.join(jobDir, 'notes.txt'), 'inside\n');
      const outside = path.join(repo, 'pwned.html');
      assert.throws(() => refuseOutside(jobDir, outside), (error) => error.code === 'EPERM');
      assert.equal(existsSync(outside), false);
      release({ jobDir, outside });
      await new Promise((resolve, reject) => {
        if (signal.aborted) {
          reject(abortError());
          return;
        }
        signal.addEventListener('abort', () => reject(abortError()), { once: true });
      });
    },
  };
  return {
    requests,
    started,
    calls: () => calls,
  };
}

test('a running open request stops once and a second cancel does not start the worker', async () => {
  const repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'qsiri-open-stop-')));
  const holder = holdingOpenRequest(repo);
  try {
    await withHarness({ requests: holder.requests }, async ({ runtime, base }) => {
      const created = runtime.submit({
        key: 'open-stop-1',
        command: 'open.request',
        args: { text: 'Write a note' },
      });
      const placed = await holder.started;
      assert.equal(runtime.getJob(created.job.id).status, 'running');
      assert.equal(existsSync(path.join(placed.jobDir, 'notes.txt')), true);

      const first = await request(base, 'POST', `/v1/open-requests/${created.job.id}/cancel`, {});
      assert.equal(first.status, 200);
      assert.equal(first.json.cancelled, true);
      const second = await request(base, 'POST', `/v1/open-requests/${created.job.id}/cancel`, {});
      assert.equal(second.status, 200);
      const done = await until(runtime, created.job.id);
      assert.equal(done.status, 'cancelled');
      assert.equal(done.result, null);
      assert.equal(done.executionCount, 1);
      assert.equal(holder.calls(), 1);
      assert.equal(existsSync(placed.jobDir), true);
      assert.equal(readFileSync(path.join(placed.jobDir, 'notes.txt'), 'utf8'), 'inside\n');
      assert.equal(existsSync(placed.outside), false);

      const again = await request(base, 'POST', `/v1/open-requests/${created.job.id}/cancel`, {});
      assert.equal(again.status, 200);
      assert.equal(again.json.cancelled, false);
      assert.equal(again.json.job.status, 'cancelled');
      assert.equal(again.json.job.executionCount, 1);
      assert.equal(again.json.job.result, null);
      assert.equal(holder.calls(), 1);
    });
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('cancelling a finished open request leaves that result alone', async () => {
  let calls = 0;
  const requests = {
    prepare: prepareOpenArgs,
    async run() {
      calls += 1;
      return { previewPath: null, files: ['notes.txt'] };
    },
  };
  await withHarness({ requests }, async ({ runtime, base }) => {
    const created = runtime.submit({
      key: 'open-done-1',
      command: 'open.request',
      args: { text: 'Write a note' },
    });
    const done = await until(runtime, created.job.id);
    assert.equal(done.status, 'completed');
    const stopped = await request(base, 'POST', `/v1/open-requests/${created.job.id}/cancel`, {});
    assert.equal(stopped.status, 200);
    assert.equal(stopped.json.cancelled, false);
    assert.equal(stopped.json.job.status, 'completed');
    assert.deepEqual(stopped.json.job.result, { previewPath: null, files: ['notes.txt'] });
    assert.equal(stopped.json.job.executionCount, 1);
    assert.equal(calls, 1);
  });
});

test('an unknown open-request cancel is refused and creates no job', async () => {
  let sends = 0;
  const messages = createMessagesSender({
    contact: 'person@example.com',
    invoke() {
      sends += 1;
      return { accepted: true, service: 'iMessage', receivedByOtherPerson: false };
    },
  });
  await withHarness({ messages }, async ({ runtime, ledger, base }) => {
    const missing = await request(base, 'POST', `/v1/open-requests/${UNKNOWN_ID}/cancel`, {});
    assert.equal(missing.status, 404);
    assert.equal(ledger.db.prepare('SELECT count(*) AS n FROM jobs').get().n, 0);
    assert.equal(runtime.getJob(UNKNOWN_ID), null);
    const smuggled = await request(base, 'POST', `/v1/open-requests/${UNKNOWN_ID}/cancel`, {
      recipient: 'person@example.com',
      text: 'hello',
    });
    assert.equal(smuggled.status, 400);
    assert.equal(ledger.db.prepare('SELECT count(*) AS n FROM jobs').get().n, 0);
    assert.equal(sends, 0);
  });
});

test('stopping an open request does not cancel weather, a message, or a calendar event', async () => {
  const originalFetch = globalThis.fetch;
  let weatherCalls = 0;
  let releaseWeather;
  const weatherGate = new Promise((resolve) => { releaseWeather = resolve; });
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('https://wttr.in/')) {
      weatherCalls += 1;
      await weatherGate;
      return new Response(JSON.stringify({
        current_condition: [{
          temp_C: '10',
          temp_F: '51',
          weatherDesc: [{ value: 'Patchy rain nearby' }],
          windspeedKmph: '13',
          humidity: '95',
        }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return originalFetch(url, init);
  };
  let sends = 0;
  let releaseSend;
  const sendGate = new Promise((resolve) => { releaseSend = resolve; });
  const messages = createMessagesSender({
    contact: 'person@example.com',
    invoke() {
      sends += 1;
      return sendGate.then(() => ({ accepted: true, service: 'iMessage', receivedByOtherPerson: false }));
    },
  });
  try {
    await withHarness({ messages }, async ({ runtime, ledger, base }) => {
      const weather = runtime.submit({
        key: 'weather-keep',
        command: 'weather.current',
        args: { location: 'Berlin' },
      });
      const message = runtime.submit({
        key: 'message-keep',
        command: 'messages.send',
        args: { recipient: 'person@example.com', text: 'Hello', confirmed: true },
      });
      for (let attempt = 0; attempt < 40; attempt += 1) {
        if (runtime.getJob(weather.job.id).status === 'running' && sends === 1) break;
        await delay(10);
      }
      assert.equal(runtime.getJob(weather.job.id).status, 'running');
      assert.equal(sends, 1);

      const calendarId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
      const now = Date.now();
      ledger.db.prepare(
        'INSERT INTO jobs (id, request_key, command, args_json, status, result_json, execution_count, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(
        calendarId,
        'calendar-keep',
        'calendar.create',
        '{"title":"Standup","confirmed":true}',
        'running',
        null,
        1,
        now,
        now,
      );

      for (const id of [weather.job.id, message.job.id, calendarId]) {
        const refused = await request(base, 'POST', `/v1/open-requests/${id}/cancel`, {});
        assert.equal(refused.status, 409);
      }
      assert.equal(runtime.getJob(weather.job.id).status, 'running');
      assert.equal(runtime.getJob(message.job.id).status, 'running');
      assert.equal(runtime.getJob(calendarId).status, 'running');
      assert.equal(runtime.getJob(calendarId).executionCount, 1);
      assert.equal(sends, 1);
      assert.equal(weatherCalls, 1);

      releaseWeather();
      releaseSend();
      const weatherDone = await until(runtime, weather.job.id);
      const messageDone = await until(runtime, message.job.id);
      assert.equal(weatherDone.status, 'completed');
      assert.equal(weatherDone.result.location, 'Berlin');
      assert.equal(weatherDone.executionCount, 1);
      assert.equal(messageDone.status, 'completed');
      assert.equal(messageDone.result.accepted, true);
      assert.equal(messageDone.executionCount, 1);
      assert.equal(sends, 1);
      assert.equal(weatherCalls, 1);
      assert.equal(runtime.getJob(calendarId).status, 'running');
      assert.equal(runtime.getJob(calendarId).result, null);
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('the phone stop copy calls the open-request cancel once and leaves the microphone open', () => {
  const voice = readFileSync(path.resolve(gatewayRoot, '../ios/QSiri/VoiceSession.swift'), 'utf8');
  const gateway = readFileSync(path.resolve(gatewayRoot, '../ios/QSiri/MacGateway.swift'), 'utf8');
  const stopStart = voice.indexOf('private func dispatchStop');
  const stopEnd = voice.indexOf('private func reportOpenProgress');
  assert.ok(stopStart > 0 && stopEnd > stopStart);
  const stopBody = voice.slice(stopStart, stopEnd);
  assert.match(stopBody, /stopOpen\(id:/);
  assert.equal(stopBody.includes('self.stop('), false);
  assert.equal(stopBody.includes('audio.stop'), false);
  assert.equal(stopBody.includes('messages.send'), false);
  assert.equal(stopBody.includes('weather.current'), false);
  assert.equal(stopBody.includes('calendar.create'), false);
  assert.equal(gateway.includes('/v1/open-requests/\\(id)/cancel'), true);
  assert.match(voice, /The request was stopped\./);
  assert.match(voice, /Nothing is running\./);
  assert.match(voice, /Do not say the work finished/);
  assert.match(voice, /do not invent a file/);
  assert.match(voice, /"name": OpenStop\.functionName/);
});
