import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { openLedger, resolveStateDir } from './src/ledger.mjs';
import { createMessagesSender } from './src/messages.mjs';
import { prepareOpenArgs } from './src/open-request.mjs';
import { nextOpenCheck } from './src/open-resume.mjs';
import { createRuntime } from './src/runtime.mjs';
import { startServer } from './src/server.mjs';

const gatewayRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
const GATEWAY_TOKEN = 'gateway-bearer-test-token';
const OPEN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const QUEUED_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const DONE_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const CANCELLING_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function insertJob(db, row) {
  db.prepare(
    'INSERT INTO jobs (id, request_key, command, args_json, status, result_json, error, execution_count, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    row.id,
    row.key,
    row.command,
    row.args,
    row.status,
    row.result,
    row.error ?? null,
    row.executionCount,
    row.at,
    row.at,
  );
  db.prepare(
    'INSERT INTO events (job_id, status, progress, at) VALUES (?, ?, NULL, ?)',
  ).run(row.id, row.status, row.at);
}

if (process.env.QSIRI_RESTART_SEED === '1') {
  const ledger = openLedger(process.env.QSIRI_RESTART_STATE, { maxRunning: 1, maxQueued: 4 });
  const now = Date.now();
  ledger.transaction(() => {
    insertJob(ledger.db, {
      id: OPEN_ID,
      key: 'open-leftover',
      command: 'open.request',
      args: '{"text":"Write a note"}',
      status: 'running',
      result: null,
      executionCount: 1,
      at: now,
    });
    insertJob(ledger.db, {
      id: CANCELLING_ID,
      key: 'weather-leftover',
      command: 'weather.current',
      args: '{"location":"Berlin"}',
      status: 'cancelling',
      result: null,
      executionCount: 1,
      at: now,
    });
    insertJob(ledger.db, {
      id: QUEUED_ID,
      key: 'queued-after-restart',
      command: 'test.ping',
      args: '{}',
      status: 'queued',
      result: null,
      executionCount: 0,
      at: now,
    });
    insertJob(ledger.db, {
      id: DONE_ID,
      key: 'finished-before-restart',
      command: 'test.ping',
      args: '{}',
      status: 'completed',
      result: '{"pong":true}',
      executionCount: 1,
      at: now,
    });
  });
  ledger.close();
  process.exit(0);
}

