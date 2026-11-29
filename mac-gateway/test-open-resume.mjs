import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { openLedger, resolveStateDir } from './src/ledger.mjs';
import { createRuntime } from './src/runtime.mjs';
import { prepareOpenArgs } from './src/open-request.mjs';
import { nextOpenCheck } from './src/open-resume.mjs';
import { startServer } from './src/server.mjs';

const gatewayRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
const GATEWAY_TOKEN = 'gateway-bearer-test-token';

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function abortError() {
  const error = new Error('aborted');
  error.code = 'ABORT';
  return error;
}

function holdingOpenRequest() {
  let calls = 0;
  let markStarted;
  const started = new Promise((resolve) => { markStarted = resolve; });
  let markFinished;
  const gate = new Promise((resolve) => { markFinished = resolve; });
  const requests = {
    prepare: prepareOpenArgs,
    async run(_args, signal) {
      calls += 1;
      markStarted();
      await new Promise((resolve, reject) => {
        if (signal.aborted) {
          reject(abortError());
          return;
        }
        const onAbort = () => reject(abortError());
        signal.addEventListener('abort', onAbort, { once: true });
        gate.then(() => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        });
      });
      return { previewPath: null };
    },
  };
  return {
    requests,
    started,
    finish: () => markFinished(),
    calls: () => calls,
  };
}

function withHarness(requests, run) {
  mkdirSync(path.join(gatewayRoot, '.state'), { recursive: true });
  const parent = mkdtempSync(path.join(gatewayRoot, '.state', 'open-resume-'));
  const stateDir = resolveStateDir(gatewayRoot, parent);
  const ledger = openLedger(stateDir);
  const runtime = createRuntime(ledger, { requests });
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
      return await run({ runtime, base: `http://127.0.0.1:${port}` });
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

async function untilRunning(base, id) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const read = await request(base, 'GET', `/v1/jobs/${id}`);
    if (read.json.job.status === 'running' && read.json.job.executionCount === 1) return read.json.job;
    await delay(20);
  }
  throw new Error('open request did not start once');
}

async function untilTerminal(base, id) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const read = await request(base, 'GET', `/v1/jobs/${id}`);
    if (['completed', 'failed', 'cancelled', 'interrupted'].includes(read.json.job.status)) return read.json.job;
    await delay(20);
  }
  throw new Error('open request did not finish');
}

/**
 * The phone's next check. It posts only when the decision says to, and only with a new key.
 */
async function phoneCheck({ base, rememberedJobId, intent, posts, text = 'Write a note' }) {
  let job = null;
  let found = true;
  if (rememberedJobId) {
    const read = await request(base, 'GET', `/v1/jobs/${rememberedJobId}`);
    if (read.status === 200) job = read.json.job;
    else found = false;
  }
  const decision = nextOpenCheck({ rememberedJobId, job, intent, found });
  if (!decision.submit) return { decision, job, posts };
  const created = await request(base, 'POST', '/v1/commands', {
    key: `live:new-${posts.length + 1}`,
    command: 'open.request',
    args: { text },
  });
  posts.push(created);
  return { decision, job: created.json.job, posts };
}

test('a lost check and a new Start read the running job and are not posted', () => {
  const running = {
    id: 'job-1',
    command: 'open.request',
    status: 'running',
    executionCount: 1,
  };
  for (const intent of ['check', 'start']) {
    const decision = nextOpenCheck({ rememberedJobId: 'job-1', job: null, intent });
    assert.equal(decision.action, 'read');
    assert.equal(decision.submit, false);
    assert.equal(decision.clear, false);
    assert.equal(decision.jobId, 'job-1');
    const seen = nextOpenCheck({ rememberedJobId: 'job-1', job: running, intent });
    assert.equal(seen.action, 'read');
    assert.equal(seen.submit, false);
    assert.equal(seen.clear, false);
    assert.equal(seen.jobId, 'job-1');
  }
  const lostSubmit = nextOpenCheck({ rememberedJobId: 'job-1', job: null, intent: 'submit' });
  assert.equal(lostSubmit.action, 'read');
  assert.equal(lostSubmit.submit, false);
  assert.equal(lostSubmit.jobId, 'job-1');
});

test('a new request while one job is running starts another and leaves the first one', () => {
  const running = {
    id: 'job-1',
    command: 'open.request',
    status: 'running',
    executionCount: 1,
  };
  const decision = nextOpenCheck({ rememberedJobId: 'job-1', job: running, intent: 'submit' });
  assert.equal(decision.action, 'submit-another');
  assert.equal(decision.submit, true);
  assert.equal(decision.clear, false);
  assert.equal(decision.jobId, null);
});

