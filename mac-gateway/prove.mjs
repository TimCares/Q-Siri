import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { assertBindAllowed } from './src/bind.mjs';

const gatewayRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
const cliPath = path.join(gatewayRoot, 'src', 'cli.mjs');
const stateDir = path.join(gatewayRoot, '.state', 'proof');
const evidencePath = path.join(gatewayRoot, 'evidence', 'local-proof.json');
const token = randomBytes(24).toString('hex');
const outsideDir = `/tmp/qsiri-car6-state-escape-${process.pid}`;

const evidence = {
  status: 'failed',
  finishedAt: null,
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  client: 'loopback HTTP stand-in for the phone',
  phoneOnTailscale: 'untested',
  tailscale: 'not_checked',
  scenarios: {},
};

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function assertClean(text, label) {
  if (typeof text === 'string' && text.includes(token)) {
    throw new Error(`token appeared in ${label}`);
  }
}

function tailscaleInstalled() {
  const candidates = [
    '/opt/homebrew/bin/tailscale',
    '/usr/local/bin/tailscale',
    '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
  ];
  return candidates.some((candidate) => existsSync(candidate));
}

function portClosed(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' });
    const finish = (closed) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(closed);
    };
    socket.once('connect', () => finish(false));
    socket.once('error', () => finish(true));
  });
}

function runCli(env, { timeoutMs = 4000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cliPath], {
      cwd: gatewayRoot,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

function baseEnv(extra) {
  return {
    PATH: process.env.PATH || '',
    TMPDIR: process.env.TMPDIR || '/tmp',
    QSIRI_GATEWAY_TOKEN: token,
    QSIRI_GATEWAY_HOST: '127.0.0.1',
    QSIRI_GATEWAY_PORT: '0',
    QSIRI_GATEWAY_STATE_DIR: stateDir,
    ...extra,
  };
}

function startGateway() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cliPath], {
      cwd: gatewayRoot,
      env: baseEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      reject(new Error(`gateway did not become ready\n${stderr}`));
    }, 5000);
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      if (settled) return;
      const line = stdout.split('\n').find((entry) => entry.includes('"ready":true'));
      if (!line) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        child,
        info: JSON.parse(line),
        output: () => stdout + stderr,
      });
    });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('exit', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`gateway exited ${code} before ready\n${stderr}`));
    });
  });
}

function exited(child, timeoutMs = 3000) {
  if (child.exitCode != null || child.signalCode != null) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('gateway did not exit')), timeoutMs);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function stop(child) {
  if (child.exitCode != null || child.signalCode != null) return;
  child.kill('SIGTERM');
  try {
    await exited(child, 2000);
  } catch {
    child.kill('SIGKILL');
    await exited(child, 2000);
  }
}

