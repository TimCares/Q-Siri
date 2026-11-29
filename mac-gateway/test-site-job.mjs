import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { openLedger, resolveStateDir } from './src/ledger.mjs';
import { createRuntime } from './src/runtime.mjs';
import { createMessagesSender } from './src/messages.mjs';
import { createOpenRequest, prepareOpenArgs } from './src/open-request.mjs';
import { createJobDir } from '../site-worker/run.mjs';
import { formatProgress } from '../site-worker/progress.mjs';

const gatewayRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)));

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withRuntime(requests, run) {
  mkdirSync(path.join(gatewayRoot, '.state'), { recursive: true });
  const parent = mkdtempSync(path.join(gatewayRoot, '.state', 'open-job-'));
  const stateDir = resolveStateDir(gatewayRoot, parent);
  const ledger = openLedger(stateDir);
  const runtime = createRuntime(ledger, {
    messages: createMessagesSender({ contact: '' }),
    requests,
  });
  return Promise.resolve(run(runtime)).finally(() => {
    runtime.freeze();
    ledger.close();
    rmSync(parent, { recursive: true, force: true });
  });
}

async function until(runtime, id) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const job = runtime.getJob(id);
    if (['completed', 'failed', 'cancelled', 'interrupted'].includes(job.status)) return job;
    await delay(20);
  }
  throw new Error(`job ${id} did not settle`);
}

test('an open request is stored before it runs, runs once, and does not block a ping', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let calls = 0;
  let observed = null;
  const requests = {
    prepare: prepareOpenArgs,
    async run(args, signal, progress, meta) {
      calls += 1;
      observed = meta.jobId;
      progress('started');
      await gate;
      if (signal.aborted) {
        const error = new Error('aborted');
        error.code = 'ABORT';
        throw error;
      }
      return { previewPath: null };
    },
  };
  await withRuntime(requests, async (runtime) => {
    const created = runtime.submit({
      key: 'open-1',
      command: 'open.request',
      args: { text: '  Make a small page  ' },
    });
    assert.equal(created.created, true);
    assert.equal(created.job.result, null);
    assert.ok(created.job.status === 'queued' || created.job.status === 'running');
    for (let attempt = 0; observed == null && attempt < 40; attempt += 1) await delay(10);
    assert.equal(observed, created.job.id);
    assert.equal(runtime.getJob(created.job.id).result, null);

    const ping = runtime.submit({ key: 'ping-while-open', command: 'test.ping', args: {} });
    const pingJob = await until(runtime, ping.job.id);
    assert.equal(pingJob.status, 'completed');
    assert.equal(pingJob.result.pong, true);
    assert.equal(runtime.getJob(created.job.id).status, 'running');

    release();
    const done = await until(runtime, created.job.id);
    assert.equal(done.status, 'completed');
    assert.equal(done.executionCount, 1);
    assert.equal(done.result.previewPath, null);
    assert.equal(calls, 1);

    const replay = runtime.submit({
      key: 'open-1',
      command: 'open.request',
      args: { text: 'Make a small page' },
    });
    assert.equal(replay.created, false);
    assert.equal(replay.job.id, created.job.id);
    assert.equal(replay.job.executionCount, 1);
    assert.equal(calls, 1);
  });
});