test('a finished open job is not started again, and an idle Start submits nothing', () => {
  const finishedJob = { id: 'job-1', command: 'open.request', status: 'completed', executionCount: 1 };
  const finished = nextOpenCheck({
    rememberedJobId: 'job-1',
    job: finishedJob,
    intent: 'start',
  });
  assert.equal(finished.action, 'finished');
  assert.equal(finished.submit, false);
  assert.equal(finished.clear, true);
  const later = nextOpenCheck({
    rememberedJobId: 'job-1',
    job: finishedJob,
    intent: 'submit',
  });
  assert.equal(later.action, 'submit-new');
  assert.equal(later.submit, true);
  assert.equal(later.clear, true);
  const idle = nextOpenCheck({ rememberedJobId: null, job: null, intent: 'start' });
  assert.equal(idle.action, 'idle');
  assert.equal(idle.submit, false);
  const fresh = nextOpenCheck({ rememberedJobId: '', job: null, intent: 'submit' });
  assert.equal(fresh.action, 'submit');
  assert.equal(fresh.submit, true);
  const other = nextOpenCheck({
    rememberedJobId: 'job-1',
    job: { id: 'job-1', command: 'weather.current', status: 'running', executionCount: 1 },
    intent: 'start',
  });
  assert.equal(other.action, 'ignore');
  assert.equal(other.submit, false);
  assert.equal(other.clear, true);
});

test('the phone reads a running open job after the connection drops and does not run it twice', async () => {
  const holder = holdingOpenRequest();
  await withHarness(holder.requests, async ({ base }) => {
    const posts = [];
    const created = await request(base, 'POST', '/v1/commands', {
      key: 'live:one',
      command: 'open.request',
      args: { text: 'Write a note' },
    });
    posts.push(created);
    assert.equal(created.status, 201);
    const id = created.json.job.id;
    await holder.started;
    const running = await untilRunning(base, id);
    assert.equal(running.executionCount, 1);
    assert.equal(holder.calls(), 1);

    const lost = await phoneCheck({ base, rememberedJobId: id, intent: 'check', posts });
    assert.equal(lost.decision.submit, false);
    assert.equal(lost.decision.jobId, id);
    assert.equal(posts.length, 1);

    const restarted = await phoneCheck({ base, rememberedJobId: id, intent: 'start', posts });
    assert.equal(restarted.decision.action, 'read');
    assert.equal(restarted.decision.submit, false);
    assert.equal(restarted.job.id, id);
    assert.equal(restarted.job.executionCount, 1);
    assert.equal(posts.length, 1);
    assert.equal(holder.calls(), 1);

    const again = await request(base, 'GET', `/v1/jobs/${id}`);
    assert.equal(again.status, 200);
    assert.equal(again.json.job.id, id);
    assert.equal(again.json.job.executionCount, 1);
    assert.equal(again.json.job.status, 'running');
  });
});

test('a second request is posted while the first is still running', async () => {
  const holder = holdingOpenRequest();
  await withHarness(holder.requests, async ({ base }) => {
    const posts = [];
    const created = await request(base, 'POST', '/v1/commands', {
      key: 'live:one',
      command: 'open.request',
      args: { text: 'Write a note' },
    });
    posts.push(created);
    assert.equal(created.status, 201);
    const id = created.json.job.id;
    await holder.started;
    const running = await untilRunning(base, id);
    assert.equal(running.executionCount, 1);
    assert.equal(running.args.text, 'Write a note');

    const second = await phoneCheck({
      base,
      rememberedJobId: id,
      intent: 'submit',
      posts,
      text: 'Write a different note',
    });
    assert.equal(second.decision.action, 'submit-another');
    assert.equal(second.decision.submit, true);
    assert.equal(second.decision.clear, false);
    assert.equal(posts.length, 2);
    assert.equal(posts[1].status, 201);
    assert.equal(posts[1].json.job.args.text, 'Write a different note');
    assert.equal(second.job.id === id, false);
    assert.equal(second.job.command, 'open.request');

    const secondRunning = await untilRunning(base, second.job.id);
    assert.equal(secondRunning.executionCount, 1);
    assert.equal(secondRunning.args.text, 'Write a different note');
    const first = await request(base, 'GET', `/v1/jobs/${id}`);
    assert.equal(first.status, 200);
    assert.equal(first.json.job.status, 'running');
    assert.equal(first.json.job.executionCount, 1);
    assert.equal(first.json.job.args.text, 'Write a note');
    assert.equal(holder.calls(), 2);
  });
});

