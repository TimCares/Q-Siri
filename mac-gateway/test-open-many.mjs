import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { openLedger, resolveStateDir } from './src/ledger.mjs';
import { createRuntime } from './src/runtime.mjs';
import { prepareOpenArgs } from './src/open-request.mjs';
import {
  forgetOpenJob,
  nextOpenCheck,
  nextOpenChecks,
  rememberOpenJob,
  spokenOpenResult,
} from './src/open-resume.mjs';
import { startServer } from './src/server.mjs';

const gatewayRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
const GATEWAY_TOKEN = 'gateway-bearer-test-token';
const FIRST = 'Write a note';
const SECOND = 'Make a page';

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function abortError() {
  const error = new Error('aborted');
  error.code = 'ABORT';
  return error;
}

/**
 * One held worker per request text. Each is finished on its own: with a real file, without a file,
 * or with a failure. A stop aborts it. No model runs.
 */
function heldOpenRequests(fileRoot) {
  const held = new Map();
  function entry(text) {
    if (!held.has(text)) {
      let markStarted;
      let settle;
      const started = new Promise((resolve) => { markStarted = resolve; });
      const outcome = new Promise((resolve) => { settle = resolve; });
      held.set(text, { calls: 0, started, markStarted, outcome, settle });
    }
    return held.get(text);
  }
  const requests = {
    prepare: prepareOpenArgs,
    async run(args, signal, progress, meta) {
      const job = entry(args.text);
      job.calls += 1;
      progress(JSON.stringify({ kind: 'progress', line: 'Working', percent: 100 }));
      job.markStarted();
      const how = await new Promise((resolve, reject) => {
        if (signal.aborted) {
          reject(abortError());
          return;
        }
        const onAbort = () => reject(abortError());
        signal.addEventListener('abort', onAbort, { once: true });
        job.outcome.then((value) => {
          signal.removeEventListener('abort', onAbort);
          resolve(value);
        });
      });
      if (how.fail) throw new Error(how.fail);
      if (!how.file) return { previewPath: null };
      const dir = path.join(fileRoot, meta.jobId);
      mkdirSync(dir, { recursive: true });
      const file = path.join(dir, 'notes.txt');
      writeFileSync(file, 'note\n');
      return { previewPath: file };
    },
  };
  return {
    requests,
    started: (text) => entry(text).started,
    finish: (text, how = {}) => entry(text).settle(how),
    calls: (text) => entry(text).calls,
  };
}