test('the preview path is reported only after the file exists in that job folder', async () => {
  const repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'qsiri-open-job-')));
  try {
    const requests = createOpenRequest({
      repoRoot: repo,
      run({ repoRoot, jobId, text }) {
        const { jobDir } = createJobDir(repoRoot, jobId);
        const indexPath = path.join(jobDir, 'index.html');
        writeFileSync(indexPath, `<!DOCTYPE html><title>${text}</title>\n`);
        return { previewPath: realpathSync(indexPath) };
      },
    });
    await withRuntime(requests, async (runtime) => {
      const created = runtime.submit({
        key: 'open-real-1',
        command: 'open.request',
        args: { text: 'Make a small page titled Kelp' },
      });
      assert.equal(created.job.result, null);
      const done = await until(runtime, created.job.id);
      assert.equal(done.status, 'completed');
      assert.equal(done.executionCount, 1);
      const preview = done.result.previewPath;
      assert.equal(path.basename(preview), 'index.html');
      assert.equal(path.relative(path.join(repo, 'jobs', created.job.id), preview), 'index.html');
      assert.equal(existsSync(path.join(repo, 'jobs', 'sites')), false);
      assert.match(readFileSync(preview, 'utf8'), /Kelp/);
      assert.equal(existsSync(path.join(repo, 'ios')), false);
      assert.equal(existsSync(path.join(repo, 'mac-gateway')), false);
      assert.equal(existsSync(path.join(repo, 'experiments')), false);
      assert.equal(existsSync(path.join(repo, 'package.json')), false);
    });
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('a non-page file completes in the job folder without index.html', async () => {
  const repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'qsiri-open-note-')));
  try {
    const requests = createOpenRequest({
      repoRoot: repo,
      run({ repoRoot, jobId, text }) {
        const { jobDir } = createJobDir(repoRoot, jobId);
        const notePath = path.join(jobDir, 'notes.txt');
        writeFileSync(notePath, `${text}\n`);
        return { previewPath: realpathSync(notePath), files: ['notes.txt'] };
      },
    });
    await withRuntime(requests, async (runtime) => {
      const created = runtime.submit({
        key: 'open-note-1',
        command: 'open.request',
        args: { text: 'Write a plain note titled Kelp' },
      });
      const done = await until(runtime, created.job.id);
      assert.equal(done.status, 'completed');
      const preview = done.result.previewPath;
      assert.equal(path.basename(preview), 'notes.txt');
      assert.equal(path.relative(path.join(repo, 'jobs', created.job.id), preview), 'notes.txt');
      assert.equal(existsSync(path.join(repo, 'jobs', created.job.id, 'index.html')), false);
      assert.equal(existsSync(path.join(repo, 'jobs', 'sites')), false);
      assert.match(readFileSync(preview, 'utf8'), /Kelp/);
    });
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('progress stays on the running job and a percent does not finish it', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const requests = {
    prepare: prepareOpenArgs,
    async run(args, signal, progress) {
      progress(formatProgress({ line: 'write notes.txt', percent: 100 }));
      await gate;
      if (signal.aborted) {
        const error = new Error('aborted');
        error.code = 'ABORT';
        throw error;
      }
      return { previewPath: null, files: ['notes.txt'] };
    },
  };
  await withRuntime(requests, async (runtime) => {
    const created = runtime.submit({
      key: 'open-progress',
      command: 'open.request',
      args: { text: 'Write a note' },
    });
    let live = null;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      live = runtime.getJob(created.job.id);
      if (live.progress) break;
      await delay(10);
    }
    const parsed = JSON.parse(live.progress);
    assert.equal(live.status, 'running');
    assert.equal(live.result, null);
    assert.equal(parsed.line, 'write notes.txt');
    assert.equal(parsed.percent, 100);
    assert.equal(parsed.kind, 'progress');
    const events = runtime.events(0, created.job.id).events.filter((event) => event.status === 'progress');
    assert.equal(events.length, 1);
    assert.equal(events[0].progress, live.progress);
    release();
    const done = await until(runtime, created.job.id);
    assert.equal(done.status, 'completed');
    assert.equal(done.result.previewPath, null);
    assert.equal(done.executionCount, 1);
  });
});

test('a status line without a worker step or percent is stored without those fields', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const requests = {
    prepare: prepareOpenArgs,
    async run(args, signal, progress) {
      progress(formatProgress({ line: 'Working' }));
      await gate;
      if (signal.aborted) {
        const error = new Error('aborted');
        error.code = 'ABORT';
        throw error;
      }
      return { previewPath: null };
    },
  };
  await withRuntime(requests, async (runtime) => {
    const created = runtime.submit({
      key: 'open-working',
      command: 'open.request',
      args: { text: 'Look around' },
    });
    let live = null;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      live = runtime.getJob(created.job.id);
      if (live.progress) break;
      await delay(10);
    }
    assert.equal(live.status, 'running');
    assert.deepEqual(JSON.parse(live.progress), { kind: 'progress', line: 'Working' });
    release();
    const done = await until(runtime, created.job.id);
    assert.equal(done.status, 'completed');
  });
});

test('missing words are refused before a job row exists', async () => {
  const requests = {
    prepare: prepareOpenArgs,
    async run() {
      throw new Error('worker started');
    },
  };
  await withRuntime(requests, async (runtime) => {
    assert.throws(
      () => runtime.submit({ key: 'open-empty', command: 'open.request', args: {} }),
      /text/,
    );
    assert.equal(runtime.getJobByKey('open-empty'), null);
  });
});