test('a finished open job stays finished and an idle start does not create one', async () => {
  const holder = holdingOpenRequest();
  await withHarness(holder.requests, async ({ base }) => {
    const posts = [];
    const created = await request(base, 'POST', '/v1/commands', {
      key: 'live:done',
      command: 'open.request',
      args: { text: 'Write a note' },
    });
    const id = created.json.job.id;
    await holder.started;
    holder.finish();
    const done = await untilTerminal(base, id);
    assert.equal(done.status, 'completed');
    assert.equal(done.executionCount, 1);

    const start = await phoneCheck({ base, rememberedJobId: id, intent: 'start', posts });
    assert.equal(start.decision.action, 'finished');
    assert.equal(start.decision.submit, false);
    assert.equal(posts.length, 0);
    const still = await request(base, 'GET', `/v1/jobs/${id}`);
    assert.equal(still.json.job.executionCount, 1);
    assert.equal(holder.calls(), 1);

    const idle = await phoneCheck({ base, rememberedJobId: null, intent: 'start', posts });
    assert.equal(idle.decision.action, 'idle');
    assert.equal(idle.decision.submit, false);
    assert.equal(posts.length, 0);

    const fresh = await phoneCheck({ base, rememberedJobId: null, intent: 'submit', posts, text: 'A different note' });
    assert.equal(fresh.decision.action, 'submit');
    assert.equal(fresh.job.id === id, false);
    assert.equal(fresh.job.command, 'open.request');
    const original = await request(base, 'GET', `/v1/jobs/${id}`);
    assert.equal(original.json.job.executionCount, 1);
    assert.equal(original.json.job.status, 'completed');
  });
});

test('the phone source reads the stored open job and does not submit it again', () => {
  const voice = readFileSync(path.resolve(gatewayRoot, '../ios/QSiri/VoiceSession.swift'), 'utf8');
  const gateway = readFileSync(path.resolve(gatewayRoot, '../ios/QSiri/MacGateway.swift'), 'utf8');

  const adoptStart = voice.indexOf('private func adoptRememberedOpenJobs');
  const adoptEnd = voice.indexOf('private func watchRememberedOpenJob');
  assert.ok(adoptStart > 0 && adoptEnd > adoptStart);
  const adopt = voice.slice(adoptStart, adoptEnd);
  assert.match(adopt, /for id in OpenJobStore\.load\(\)/);
  assert.match(adopt, /readJob\(id:/);
  assert.match(adopt, /OpenJobStore\.remove\(id\)/);
  assert.match(adopt, /it was not started again/);
  assert.equal(adopt.includes('submitOpen'), false);
  assert.equal(adopt.includes('runOpen'), false);
  assert.equal(adopt.includes('/v1/commands'), false);
  assert.equal(adopt.includes('weather.current'), false);
  assert.equal(adopt.includes('messages.send'), false);
  assert.equal(adopt.includes('calendar'), false);

  const dispatchStart = voice.indexOf('private func dispatchOpen');
  const dispatchEnd = voice.indexOf('private func refuseEmptyOpen');
  assert.ok(dispatchStart > 0 && dispatchEnd > dispatchStart);
  const dispatch = voice.slice(dispatchStart, dispatchEnd);
  assert.match(dispatch, /beginOpen\(/);
  assert.equal(dispatch.includes('answerWithSameOpenJob'), false);
  assert.equal(dispatch.includes('readJob'), false);
  assert.equal(dispatch.includes('/v1/commands'), false);
  assert.equal(voice.includes('answerWithSameOpenJob'), false);
  assert.equal(voice.includes('does not start the work again'), false);

  const watchStart = voice.indexOf('private func watchRememberedOpenJob');
  const watchEnd = voice.indexOf('private func sayOpenResult');
  assert.ok(watchStart > 0 && watchEnd > watchStart);
  const watch = voice.slice(watchStart, watchEnd);
  assert.match(watch, /readJob\(id:/);
  assert.equal(watch.includes('submitOpen'), false);
  assert.equal(watch.includes('/v1/commands'), false);

  const resumeStart = gateway.indexOf('if let resumeJobID');
  const resumeEnd = gateway.indexOf('submitOpenKeepingCount');
  assert.ok(resumeStart > 0 && resumeEnd > resumeStart);
  const resume = gateway.slice(resumeStart, resumeEnd);
  assert.match(resume, /readJob\(id: resumeJobID\)/);
  assert.match(resume, /sameJobOnLoss: true/);
  assert.equal(resume.includes('submitOpen'), false);
  assert.equal(resume.includes('/v1/commands'), false);

  const readStart = gateway.indexOf('func readJob(id: String)');
  const readEnd = gateway.indexOf('func runOpen(');
  assert.ok(readStart > 0 && readEnd > readStart);
  const read = gateway.slice(readStart, readEnd);
  assert.match(read, /fetchJob\(id: id\)/);
  assert.equal(read.includes('submitOpen'), false);
  assert.equal(read.includes('/v1/commands'), false);
  assert.match(gateway, /OpenJobStore/);
  assert.match(gateway, /The same request is still open/);
  assert.match(gateway, /qsiri\.open\.job\.id/);
  assert.match(voice, /OpenJobStore\.add/);
  assert.match(voice, /OpenResume\.uncheckedLine/);
});
