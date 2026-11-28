import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { openLedger, resolveStateDir } from './src/ledger.mjs';
import { createRuntime } from './src/runtime.mjs';
import { createMessagesSender } from './src/messages.mjs';
import { createSiteBuilder, prepareSiteArgs } from './src/site-job.mjs';
import { buildSite } from '../site-worker/run.mjs';

const gatewayRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)));

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withRuntime(sites, run) {
  mkdirSync(path.join(gatewayRoot, '.state'), { recursive: true });
  const parent = mkdtempSync(path.join(gatewayRoot, '.state', 'site-job-'));
  const stateDir = resolveStateDir(gatewayRoot, parent);
  const ledger = openLedger(stateDir);
  const runtime = createRuntime(ledger, {
    messages: createMessagesSender({ contact: '' }),
    sites,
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

test('a site job is stored before it runs, runs once, and does not block a ping', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let calls = 0;
  let observed = null;
  const sites = {
    prepare: prepareSiteArgs,
    async run(args, signal, progress, meta) {
      calls += 1;
      observed = meta.jobId;
      progress('writing');
      await gate;
      if (signal.aborted) {
        const error = new Error('aborted');
        error.code = 'ABORT';
        throw error;
      }
      return { previewPath: null };
    },
  };
  await withRuntime(sites, async (runtime) => {
    const created = runtime.submit({
      key: 'site-1',
      command: 'site.build',
      args: { title: '  Harbor notes  ' },
    });
    assert.equal(created.created, true);
    assert.equal(created.job.result, null);
    assert.ok(created.job.status === 'queued' || created.job.status === 'running');
    for (let attempt = 0; observed == null && attempt < 40; attempt += 1) await delay(10);
    assert.equal(observed, created.job.id);
    assert.equal(runtime.getJob(created.job.id).result, null);

    const ping = runtime.submit({ key: 'ping-while-site', command: 'test.ping', args: {} });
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
      key: 'site-1',
      command: 'site.build',
      args: { title: 'Harbor notes' },
    });
    assert.equal(replay.created, false);
    assert.equal(replay.job.id, created.job.id);
    assert.equal(replay.job.executionCount, 1);
    assert.equal(calls, 1);
  });
});

test('the preview path is reported only after the files exist in that job folder', async () => {
  const repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'qsiri-site-job-')));
  try {
    const sites = createSiteBuilder({ repoRoot: repo, build: buildSite });
    await withRuntime(sites, async (runtime) => {
      const created = runtime.submit({
        key: 'site-real-1',
        command: 'site.build',
        args: { title: 'Kelp' },
      });
      assert.equal(created.job.result, null);
      const done = await until(runtime, created.job.id);
      assert.equal(done.status, 'completed');
      assert.equal(done.executionCount, 1);
      const preview = done.result.previewPath;
      assert.equal(path.basename(preview), 'index.html');
      assert.equal(path.relative(path.join(repo, 'jobs', 'sites', created.job.id), preview), 'index.html');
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

test('a missing title is refused before a job row exists', async () => {
  const sites = {
    prepare: prepareSiteArgs,
    async run() {
      throw new Error('worker started');
    },
  };
  await withRuntime(sites, async (runtime) => {
    assert.throws(
      () => runtime.submit({ key: 'site-empty', command: 'site.build', args: {} }),
      /title/,
    );
    assert.equal(runtime.getJobByKey('site-empty'), null);
  });
});
