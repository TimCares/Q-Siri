import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { openLedger, resolveStateDir } from './src/ledger.mjs';
import {
  MESSAGES_SEND_SCRIPT,
  createMessagesSender,
  invokeMessagesSend,
} from './src/messages.mjs';
import { createRuntime } from './src/runtime.mjs';

const FAKE_RECIPIENT = 'fake-recipient@example.invalid';
const FIXTURE_TEXT = 'fixture text that must stay off Messages\nwith a "quote"';

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const gatewayRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)));

function withRuntime(messages, run) {
  mkdirSync(path.join(gatewayRoot, '.state'), { recursive: true });
  const parent = mkdtempSync(path.join(gatewayRoot, '.state', 'messages-send-'));
  const stateDir = resolveStateDir(gatewayRoot, parent);
  const ledger = openLedger(stateDir);
  const runtime = createRuntime(ledger, { messages });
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

function acceptedResult() {
  return { accepted: true, service: 'iMessage', receivedByOtherPerson: false };
}

test('an unnamed contact refuses before any sender runs', async () => {
  let calls = 0;
  const sender = createMessagesSender({
    contact: '   ',
    invoke: async () => {
      calls += 1;
      throw new Error('handed to sender');
    },
  });
  assert.equal(sender.contactNamed, false);
  assert.equal(sender.usesMessagesCommand, false);
  assert.throws(
    () => sender.prepare({
      recipient: FAKE_RECIPIENT,
      text: FIXTURE_TEXT,
      confirmed: true,
    }),
    /not named/,
  );
  assert.equal(calls, 0);

  await withRuntime(sender, async (runtime) => {
    assert.throws(
      () => runtime.submit({
        key: 'unnamed-1',
        command: 'messages.send',
        args: { recipient: FAKE_RECIPIENT, text: FIXTURE_TEXT, confirmed: true },
      }),
      /not named/,
    );
    assert.equal(runtime.getJobByKey('unnamed-1'), null);
    assert.equal(calls, 0);
  });
});

test('a fake recipient stays with the test sender and is not handed to Messages', async () => {
  const handed = [];
  const sender = createMessagesSender({
    contact: FAKE_RECIPIENT,
    invoke: async (prepared) => {
      handed.push(prepared);
      return acceptedResult();
    },
  });
  assert.equal(sender.usesMessagesCommand, false);
  await withRuntime(sender, async (runtime) => {
    const created = runtime.submit({
      key: 'fake-1',
      command: 'messages.send',
      args: { recipient: '  Fake-Recipient@example.invalid ', text: FIXTURE_TEXT, confirmed: true },
    });
    assert.equal(created.created, true);
    const job = await until(runtime, created.job.id);
    assert.equal(job.status, 'completed');
    assert.equal(job.executionCount, 1);
    assert.equal(job.result.accepted, true);
    assert.equal(job.result.receivedByOtherPerson, false);
    assert.equal(job.result.service, 'iMessage');
    assert.deepEqual(handed, [{ recipient: FAKE_RECIPIENT, text: FIXTURE_TEXT }]);

    const replay = runtime.submit({
      key: 'fake-1',
      command: 'messages.send',
      args: { recipient: FAKE_RECIPIENT, text: FIXTURE_TEXT, confirmed: true },
    });
    assert.equal(replay.created, false);
    assert.equal(replay.job.id, created.job.id);
    assert.equal(replay.job.executionCount, 1);
    assert.equal(handed.length, 1);
  });
});

test('a different recipient, a missing yes, and another Messages command never send', async () => {
  let calls = 0;
  const sender = createMessagesSender({
    contact: FAKE_RECIPIENT,
    invoke: async () => {
      calls += 1;
      return acceptedResult();
    },
  });
  await withRuntime(sender, async (runtime) => {
    assert.throws(
      () => runtime.submit({
        key: 'other-1',
        command: 'messages.send',
        args: { recipient: 'someone-else@example.invalid', text: FIXTURE_TEXT, confirmed: true },
      }),
      /does not match/,
    );
    assert.throws(
      () => runtime.submit({
        key: 'unconfirmed-1',
        command: 'messages.send',
        args: { recipient: FAKE_RECIPIENT, text: FIXTURE_TEXT, confirmed: false },
      }),
      /Spoken confirmation/,
    );
    assert.throws(
      () => runtime.submit({
        key: 'read-1',
        command: 'messages.read',
        args: {},
      }),
      /not enabled/,
    );
    assert.equal(runtime.getJobByKey('other-1'), null);
    assert.equal(runtime.getJobByKey('unconfirmed-1'), null);
    assert.equal(runtime.getJobByKey('read-1'), null);
    assert.equal(calls, 0);
  });
});

test('cancel before the sender starts does not hand off the text', async () => {
  let calls = 0;
  const sender = createMessagesSender({
    contact: FAKE_RECIPIENT,
    invoke: async () => {
      calls += 1;
      return acceptedResult();
    },
  });
  const prepared = sender.prepare({
    recipient: FAKE_RECIPIENT,
    text: FIXTURE_TEXT,
    confirmed: true,
  });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(() => sender.send(prepared, controller.signal), /aborted/);
  assert.equal(calls, 0);
});

test('the published send command keeps the fixture text out of the script', async () => {
  const calls = [];
  const result = await invokeMessagesSend(
    { recipient: FAKE_RECIPIENT, text: FIXTURE_TEXT },
    (command, args) => {
      calls.push({ command, args });
      const child = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => {};
      queueMicrotask(() => child.emit('close', 0));
      return child;
    },
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, 'osascript');
  assert.equal(calls[0].args[0], '-e');
  assert.equal(calls[0].args[1], MESSAGES_SEND_SCRIPT);
  assert.equal(calls[0].args[2], FIXTURE_TEXT);
  assert.equal(calls[0].args[3], FAKE_RECIPIENT);
  assert.equal(MESSAGES_SEND_SCRIPT.includes(FIXTURE_TEXT), false);
  assert.equal(MESSAGES_SEND_SCRIPT.includes(FAKE_RECIPIENT), false);
  assert.match(MESSAGES_SEND_SCRIPT, /send messageText to participant recipientHandle of imessageAccount/);
  assert.match(MESSAGES_SEND_SCRIPT, /service type is iMessage/);
  assert.equal(/\bSMS\b|\bRCS\b|\bchat\b|inbox|Full Disk/i.test(MESSAGES_SEND_SCRIPT), false);
  assert.deepEqual(result, acceptedResult());
});
