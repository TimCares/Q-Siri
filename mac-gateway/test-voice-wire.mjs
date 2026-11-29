import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createLiveMinter, liveTokenBody } from './src/live-token.mjs';
import { openLedger, resolveStateDir } from './src/ledger.mjs';
import { createRuntime } from './src/runtime.mjs';
import { startServer } from './src/server.mjs';
import { prepareOpenArgs } from './src/open-request.mjs';
import { formatProgress } from '../site-worker/progress.mjs';

const gatewayRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
const API_KEY = 'fake-gemini-key-must-not-leak';
const GATEWAY_TOKEN = 'gateway-bearer-test-token';

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function request(base, token, method, pathname, body) {
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: body == null ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  if (text) json = JSON.parse(text);
  return { status: response.status, text, json };
}

async function withGateway(mintLiveToken, run, runtimeOptions) {
  mkdirSync(path.join(gatewayRoot, '.state'), { recursive: true });
  const stateParent = mkdtempSync(path.join(gatewayRoot, '.state', 'voice-wire-'));
  const stateDir = resolveStateDir(gatewayRoot, stateParent);
  const ledger = openLedger(stateDir);
  const runtime = createRuntime(ledger, runtimeOptions);
  const server = startServer({
    host: '127.0.0.1',
    port: 0,
    token: GATEWAY_TOKEN,
    runtime,
    mintLiveToken,
  });
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const { port } = server.address();
  try {
    await run({ base: `http://127.0.0.1:${port}`, ledger });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    ledger.close();
    rmSync(stateParent, { recursive: true, force: true });
  }
}

test('live token body matches the short-lived audio credential', () => {
  const body = liveTokenBody('gemini-3.8-live', new Date('2026-11-28T00:00:00Z'));
  assert.equal(body.uses, 1);
  assert.equal(body.newSessionExpireTime, '2026-11-28T00:01:00Z');
  assert.equal(body.expireTime, '2026-11-28T00:10:00Z');
  assert.equal(body.fieldMask, 'model,generationConfig.responseModalities');
  assert.equal(body.bidiGenerateContentSetup.model, 'models/gemini-3.8-live');
  assert.deepEqual(body.bidiGenerateContentSetup.generationConfig, { responseModalities: ['AUDIO'] });
  assert.equal(body.bidiGenerateContentSetup.tools, undefined);
});

test('mint keeps the long-lived key on the Mac and returns only an ephemeral token', async () => {
  const calls = [];
  const minter = createLiveMinter({
    apiKey: API_KEY,
    now: () => new Date('2026-11-28T00:00:00Z'),
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      assert.equal(init.headers['x-goog-api-key'], API_KEY);
      assert.equal(url.includes(API_KEY), false);
      assert.equal(init.body.includes(API_KEY), false);
      return new Response(JSON.stringify({
        name: 'auth_tokens/ephemeral-example',
        secretLeak: API_KEY,
      }), { status: 200 });
    },
  });
  const minted = await minter.mint({ model: 'gemini-3.8-live' });
  assert.equal(minted.token, 'auth_tokens/ephemeral-example');
  assert.equal(JSON.stringify(minted).includes(API_KEY), false);
  assert.equal(calls.length, 1);
  const again = await minter.mint({});
  assert.equal(again.token, 'auth_tokens/ephemeral-example');
  assert.equal(calls.length, 2);
});

test('missing Gemini key does not call Google', async () => {
  let called = false;
  const minter = createLiveMinter({
    apiKey: '   ',
    fetchImpl: async () => {
      called = true;
      return new Response('{}', { status: 200 });
    },
  });
  assert.equal(minter.configured, false);
  await assert.rejects(minter.mint({}), (error) => error.statusCode === 503);
  assert.equal(called, false);
});