async function request(base, method, requestPath, body, { useToken = true, auth = token } = {}) {
  const headers = {};
  if (useToken) headers.authorization = `Bearer ${auth}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${base}${requestPath}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
  });
  const raw = await response.text();
  assertClean(raw, `response ${method} ${requestPath}`);
  let json = null;
  if (raw) json = JSON.parse(raw);
  return { status: response.status, json, raw };
}

async function untilJob(base, id, predicate, timeoutMs = 8000) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    last = await request(base, 'GET', `/v1/jobs/${id}`);
    if (last.status === 200 && predicate(last.json.job)) return last.json.job;
    await delay(20);
  }
  throw new Error(`timed out waiting for job ${id}: ${JSON.stringify(last?.json)}`);
}

function readJobRow(key) {
  const db = new DatabaseSync(path.join(stateDir, 'jobs.sqlite'));
  try {
    return db.prepare(
      'SELECT id, status, execution_count, result_json, error FROM jobs WHERE request_key = ?',
    ).get(key);
  } finally {
    db.close();
  }
}

async function main() {
  evidence.tailscale = tailscaleInstalled() ? 'installed_not_used' : 'not_installed';
  rmSync(stateDir, { recursive: true, force: true });
  rmSync(outsideDir, { recursive: true, force: true });

  assertBindAllowed('127.0.0.1', false);
  assertBindAllowed('100.64.1.5', true);
  let refused = false;
  try {
    assertBindAllowed('100.64.1.5', false);
  } catch {
    refused = true;
  }
  assert(refused, 'specific non-loopback address was accepted without the remote flag');

  const unbound = await runCli(baseEnv({
    QSIRI_GATEWAY_HOST: '0.0.0.0',
    QSIRI_GATEWAY_PORT: '18787',
  }));
  assertClean(unbound.stderr, 'unspecified-bind stderr');
  assert(unbound.code === 1, 'all-interface bind should exit');
  assert(unbound.stderr.includes('all interfaces'), 'all-interface bind did not explain the refusal');
  assert(await portClosed(18787), 'all-interface bind stayed up');

  const remote = await runCli(baseEnv({
    QSIRI_GATEWAY_HOST: '100.64.1.5',
    QSIRI_GATEWAY_PORT: '18788',
  }));
  assertClean(remote.stderr, 'remote-bind stderr');
  assert(remote.code === 1, 'tailscale address bind should exit without the remote flag');
  assert(remote.stderr.includes('non-loopback'), 'remote bind did not explain the refusal');
  assert(await portClosed(18788), 'remote bind stayed up');

  const escaped = await runCli(baseEnv({ QSIRI_GATEWAY_STATE_DIR: outsideDir }));
  assertClean(escaped.stderr, 'state-dir stderr');
  assert(escaped.code === 1, 'state directory outside mac-gateway should exit');
  assert(escaped.stderr.includes('inside mac-gateway'), 'state directory refusal was not explained');
  assert(!existsSync(outsideDir), 'outside state directory was created');
  evidence.scenarios.bindAndStateGuards = true;

  const gateway = await startGateway();
  const base = `http://${gateway.info.host}:${gateway.info.port}`;
  assert(gateway.info.maxRunning === 2 && gateway.info.maxQueued === 4, 'unexpected queue limits');
  evidence.limits = { maxRunning: gateway.info.maxRunning, maxQueued: gateway.info.maxQueued };

  try {
    const missing = await request(base, 'GET', '/v1/health', undefined, { useToken: false });
    const wrong = await request(base, 'GET', '/v1/health', undefined, { auth: 'not-the-token-value' });
    const health = await request(base, 'GET', '/v1/health');
    assert(missing.status === 401 && missing.json.error === 'unauthorized', 'missing token was accepted');
    assert(wrong.status === 401, 'wrong token was accepted');
    assert(!Object.hasOwn(missing.json, 'running'), 'unauthorized health leaked job counts');
    assert(health.status === 200 && health.json.ok === true, 'authenticated health failed');
    evidence.scenarios.authRejected = true;

    const badJson = await fetch(`${base}/v1/commands`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: '{',
    });
    assert(badJson.status === 400, 'invalid JSON was accepted');
    const badSleep = await request(base, 'POST', '/v1/commands', { key: 'bad-sleep', command: 'test.sleep', args: { ms: 1 } });
    assert(badSleep.status === 400, 'invalid sleep was accepted');
    const unknown = await request(base, 'POST', '/v1/commands', { key: 'shell-1', command: 'shell', args: {} });
    assert(unknown.status === 400, 'unknown command was accepted');
    const messages = await request(base, 'POST', '/v1/commands', {
      key: 'msg-1',
      command: 'messages.send',
      args: {
        recipient: 'Luca',
        text: 'Hey Luca, how are you doing today?',
        confirmed: false,
      },
    });
    const messagesLookup = await request(base, 'GET', '/v1/jobs?requestKey=msg-1');
    assert(messages.status === 400 && messages.json.error.includes('confirmation'), 'unconfirmed draft was not refused');
    assert(messagesLookup.status === 404, 'rejected messages command created a job');
    evidence.scenarios.messagesCommandRejected = true;

    const calendar = await request(base, 'POST', '/v1/commands', {
      key: 'cal-unconfirmed',
      command: 'calendar.create',
      args: {
        title: 'not created',
        start: '2026-11-29T16:00',
        end: '2026-11-29T16:15',
        confirmed: false,
      },
    });
    const calendarLookup = await request(base, 'GET', '/v1/jobs?requestKey=cal-unconfirmed');
    assert(calendar.status === 400 && calendar.json.error.includes('confirmation'), 'unconfirmed calendar create was accepted');
    assert(calendarLookup.status === 404, 'rejected calendar command created a job');
    evidence.scenarios.calendarCreateRequiresConfirmation = true;

    assert(gateway.info.notesCommand === true, 'notes command was not loaded');
    assert(gateway.info.remindersCommand === true, 'reminders command was not loaded');
    assert(gateway.info.mailCommand === true, 'mail command was not loaded');
    const unconfirmed = [
      ['note-unconfirmed', 'notes.create', { title: 'not created', text: 'leave this unwritten' }],
      ['reminder-unconfirmed', 'reminders.create', { title: 'not created' }],
      ['reminder-time-unconfirmed', 'reminders.create', { title: 'not created', when: '2026-11-29T16:00' }],
      ['mail-unconfirmed', 'mail.send', { recipient: 'Luca Meier', subject: 'not sent', text: 'leave this unsent' }],
    ];
    for (const [key, command, args] of unconfirmed) {
      const refused = await request(base, 'POST', '/v1/commands', { key, command, args: { ...args, confirmed: false } });
      const lookup = await request(base, 'GET', `/v1/jobs?requestKey=${encodeURIComponent(key)}`);
      assert(refused.status === 400 && refused.json.error.includes('confirmation'), `${command} without a yes was accepted`);
      assert(lookup.status === 404, `${command} without a yes created a job`);
    }
    evidence.scenarios.notesMailRemindersRequireConfirmation = true;

    const created = await request(base, 'POST', '/v1/commands', { key: 'ping-1', command: 'test.ping', args: {} });
    assert(created.status === 201, 'first ping was not created');
    const ping = await untilJob(base, created.json.job.id, (job) => job.status === 'completed');
    assert(ping.result?.pong === true && ping.executionCount === 1, 'ping did not complete once');
    const replay = await request(base, 'POST', '/v1/commands', { key: 'ping-1', command: 'test.ping', args: {} });
    assert(replay.status === 200 && replay.json.job.id === ping.id && replay.json.job.executionCount === 1, 'replay started another ping');
    const conflict = await request(base, 'POST', '/v1/commands', { key: 'ping-1', command: 'test.fail', args: {} });
    assert(conflict.status === 409, 'conflicting replay was accepted');
    const stillPing = await request(base, 'GET', `/v1/jobs/${ping.id}`);
    assert(stillPing.json.job.command === 'test.ping' && stillPing.json.job.executionCount === 1, 'conflict changed the original job');
    evidence.scenarios.submitDurableStatus = {
      status: ping.status,
      executionCount: ping.executionCount,
      result: ping.result,
    };

    const failed = await request(base, 'POST', '/v1/commands', { key: 'fail-1', command: 'test.fail', args: {} });
    const failure = await untilJob(base, failed.json.job.id, (job) => job.status === 'failed');
    assert(failure.executionCount === 1 && failure.error === 'Deliberate fixture failure', 'fixture failure was not recorded');
    const afterFailure = await request(base, 'GET', '/v1/health');
    assert(afterFailure.status === 200, 'gateway stopped answering after a fixture failure');

    const firstEvents = await request(base, 'GET', '/v1/events?after=0');
    assert(firstEvents.status === 200 && firstEvents.json.events.length > 0, 'event path was empty');
    const cursor = firstEvents.json.nextAfter;

    const longSubmit = await request(base, 'POST', '/v1/commands', {
      key: 'long-1',
      command: 'test.sleep',
      args: { ms: 4000, steps: 4 },
    });
    const longJob = await untilJob(base, longSubmit.json.job.id, (job) => job.status === 'running');
    const samples = [];
    await Promise.all(Array.from({ length: 10 }, async () => {
      const started = performance.now();
      const response = await request(base, 'GET', '/v1/health');
      samples.push(performance.now() - started);
      assert(response.status === 200 && response.json.running >= 1, 'health was not served while a job was running');
    }));
    const quickSubmit = await request(base, 'POST', '/v1/commands', { key: 'quick-during-long', command: 'test.ping', args: {} });
    const quick = await untilJob(base, quickSubmit.json.job.id, (job) => job.status === 'completed');
    const longWhileQuick = await request(base, 'GET', `/v1/jobs/${longJob.id}`);
    assert(quick.result?.pong === true, 'quick command did not complete');
    assert(longWhileQuick.json.job.status === 'running', 'long job finished before the quick command');
    const healthMs = Math.max(...samples);
    assert(healthMs < 500, `health took ${healthMs}ms while a long job was running`);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const again = await request(base, 'POST', '/v1/commands', {
        key: 'long-1',
        command: 'test.sleep',
        args: { ms: 4000, steps: 4 },
      });
      assert(again.status === 200 && again.json.job.id === longJob.id && again.json.job.executionCount === 1, 'reconnect replay duplicated a running job');
    }
    evidence.scenarios.concurrentWhileLongJob = {
      healthMaxMs: Number(healthMs.toFixed(3)),
      quickCompletedWhileLongRunning: true,
      longExecutionCount: 1,
      reconnectReplays: 5,
    };

    const laterEvents = await request(base, 'GET', `/v1/events?after=${cursor}&jobId=${longJob.id}`);
    assert(laterEvents.json.events.length > 0 && laterEvents.json.events.every((event) => event.seq > cursor && event.jobId === longJob.id), 'event cursor replayed or mixed jobs');
    const longEvents = await request(base, 'GET', `/v1/events?after=0&jobId=${longJob.id}`);
    assert(longEvents.json.events.filter((event) => event.status === 'running').length === 1, 'long job started more than once');
    evidence.scenarios.eventReconnect = { after: cursor, newEvents: laterEvents.json.events.length };

    const cancelledRunning = await request(base, 'POST', `/v1/jobs/${longJob.id}/cancel`);
    assert(cancelledRunning.status === 200 && cancelledRunning.json.cancelled === true, 'running cancel was refused');
    const afterCancel = await untilJob(base, longJob.id, (job) => job.status === 'cancelled');
    assert(afterCancel.executionCount === 1, 'cancelled job ran again');
    evidence.scenarios.cancelRunning = { status: afterCancel.status, executionCount: afterCancel.executionCount };

    const holders = [];
    for (const key of ['hold-a', 'hold-b']) {
      const submitted = await request(base, 'POST', '/v1/commands', {
        key,
        command: 'test.sleep',
        args: { ms: 8000, steps: 4 },
      });
      holders.push(submitted.json.job.id);
    }
    await untilJob(base, holders[0], (job) => job.status === 'running');
    await untilJob(base, holders[1], (job) => job.status === 'running');
    const queuedIds = [];
    for (const key of ['queue-c', 'queue-d', 'queue-e', 'queue-f']) {
      const submitted = await request(base, 'POST', '/v1/commands', {
        key,
        command: 'test.sleep',
        args: { ms: 8000, steps: 4 },
      });
      assert(submitted.status === 201 && submitted.json.job.status === 'queued', `${key} was not queued`);
      queuedIds.push(submitted.json.job.id);
    }
    const overflow = await request(base, 'POST', '/v1/commands', {
      key: 'queue-full',
      command: 'test.sleep',
      args: { ms: 8000, steps: 4 },
    });
    const overflowLookup = await request(base, 'GET', '/v1/jobs?requestKey=queue-full');
    assert(overflow.status === 429, 'full queue accepted another job');
    assert(overflowLookup.status === 404, 'rejected overflow created a job');
    const cancelQueued = await request(base, 'POST', `/v1/jobs/${queuedIds[0]}/cancel`);
    const queuedJob = await untilJob(base, queuedIds[0], (job) => job.status === 'cancelled');
    assert(cancelQueued.json.cancelled === true && queuedJob.executionCount === 0, 'queued cancel executed the job');
    const queuedEvents = await request(base, 'GET', `/v1/events?after=0&jobId=${queuedIds[0]}`);
    assert(queuedEvents.json.events.every((event) => event.status !== 'running'), 'queued cancel still started');
    evidence.scenarios.cancelQueued = { executionCount: queuedJob.executionCount, queueFullRejected: true };

    for (const id of [...holders, ...queuedIds.slice(1)]) {
      await request(base, 'POST', `/v1/jobs/${id}/cancel`);
      await untilJob(base, id, (job) => job.status === 'cancelled');
    }

    const secondOwner = await runCli(baseEnv({ QSIRI_GATEWAY_PORT: '0' }), { timeoutMs: 4000 });
    assertClean(secondOwner.stderr, 'second-owner stderr');
    assert(secondOwner.code === 1 && secondOwner.stderr.includes('already owns'), 'second gateway was allowed onto the same state');
    const stillUp = await request(base, 'GET', '/v1/health');
    assert(stillUp.status === 200, 'first gateway stopped when the second was refused');
    evidence.scenarios.secondOwnerRefused = true;

    const victimSubmit = await request(base, 'POST', '/v1/commands', {
      key: 'restart-1',
      command: 'test.sleep',
      args: { ms: 8000, steps: 4 },
    });
    const victim = await untilJob(base, victimSubmit.json.job.id, (job) => job.status === 'running' && job.executionCount === 1);
    gateway.child.kill('SIGKILL');
    await exited(gateway.child);

    const pingRow = readJobRow('ping-1');
    const victimRow = readJobRow('restart-1');
    assert(pingRow.status === 'completed' && Number(pingRow.execution_count) === 1, 'completed job was not durable after kill');
    assert(JSON.parse(pingRow.result_json).pong === true, 'durable ping result changed');
    assert(victimRow.status === 'running' && Number(victimRow.execution_count) === 1, 'killed job was not left as a single running attempt');
    evidence.scenarios.sqliteAfterKill = {
      ping: { status: pingRow.status, executionCount: Number(pingRow.execution_count) },
      restart: { status: victimRow.status, executionCount: Number(victimRow.execution_count) },
    };

    const recovered = await startGateway();
    const recoveredBase = `http://${recovered.info.host}:${recovered.info.port}`;
    try {
      const interrupted = await request(recoveredBase, 'GET', `/v1/jobs/${victim.id}`);
      assert(interrupted.json.job.status === 'interrupted' && interrupted.json.job.executionCount === 1, 'restart replayed or dropped the killed job');
      const resumed = await request(recoveredBase, 'POST', '/v1/commands', {
        key: 'restart-1',
        command: 'test.sleep',
        args: { ms: 8000, steps: 4 },
      });
      assert(resumed.status === 200 && resumed.json.job.id === victim.id && resumed.json.job.executionCount === 1, 'same key after restart started another execution');
      const resumedEvents = await request(recoveredBase, 'GET', `/v1/events?after=0&jobId=${victim.id}`);
      assert(resumedEvents.json.events.filter((event) => event.status === 'running').length === 1, 'restart inserted another running event');
      const pingAgain = await request(recoveredBase, 'GET', `/v1/jobs/${ping.id}`);
      assert(pingAgain.json.job.status === 'completed' && pingAgain.json.job.result.pong === true, 'completed status did not survive restart');
      const fresh = await request(recoveredBase, 'POST', '/v1/commands', { key: 'ping-after-restart', command: 'test.ping', args: {} });
      const freshJob = await untilJob(recoveredBase, fresh.json.job.id, (job) => job.status === 'completed');
      assert(freshJob.executionCount === 1, 'new work after restart did not run');
      evidence.scenarios.reconnectWithoutDuplicateExecution = {
        killedStatus: interrupted.json.job.status,
        executionCount: resumed.json.job.executionCount,
        runningEvents: 1,
        sameKeyCreated: false,
        newWorkAfterRestart: true,
      };
      assertClean(gateway.output(), 'first gateway output');
      assertClean(recovered.output(), 'recovered gateway output');
      evidence.status = 'passed';
    } finally {
      await stop(recovered.child);
    }
  } finally {
    await stop(gateway.child);
  }
}

const passed = { value: false };
try {
  await main();
  passed.value = evidence.status === 'passed';
  if (!passed.value) throw new Error('proof did not pass');
} catch (error) {
  evidence.status = 'failed';
  evidence.failure = error.message;
  console.error(error.stack || error.message);
  process.exitCode = 1;
} finally {
  evidence.finishedAt = new Date().toISOString();
  assertClean(JSON.stringify(evidence), 'evidence');
  mkdirSync(path.dirname(evidencePath), { recursive: true });
  writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  if (passed.value) rmSync(path.join(gatewayRoot, '.state'), { recursive: true, force: true });
  console.log(`PROOF ${evidence.status}`);
}
