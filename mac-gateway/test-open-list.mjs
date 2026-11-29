import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { openLedger, resolveStateDir } from './src/ledger.mjs';
import { createRuntime } from './src/runtime.mjs';
import { prepareOpenArgs } from './src/open-request.mjs';
import { currentOpenStatus, spokenOpenResult } from './src/open-resume.mjs';
import { startServer } from './src/server.mjs';

const gatewayRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
const GATEWAY_TOKEN = 'gateway-bearer-test-token';

function abortError() {
  const error = new Error('aborted');
  error.code = 'ABORT';
  return error;
}

function heldRequests(release) {
  return {
    prepare: prepareOpenArgs,
    async run(_args, signal) {
      await new Promise((resolve, reject) => {
        if (signal.aborted) {
          reject(abortError());
          return;
        }
        const done = () => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        };
        const onAbort = () => {
          release.listeners = release.listeners.filter((fn) => fn !== done);
          reject(abortError());
        };
        release.listeners.push(done);
        signal.addEventListener('abort', onAbort, { once: true });
      });
      return { previewPath: null };
    },
  };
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

test('a current open request keeps a short status and does not turn progress or a path into a result', () => {
  const progress = JSON.stringify({ kind: 'progress', line: 'write notes.txt', percent: 100 });
  const running = currentOpenStatus({
    id: 'job-1',
    command: 'open.request',
    status: 'running',
    args: { text: 'Measure the CPU and write the number down' },
    progress,
    createdAt: 1,
  });
  assert.equal(running.summary, 'Measure the CPU and write the number down is running: write notes.txt');
  assert.equal(running.summary.includes('/'), false);
  assert.equal(spokenOpenResult({
    id: 'job-1',
    status: 'running',
    executionCount: 1,
    progress,
  }), null);
  assert.equal(currentOpenStatus({
    id: 'job-2',
    command: 'open.request',
    status: 'completed',
    args: { text: 'Measure the CPU' },
    result: { previewPath: '/tmp/jobs/job-2/notes.txt' },
  }), null);
  assert.equal(currentOpenStatus({
    id: 'job-3',
    command: 'weather.current',
    status: 'running',
    args: { location: 'Berlin' },
  }), null);
  const finished = spokenOpenResult({
    status: 'completed',
    executionCount: 1,
    result: { previewPath: null, outcome: 'The CPU is at 12 percent.' },
  });
  assert.equal(finished, 'The request finished without a local file. The CPU is at 12 percent.');
  assert.equal(finished.includes('/'), false);
});

test('the voice can list every current open request, including one started earlier, and not a ping', async () => {
  mkdirSync(path.join(gatewayRoot, '.state'), { recursive: true });
  const parent = mkdtempSync(path.join(gatewayRoot, '.state', 'open-list-'));
  const stateDir = resolveStateDir(gatewayRoot, parent);
  const release = { listeners: [] };
  const ledger = openLedger(stateDir, { maxRunning: 2, maxQueued: 4 });
  const runtime = createRuntime(ledger, { requests: heldRequests(release) });
  const server = startServer({ host: '127.0.0.1', port: 0, token: GATEWAY_TOKEN, runtime });
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const earlier = await request(base, 'POST', '/v1/commands', {
      key: 'open-earlier',
      command: 'open.request',
      args: { text: 'Measure the CPU' },
    });
    const later = await request(base, 'POST', '/v1/commands', {
      key: 'open-later',
      command: 'open.request',
      args: { text: 'Make a page' },
    });
    const ping = await request(base, 'POST', '/v1/commands', {
      key: 'ping-1',
      command: 'test.ping',
      args: {},
    });
    assert.equal(earlier.status, 201);
    assert.equal(later.status, 201);
    assert.equal(ping.status, 201);
    const startedEarlier = Date.now() - (6 * 60 * 60 * 1000);
    ledger.db.prepare('UPDATE jobs SET created_at = ? WHERE id = ?').run(startedEarlier, earlier.json.job.id);
    const listed = await request(base, 'GET', '/v1/open-requests');
    assert.equal(listed.status, 200);
    assert.deepEqual(listed.json.requests.map((row) => row.summary), [
      'Measure the CPU is running',
      'Make a page is running',
    ]);
    assert.equal(listed.json.requests[0].id, earlier.json.job.id);
    assert.equal(listed.json.requests[0].createdAt, startedEarlier);
    assert.equal(JSON.stringify(listed.json).includes('pong'), false);
    assert.equal(JSON.stringify(listed.json).includes('previewPath'), false);
  } finally {
    for (const done of release.listeners) done();
    runtime.freeze();
    await new Promise((resolve) => server.close(resolve));
    ledger.close();
    rmSync(parent, { recursive: true, force: true });
  }
});

test('the phone source asks the Mac for current open requests and says a finished outcome', () => {
  const voice = readFileSync(path.resolve(gatewayRoot, '../ios/QSiri/VoiceSession.swift'), 'utf8');
  const gateway = readFileSync(path.resolve(gatewayRoot, '../ios/QSiri/MacGateway.swift'), 'utf8');
  assert.match(voice, /list_open_requests/);
  assert.match(voice, /including requests from earlier in the day/);
  assert.match(voice, /A progress line is not a result/);
  assert.match(gateway, /\/v1\/open-requests/);
  const say = voice.slice(voice.indexOf('private func sayOpenResult'), voice.indexOf('private func sayPendingOpenResults'));
  assert.match(say, /OpenJobStore\.remove\(job\.id\)/);
  assert.match(say, /"scheduling": "INTERRUPT"/);
  assert.equal(say.includes('progress.summary'), false);
});