test('Google failures do not echo the key or the provider body', async () => {
  const minter = createLiveMinter({
    apiKey: API_KEY,
    fetchImpl: async () => new Response(`denied ${API_KEY}`, { status: 401 }),
  });
  await assert.rejects(minter.mint({}), (error) => {
    assert.equal(error.statusCode, 502);
    assert.match(error.message, /HTTP 401/);
    assert.equal(error.message.includes(API_KEY), false);
    return true;
  });
});

test('authenticated mint and idempotent ping stay separate', async () => {
  const calls = [];
  const minter = createLiveMinter({
    apiKey: API_KEY,
    fetchImpl: async () => {
      calls.push(1);
      return new Response(JSON.stringify({ name: 'auth_tokens/from-gateway' }), { status: 200 });
    },
  });
  await withGateway((body) => minter.mint(body), async ({ base, ledger }) => {
    const anonymous = await fetch(`${base}/v1/live-token`, { method: 'POST', body: '{}' });
    assert.equal(anonymous.status, 401);
    assert.equal(calls.length, 0);

    const minted = await request(base, GATEWAY_TOKEN, 'POST', '/v1/live-token', { model: 'gemini-3.8-live' });
    assert.equal(minted.status, 201);
    assert.equal(minted.json.token, 'auth_tokens/from-gateway');
    assert.equal(minted.text.includes(API_KEY), false);
    assert.equal(ledger.db.prepare('SELECT count(*) AS n FROM jobs').get().n, 0);

    const sleep = await request(base, GATEWAY_TOKEN, 'POST', '/v1/commands', {
      key: 'voice-sleep',
      command: 'test.sleep',
      args: { ms: 1200, steps: 3 },
    });
    assert.equal(sleep.status, 201);
    const started = Date.now();
    const ping = await request(base, GATEWAY_TOKEN, 'POST', '/v1/commands', {
      key: 'live:call-1',
      command: 'test.ping',
      args: {},
    });
    assert.ok(Date.now() - started < 1000, 'ping waited for the slow job');
    assert.equal(ping.status, 201);
    let settledPing = ping.json.job;
    for (let attempt = 0; attempt < 20 && settledPing.status !== 'completed'; attempt += 1) {
      await delay(50);
      const current = await request(base, GATEWAY_TOKEN, 'GET', `/v1/jobs/${ping.json.job.id}`);
      settledPing = current.json.job;
    }
    assert.equal(settledPing.result.pong, true);
    assert.equal(settledPing.executionCount, 1);

    const replay = await request(base, GATEWAY_TOKEN, 'POST', '/v1/commands', {
      key: 'live:call-1',
      command: 'test.ping',
      args: {},
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.json.job.id, ping.json.job.id);
    assert.equal(replay.json.job.executionCount, 1);

    const sleepReplay = await request(base, GATEWAY_TOKEN, 'POST', '/v1/commands', {
      key: 'voice-sleep',
      command: 'test.sleep',
      args: { ms: 1200, steps: 3 },
    });
    assert.equal(sleepReplay.status, 200);
    assert.equal(sleepReplay.json.job.id, sleep.json.job.id);
    assert.equal(sleepReplay.json.job.executionCount, 1);

    let settled = sleepReplay.json.job;
    for (let attempt = 0; attempt < 20 && !['completed', 'failed', 'cancelled'].includes(settled.status); attempt += 1) {
      await delay(150);
      const current = await request(base, GATEWAY_TOKEN, 'GET', `/v1/jobs/${sleep.json.job.id}`);
      settled = current.json.job;
    }
    assert.equal(settled.status, 'completed');
    assert.equal(settled.executionCount, 1);
  });
});

test('voice current_weather call runs weather.current once and replays the same job', async () => {
  const originalFetch = globalThis.fetch;
  const weatherCalls = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('https://wttr.in/')) {
      weatherCalls.push(String(url));
      return new Response(JSON.stringify({
        current_condition: [{
          temp_C: '10',
          temp_F: '51',
          weatherDesc: [{ value: 'Patchy rain nearby' }],
          windspeedKmph: '13',
          humidity: '95',
        }],
      }), { status: 200 });
    }
    return originalFetch(url, init);
  };
  try {
    await withGateway(null, async ({ base }) => {
      const body = { key: 'live:weather-call-1', command: 'weather.current', args: { location: 'Berlin' } };
      const submitted = await request(base, GATEWAY_TOKEN, 'POST', '/v1/commands', body);
      assert.equal(submitted.status, 201);
      let job = submitted.json.job;
      for (let attempt = 0; attempt < 20 && job.status !== 'completed' && job.status !== 'failed'; attempt += 1) {
        await delay(50);
        job = (await request(base, GATEWAY_TOKEN, 'GET', `/v1/jobs/${job.id}`)).json.job;
      }
      assert.equal(job.status, 'completed');
      assert.equal(job.executionCount, 1);
      assert.deepEqual(job.result, {
        location: 'Berlin',
        temperatureC: '10',
        temperatureF: '51',
        condition: 'Patchy rain nearby',
        windKmph: '13',
        humidity: '95',
      });

      const replay = await request(base, GATEWAY_TOKEN, 'POST', '/v1/commands', body);
      assert.equal(replay.status, 200);
      assert.equal(replay.json.job.id, job.id);
      assert.equal(replay.json.job.executionCount, 1);
      assert.deepEqual(weatherCalls, ['https://wttr.in/Berlin?format=j1']);

      const empty = await request(base, GATEWAY_TOKEN, 'POST', '/v1/commands', {
        key: 'live:weather-call-2',
        command: 'weather.current',
        args: { location: '  ' },
      });
      assert.equal(empty.status, 400);
      assert.equal(weatherCalls.length, 1);
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('the phone job poll carries open.request progress while running and the result after exit', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const requests = {
    prepare: prepareOpenArgs,
    async run(args, signal, progress) {
      progress(formatProgress({ line: 'write notes.txt', step: '2/5', percent: 100 }));
      await gate;
      return { previewPath: null, files: ['notes.txt'] };
    },
  };
  await withGateway(null, async ({ base }) => {
    const created = await request(base, GATEWAY_TOKEN, 'POST', '/v1/commands', {
      key: 'live:open-progress',
      command: 'open.request',
      args: { text: 'Write a note' },
    });
    assert.equal(created.status, 201);
    const id = created.json.job.id;
    let live = null;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      live = (await request(base, GATEWAY_TOKEN, 'GET', `/v1/jobs/${id}`)).json.job;
      if (live.progress) break;
      await delay(20);
    }
    assert.equal(live.status, 'running');
    assert.equal(live.result, null);
    assert.deepEqual(JSON.parse(live.progress), {
      kind: 'progress',
      line: 'write notes.txt',
      step: '2/5',
      percent: 100,
    });

    release();
    let done = live;
    for (let attempt = 0; attempt < 40 && done.status === 'running'; attempt += 1) {
      await delay(20);
      done = (await request(base, GATEWAY_TOKEN, 'GET', `/v1/jobs/${id}`)).json.job;
    }
    assert.equal(done.status, 'completed');
    assert.deepEqual(done.result, { previewPath: null, files: ['notes.txt'] });
    assert.equal(done.executionCount, 1);
    // The last line stays on the finished row. The phone reads progress only while the job is running.
    assert.equal(JSON.parse(done.progress).line, 'write notes.txt');
  }, { requests });
});

test('messages stay rejected and an unconfigured mint does not create a job', async () => {
  await withGateway(null, async ({ base, ledger }) => {
    const mint = await request(base, GATEWAY_TOKEN, 'POST', '/v1/live-token', {});
    assert.equal(mint.status, 503);
    const messages = await request(base, GATEWAY_TOKEN, 'POST', '/v1/commands', {
      key: 'live:messages',
      command: 'messages.send',
      args: {},
    });
    assert.equal(messages.status, 400);
    assert.equal(ledger.db.prepare('SELECT count(*) AS n FROM jobs').get().n, 0);
  });
});