function withHarness(makeRequests, run) {
  mkdirSync(path.join(gatewayRoot, '.state'), { recursive: true });
  const parent = mkdtempSync(path.join(gatewayRoot, '.state', 'open-many-'));
  const stateDir = resolveStateDir(gatewayRoot, parent);
  const ledger = openLedger(stateDir, { maxRunning: 2, maxQueued: 4 });
  const held = makeRequests(path.join(parent, 'jobs'));
  const runtime = createRuntime(ledger, { requests: held.requests });
  const server = startServer({ host: '127.0.0.1', port: 0, token: GATEWAY_TOKEN, runtime });
  return new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  }).then(async () => {
    const { port } = server.address();
    try {
      return await run({ held, base: `http://127.0.0.1:${port}` });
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

async function readJob(base, id) {
  const read = await request(base, 'GET', `/v1/jobs/${id}`);
  return read.status === 200 ? read.json.job : undefined;
}

async function until(base, id, done) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const job = await readJob(base, id);
    if (job && done(job)) return job;
    await delay(20);
  }
  throw new Error(`job ${id} did not reach the expected state`);
}

/** The phone after a spoken open_request: one post with a new key, then the new id joins the list. */
async function phoneSubmit({ base, remembered, posts, text }) {
  for (const id of remembered) {
    const decision = nextOpenCheck({ rememberedJobId: id, job: await readJob(base, id), intent: 'submit' });
    assert.equal(decision.clear, false, 'a running job stays remembered when new words come');
  }
  const created = await request(base, 'POST', '/v1/commands', {
    key: `live:call-${posts.length + 1}`,
    command: 'open.request',
    args: { text },
  });
  posts.push(created);
  assert.equal(created.status, 201);
  return { job: created.json.job, remembered: rememberOpenJob(remembered, created.json.job.id) };
}

/** The phone's next read of every job it has. It never posts. */
async function phoneCheck({ base, remembered, lost = false }) {
  const jobs = {};
  for (const id of remembered) jobs[id] = lost ? null : await readJob(base, id);
  return nextOpenChecks({ rememberedJobIds: remembered, jobs, intent: 'check' });
}

/** Says each finished job once and drops it from the list. */
function sayFinished(remembered, result) {
  const said = {};
  let left = remembered;
  for (const check of result.checks) {
    if (check.action !== 'finished') continue;
    said[check.id] = check.said;
    left = forgetOpenJob(left, check.id);
  }
  return { said, remembered: left };
}

test('the phone keeps every running open job and adds a new one without dropping the first', () => {
  let remembered = rememberOpenJob([], 'job-1');
  remembered = rememberOpenJob(remembered, 'job-2');
  assert.deepEqual(remembered, ['job-1', 'job-2']);
  assert.deepEqual(rememberOpenJob(remembered, 'job-1'), ['job-1', 'job-2']);
  assert.deepEqual(forgetOpenJob(remembered, 'job-2'), ['job-1']);

  const running = (id) => ({ id, command: 'open.request', status: 'running', executionCount: 1 });
  const lost = nextOpenChecks({ rememberedJobIds: remembered, jobs: { 'job-1': null, 'job-2': null }, intent: 'check' });
  assert.equal(lost.submit, false);
  assert.deepEqual(lost.checks.map((check) => [check.id, check.action, check.submit]), [
    ['job-1', 'read', false],
    ['job-2', 'read', false],
  ]);
  const seen = nextOpenChecks({
    rememberedJobIds: remembered,
    jobs: { 'job-1': running('job-1'), 'job-2': running('job-2') },
    intent: 'start',
  });
  assert.equal(seen.submit, false);
  assert.equal(seen.checks.every((check) => check.action === 'read' && !check.submit && !check.clear), true);
});

test('each finished status is said as itself, and progress is never a result', () => {
  const job = (status, extra = {}) => ({ id: 'job-1', command: 'open.request', status, executionCount: 1, ...extra });
  assert.equal(
    spokenOpenResult(job('completed', { result: { previewPath: '/tmp/jobs/job-1/notes.txt' } })),
    'The file is on this Mac at /tmp/jobs/job-1/notes.txt. Ran 1 time.',
  );
  assert.equal(spokenOpenResult(job('completed', { result: { previewPath: null } })), 'The request finished without a local file.');
  assert.equal(spokenOpenResult(job('failed', { error: 'worker failed' })), 'The request failed. No file path.');
  assert.equal(spokenOpenResult(job('cancelled')), 'The request was stopped.');
  assert.equal(
    spokenOpenResult(job('interrupted')),
    'The request was interrupted on the Mac and was not run again. No file path.',
  );
  const progress = JSON.stringify({ kind: 'progress', line: 'Wrote the page', percent: 100 });
  assert.equal(spokenOpenResult(job('running', { progress })), null);
  assert.equal(spokenOpenResult(job('failed', { result: { previewPath: '/tmp/x' } })), 'The request failed. No file path.');
});

test('two running jobs are both remembered, the first is not submitted again, and each says its own result', async () => {
  await withHarness(heldOpenRequests, async ({ held, base }) => {
    const posts = [];
    let remembered = [];
    const first = await phoneSubmit({ base, remembered, posts, text: FIRST });
    remembered = first.remembered;
    await held.started(FIRST);
    await until(base, first.job.id, (job) => job.status === 'running');

    const second = await phoneSubmit({ base, remembered, posts, text: SECOND });
    remembered = second.remembered;
    await held.started(SECOND);
    await until(base, second.job.id, (job) => job.status === 'running');
    assert.deepEqual(remembered, [first.job.id, second.job.id]);
    assert.equal(posts.length, 2);
    assert.deepEqual(posts.map((post) => post.json.job.args.text), [FIRST, SECOND]);

    const firstAfter = await readJob(base, first.job.id);
    assert.equal(firstAfter.status, 'running');
    assert.equal(firstAfter.executionCount, 1);
    assert.equal(held.calls(FIRST), 1);

    const lost = await phoneCheck({ base, remembered, lost: true });
    assert.equal(lost.submit, false);
    assert.deepEqual(lost.checks.map((check) => check.jobId), [first.job.id, second.job.id]);
    const restarted = await phoneCheck({ base, remembered });
    assert.equal(restarted.checks.every((check) => check.action === 'read' && !check.submit), true);
    assert.equal(posts.length, 2);

    held.finish(SECOND, { fail: 'worker failed' });
    await until(base, second.job.id, (job) => job.status === 'failed');
    let spoken = sayFinished(remembered, await phoneCheck({ base, remembered }));
    assert.deepEqual(spoken.said, { [second.job.id]: 'The request failed. No file path.' });
    remembered = spoken.remembered;
    assert.deepEqual(remembered, [first.job.id]);

    held.finish(FIRST, { file: true });
    const done = await until(base, first.job.id, (job) => job.status === 'completed');
    assert.equal(existsSync(done.result.previewPath), true);
    assert.equal(readFileSync(done.result.previewPath, 'utf8'), 'note\n');
    spoken = sayFinished(remembered, await phoneCheck({ base, remembered }));
    assert.deepEqual(spoken.said, {
      [first.job.id]: `The file is on this Mac at ${done.result.previewPath}. Ran 1 time.`,
    });
    assert.deepEqual(spoken.remembered, []);

    assert.equal((await readJob(base, first.job.id)).executionCount, 1);
    assert.equal((await readJob(base, second.job.id)).executionCount, 1);
    assert.equal(held.calls(FIRST), 1);
    assert.equal(held.calls(SECOND), 1);
    assert.equal(posts.length, 2);
  });
});

test('a stop and a finish without a file are each said as themselves, not as the last progress line', async () => {
  await withHarness(heldOpenRequests, async ({ held, base }) => {
    const posts = [];
    let remembered = [];
    const first = await phoneSubmit({ base, remembered, posts, text: FIRST });
    remembered = first.remembered;
    await held.started(FIRST);
    const second = await phoneSubmit({ base, remembered, posts, text: SECOND });
    remembered = second.remembered;
    await held.started(SECOND);
    const running = await until(base, first.job.id, (job) => job.status === 'running' && job.progress);
    assert.match(running.progress, /"percent":100/);

    const stop = await request(base, 'POST', `/v1/open-requests/${second.job.id}/cancel`, {});
    assert.equal(stop.status, 200);
    await until(base, second.job.id, (job) => job.status === 'cancelled');
    held.finish(FIRST);
    const done = await until(base, first.job.id, (job) => job.status === 'completed');
    assert.equal(done.result.previewPath, null);

    const spoken = sayFinished(remembered, await phoneCheck({ base, remembered }));
    assert.deepEqual(spoken.said, {
      [first.job.id]: 'The request finished without a local file.',
      [second.job.id]: 'The request was stopped.',
    });
    assert.equal(Object.values(spoken.said).some((line) => line.includes('Working') || line.includes('percent')), false);
    assert.deepEqual(spoken.remembered, []);
    assert.equal((await readJob(base, first.job.id)).executionCount, 1);
    assert.equal((await readJob(base, second.job.id)).executionCount, 1);
    assert.equal(posts.length, 2);
  });
});

test('the phone source keeps every open job, reads them without posting, and says the same lines', () => {
  const voice = readFileSync(path.resolve(gatewayRoot, '../ios/QSiri/VoiceSession.swift'), 'utf8');
  const gateway = readFileSync(path.resolve(gatewayRoot, '../ios/QSiri/MacGateway.swift'), 'utf8');

  const store = gateway.slice(gateway.indexOf('enum OpenJobStore'), gateway.indexOf('enum CurrentWeather'));
  assert.match(store, /stringArray\(forKey: key\)/);
  assert.match(store, /static func add\(/);
  assert.match(store, /static func remove\(/);
  assert.match(store, /qsiri\.open\.job\.id"/);
  assert.equal(store.includes('static func clear'), false);

  assert.match(voice, /private var runningOpenJobIDs: \[String\]/);
  assert.equal(/runningOpenJobID\b/.test(voice), false);

  const begin = voice.slice(voice.indexOf('private func beginOpen'), voice.indexOf('private func sendOpenResponse'));
  assert.ok(begin.length > 0);
  assert.equal(begin.includes('OpenJobStore.remove'), false);
  assert.equal(begin.includes('openWatches'), false);
  assert.equal(begin.includes('runningOpenJobIDs'), false);
  const accepted = voice.slice(voice.indexOf('private func noteOpenAccepted'), voice.indexOf('private func resetOpenJobs'));
  assert.match(accepted, /runningOpenJobIDs\.append\(job\.id\)/);
  assert.match(accepted, /OpenJobStore\.add\(job\.id\)/);

  const say = voice.slice(voice.indexOf('private func sayOpenResult'), voice.indexOf('private func sayPendingOpenResults'));
  assert.match(say, /guard job\.isTerminal/);
  assert.match(say, /describeOpen\(job\)/);
  assert.match(say, /job\.status == "completed", let preview = previewPath\(job\)/);
  assert.match(say, /"id": callID/);
  assert.match(say, /OpenResume\.updatePrefix/);
  assert.equal(say.includes('progress.summary'), false);
  assert.equal(say.includes('/v1/commands'), false);
  assert.equal(say.includes('runOpen'), false);

  const describe = voice.slice(voice.indexOf('private func describeOpen'), voice.indexOf('private func describe('));
  const job = (status, extra = {}) => ({ id: 'j', status, executionCount: 1, ...extra });
  for (const line of [
    spokenOpenResult(job('completed', { result: { previewPath: '' } })),
    spokenOpenResult(job('failed')),
    spokenOpenResult(job('interrupted')),
  ]) {
    assert.ok(describe.includes(`"${line}"`), `describeOpen says: ${line}`);
  }
  assert.match(describe, /"The file is on this Mac at \\\(preview\)\. Ran \\\(job\.executionCount\) time\."/);
  assert.match(describe, /case "cancelled":\s*return OpenStop\.stoppedLine/);
  assert.match(gateway, new RegExp(`stoppedLine = "${spokenOpenResult(job('cancelled'))}"`));

  for (const name of ['weather.current', 'messages.send', 'calendar']) {
    assert.equal(say.includes(name), false);
    assert.equal(begin.includes(name), false);
  }
});