function seedLedger(stateDir) {
  const env = { ...process.env, QSIRI_RESTART_SEED: '1', QSIRI_RESTART_STATE: stateDir };
  for (const key of Object.keys(env)) {
    if (key.startsWith('NODE_TEST') || key === 'NODE_CHANNEL_FD') delete env[key];
  }
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url)], {
      cwd: gatewayRoot,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ledger seed exited ${code}: ${stderr}`));
    });
  });
}

test('a restart marks a leftover running open request interrupted and runs a queued job once', async () => {
  mkdirSync(path.join(gatewayRoot, '.state'), { recursive: true });
  const parent = mkdtempSync(path.join(gatewayRoot, '.state', 'restart-'));
  const stateDir = resolveStateDir(gatewayRoot, parent);
  const jobDir = path.join(parent, 'jobs', OPEN_ID);
  mkdirSync(jobDir, { recursive: true });
  writeFileSync(path.join(jobDir, 'notes.txt'), 'kept\n');
  const originalFetch = globalThis.fetch;
  let weatherCalls = 0;
  let messageSends = 0;
  let openRuns = 0;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('wttr.in')) {
      weatherCalls += 1;
      throw new Error('recovery called the weather service');
    }
    return originalFetch(url, init);
  };
  const messages = createMessagesSender({
    contact: 'person@example.com',
    invoke() {
      messageSends += 1;
      throw new Error('recovery sent a message');
    },
  });
  const requests = {
    prepare: prepareOpenArgs,
    async run() {
      openRuns += 1;
      return { previewPath: '/tmp/invented-by-recovery' };
    },
  };
  let ledger;
  let runtime;
  let server;
  try {
    await seedLedger(stateDir);
    const before = new DatabaseSync(path.join(stateDir, 'jobs.sqlite'));
    const leftover = before.prepare('SELECT status, execution_count FROM jobs WHERE id = ?').get(OPEN_ID);
    const waiting = before.prepare('SELECT status, execution_count FROM jobs WHERE id = ?').get(QUEUED_ID);
    before.close();
    assert.equal(leftover.status, 'running');
    assert.equal(Number(leftover.execution_count), 1);
    assert.equal(waiting.status, 'queued');
    assert.equal(Number(waiting.execution_count), 0);

    ledger = openLedger(stateDir, { maxRunning: 1, maxQueued: 4 });
    runtime = createRuntime(ledger, { messages, requests });
    server = startServer({ host: '127.0.0.1', port: 0, token: GATEWAY_TOKEN, runtime });
    await new Promise((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;

    const read = await fetch(`${base}/v1/jobs/${OPEN_ID}`, {
      headers: { authorization: `Bearer ${GATEWAY_TOKEN}` },
    });
    const body = await read.json();
    assert.equal(read.status, 200);
    assert.equal(body.job.status, 'interrupted');
    assert.equal(body.job.executionCount, 1);
    assert.equal(body.job.result, null);
    assert.equal(body.job.error, 'Gateway restarted; the job was not run again');
    assert.equal(openRuns, 0);
    assert.equal(readFileSync(path.join(jobDir, 'notes.txt'), 'utf8'), 'kept\n');
    assert.deepEqual(readdirSync(jobDir), ['notes.txt']);

    const decision = nextOpenCheck({
      rememberedJobId: OPEN_ID,
      job: body.job,
      intent: 'check',
    });
    assert.equal(decision.action, 'finished');
    assert.equal(decision.submit, false);
    assert.equal(decision.jobId, OPEN_ID);
    const voice = readFileSync(path.resolve(gatewayRoot, '../ios/QSiri/VoiceSession.swift'), 'utf8');
    const spoken = voice.slice(
      voice.indexOf('private func describeOpen'),
      voice.indexOf('private func describe('),
    );
    assert.match(spoken, /case "interrupted":/);
    assert.match(spoken, /The request was interrupted on the Mac and was not run again\. No file path\./);

    const cancelling = runtime.getJob(CANCELLING_ID);
    assert.equal(cancelling.status, 'interrupted');
    assert.equal(cancelling.executionCount, 1);
    assert.equal(cancelling.result, null);
    assert.equal(cancelling.command, 'weather.current');

    const finished = runtime.getJob(DONE_ID);
    assert.equal(finished.status, 'completed');
    assert.equal(finished.executionCount, 1);
    assert.deepEqual(finished.result, { pong: true });

    let queued;
    for (let attempt = 0; attempt < 80; attempt += 1) {
      queued = runtime.getJob(QUEUED_ID);
      if (queued.status === 'completed') break;
      await delay(20);
    }
    assert.equal(queued.status, 'completed');
    assert.equal(queued.executionCount, 1);
    assert.deepEqual(queued.result, { pong: true });
    const events = runtime.events(0, QUEUED_ID).events.filter((event) => event.status === 'running');
    assert.equal(events.length, 1);
    const openRunning = runtime.events(0, OPEN_ID).events.filter((event) => event.status === 'running');
    assert.equal(openRunning.length, 1);
    assert.equal(openRuns, 0);
    assert.equal(weatherCalls, 0);
    assert.equal(messageSends, 0);
    assert.equal(runtime.getJob(OPEN_ID).executionCount, 1);
    assert.equal(runtime.getJob(OPEN_ID).status, 'interrupted');
  } finally {
    globalThis.fetch = originalFetch;
    if (runtime) runtime.freeze();
    if (server) await new Promise((resolve) => server.close(resolve));
    if (ledger) ledger.close();
    rmSync(parent, { recursive: true, force: true });
  }
});
