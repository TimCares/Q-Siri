import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { openLedger, resolveStateDir } from './src/ledger.mjs';
import {
  CONTACTS_ID_SCRIPT,
  CONTACTS_LOOKUP_SCRIPT,
  loadAddressBook,
  peopleFromContactLines,
} from './src/contacts.mjs';
import {
  MESSAGES_SEND_SCRIPT,
  createMessagesSender,
  invokeMessagesSend,
} from './src/messages.mjs';
import { createRuntime } from './src/runtime.mjs';

const LUCA_HANDLE = '+15551112222';
const OTHER_LUCA_HANDLE = '+15553334444';
const WORK_EMAIL = 'luca.work@example.invalid';
const DRAFT = 'Hey Luca, how are you doing today?';
const CONTACTS = [
  { id: 'luca-meier', name: 'Luca Meier', handle: LUCA_HANDLE },
  { id: 'luca-schmidt', name: 'Luca Schmidt', handle: OTHER_LUCA_HANDLE },
  { id: 'anna', name: 'Anna Klein', handle: 'anna@example.invalid' },
];
const SAME_NAME = [
  { id: 'luca-mobile', name: 'Luca', handle: LUCA_HANDLE },
  { id: 'luca-work', name: 'Luca', handle: WORK_EMAIL },
];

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

function senderWith(contacts, invoke, lookupCalls) {
  return createMessagesSender({
    contacts,
    lookup(query) {
      lookupCalls.push(query);
      return contacts;
    },
    invoke,
  });
}

test('a missing yes refuses the draft before lookup or send', async () => {
  const lookupCalls = [];
  const handed = [];
  const sender = senderWith(CONTACTS, async (prepared) => {
    handed.push(prepared);
    return acceptedResult();
  }, lookupCalls);
  assert.equal(sender.usesAddressBook, false);
  assert.equal(sender.usesMessagesCommand, false);
  assert.throws(
    () => sender.prepare({
      contactId: 'luca-meier',
      text: DRAFT,
      confirmed: false,
    }),
    /Spoken confirmation/,
  );
  assert.deepEqual(lookupCalls, []);
  assert.deepEqual(handed, []);

  await withRuntime(sender, async (runtime) => {
    assert.throws(
      () => runtime.submit({
        key: 'unconfirmed-1',
        command: 'messages.send',
        args: { contactId: 'luca-meier', text: DRAFT, confirmed: false },
      }),
      /Spoken confirmation/,
    );
    assert.throws(
      () => runtime.submit({
        key: 'later-message',
        command: 'messages.send',
        args: { contactId: 'anna', text: 'See you tomorrow.', confirmed: false },
      }),
      /Spoken confirmation/,
    );
    assert.equal(runtime.getJobByKey('unconfirmed-1'), null);
    assert.equal(runtime.getJobByKey('later-message'), null);
    assert.deepEqual(lookupCalls, []);
    assert.deepEqual(handed, []);
  });
});

test('one matching contact hands the draft to the sender and the same yes does not send twice', async () => {
  const lookupCalls = [];
  const handed = [];
  const sender = senderWith(CONTACTS, async (prepared) => {
    handed.push(prepared);
    return acceptedResult();
  }, lookupCalls);
  const prepared = sender.prepare({
    contactId: '  luca-meier ',
    text: DRAFT,
    confirmed: true,
  });
  assert.equal(prepared.contactId, 'luca-meier');
  assert.equal(prepared.contactName, 'Luca Meier');
  assert.equal(prepared.label, `Luca Meier, ${LUCA_HANDLE}`);
  assert.equal(prepared.handle, LUCA_HANDLE);
  assert.equal(prepared.text, DRAFT);
  assert.deepEqual(sender.prepare(prepared), prepared);
  assert.deepEqual(lookupCalls, []);

  await withRuntime(sender, async (runtime) => {
    const created = runtime.submit({
      key: 'draft-1',
      command: 'messages.send',
      args: { contactId: 'luca-meier', text: DRAFT, confirmed: true },
    });
    assert.equal(created.created, true);
    const job = await until(runtime, created.job.id);
    assert.equal(job.status, 'completed');
    assert.equal(job.executionCount, 1);
    assert.equal(job.result.accepted, true);
    assert.equal(job.result.receivedByOtherPerson, false);
    assert.equal(job.result.service, 'iMessage');
    assert.equal(JSON.stringify(job.result).includes(DRAFT), false);
    assert.equal(job.args.text, DRAFT);
    assert.equal(job.args.handle, LUCA_HANDLE);
    assert.deepEqual(handed.at(-1), { recipient: LUCA_HANDLE, text: DRAFT });

    const replay = runtime.submit({
      key: 'draft-1',
      command: 'messages.send',
      args: { contactId: 'luca-meier', text: DRAFT, confirmed: true },
    });
    assert.equal(replay.created, false);
    assert.equal(replay.job.id, created.job.id);
    assert.equal(replay.job.executionCount, 1);
    assert.equal(handed.length, 1);
  });
});

test('a fixture address book with two entries for one name returns both and texts nobody', async () => {
  const handed = [];
  const sender = createMessagesSender({
    contacts: SAME_NAME,
    invoke: async (prepared) => {
      handed.push(prepared);
      return acceptedResult();
    },
  });
  assert.equal(sender.usesAddressBook, false);
  assert.equal(sender.usesMessagesCommand, false);
  await withRuntime(sender, async (runtime) => {
    const lookedUp = runtime.submit({
      key: 'lookup-luca',
      command: 'contacts.lookup',
      args: { name: 'Luca' },
    });
    const found = await until(runtime, lookedUp.job.id);
    assert.equal(found.status, 'completed');
    assert.equal(found.executionCount, 1);
    assert.equal(found.result.count, 2);
    assert.equal(found.result.query, 'Luca');
    assert.deepEqual(found.result.matches, [
      { id: 'luca-mobile', name: 'Luca', label: `Luca, ${LUCA_HANDLE}` },
      { id: 'luca-work', name: 'Luca', label: `Luca, ${WORK_EMAIL}` },
    ]);
    assert.match(found.result.summary, /Several contacts match/);
    assert.equal(JSON.stringify(found.result).includes(DRAFT), false);
    assert.equal(found.result.summary.includes('error'), false);

    const nobody = runtime.submit({
      key: 'lookup-bob',
      command: 'contacts.lookup',
      args: { name: 'Bob' },
    });
    const missing = await until(runtime, nobody.job.id);
    assert.equal(missing.status, 'completed');
    assert.equal(missing.result.count, 0);
    assert.deepEqual(missing.result.matches, []);
    assert.equal(missing.result.summary, 'Nobody matches "Bob".');

    assert.throws(
      () => runtime.submit({
        key: 'several-1',
        command: 'messages.send',
        args: { recipient: 'Luca', text: DRAFT, confirmed: true },
      }),
      /A name is not enough when several contacts match "Luca": Luca, \+15551112222; Luca, luca\.work@example\.invalid/,
    );
    assert.throws(
      () => runtime.submit({
        key: 'nobody-send',
        command: 'messages.send',
        args: { recipient: 'Bob', text: DRAFT, confirmed: true },
      }),
      /Nobody matches "Bob"/,
    );
    assert.equal(runtime.getJobByKey('several-1'), null);
    assert.equal(runtime.getJobByKey('nobody-send'), null);
    assert.deepEqual(handed, []);

    const created = runtime.submit({
      key: 'picked-luca',
      command: 'messages.send',
      args: { contactId: 'luca-work', text: DRAFT, confirmed: true },
    });
    const job = await until(runtime, created.job.id);
    assert.equal(job.status, 'completed');
    assert.equal(job.executionCount, 1);
    assert.equal(job.result.accepted, true);
    assert.equal(job.result.receivedByOtherPerson, false);
    assert.equal(JSON.stringify(job.result).includes(DRAFT), false);
    assert.deepEqual(handed, [{ recipient: WORK_EMAIL, text: DRAFT }]);

    const replay = runtime.submit({
      key: 'picked-luca',
      command: 'messages.send',
      args: { contactId: 'luca-work', text: DRAFT, confirmed: true },
    });
    assert.equal(replay.created, false);
    assert.equal(replay.job.executionCount, 1);
    assert.equal(handed.length, 1);

    assert.throws(
      () => runtime.submit({
        key: 'later-message',
        command: 'messages.send',
        args: { contactId: 'luca-mobile', text: 'Different draft.', confirmed: false },
      }),
      /Spoken confirmation/,
    );
    assert.equal(runtime.getJobByKey('later-message'), null);
    assert.equal(handed.length, 1);
  });
});

test('several name matches and a disabled messages command send nothing', async () => {
  const handed = [];
  const sender = createMessagesSender({
    contacts: CONTACTS,
    invoke: async (prepared) => {
      handed.push(prepared);
      return acceptedResult();
    },
  });
  await withRuntime(sender, async (runtime) => {
    const lookedUp = runtime.submit({
      key: 'lookup-partial',
      command: 'contacts.lookup',
      args: { name: 'Luca' },
    });
    const found = await until(runtime, lookedUp.job.id);
    assert.equal(found.status, 'completed');
    assert.equal(found.result.count, 2);
    assert.deepEqual(found.result.matches.map((match) => match.label), [
      `Luca Meier, ${LUCA_HANDLE}`,
      `Luca Schmidt, ${OTHER_LUCA_HANDLE}`,
    ]);
    assert.throws(
      () => runtime.submit({
        key: 'several-1',
        command: 'messages.send',
        args: { recipient: 'Luca', text: DRAFT, confirmed: true },
      }),
      /A name is not enough when several contacts match "Luca"/,
    );
    assert.throws(
      () => runtime.submit({
        key: 'read-1',
        command: 'messages.read',
        args: {},
      }),
      /not enabled/,
    );
    assert.equal(runtime.getJobByKey('several-1'), null);
    assert.equal(runtime.getJobByKey('read-1'), null);
    assert.deepEqual(handed, []);
  });
});

test('cancel before the sender starts does not hand off the draft', async () => {
  let calls = 0;
  const sender = createMessagesSender({
    contacts: CONTACTS,
    invoke: async () => {
      calls += 1;
      return acceptedResult();
    },
  });
  const prepared = sender.prepare({
    contactId: 'luca-meier',
    text: DRAFT,
    confirmed: true,
  });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(() => sender.send(prepared, controller.signal), /aborted/);
  assert.equal(calls, 0);
});

test('the published send command keeps the draft out of the script', async () => {
  const calls = [];
  const result = await invokeMessagesSend(
    { recipient: LUCA_HANDLE, text: DRAFT },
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
  assert.equal(calls[0].args[2], DRAFT);
  assert.equal(calls[0].args[3], LUCA_HANDLE);
  assert.equal(MESSAGES_SEND_SCRIPT.includes(DRAFT), false);
  assert.equal(MESSAGES_SEND_SCRIPT.includes(LUCA_HANDLE), false);
  assert.match(MESSAGES_SEND_SCRIPT, /send messageText to participant recipientHandle of imessageAccount/);
  assert.match(MESSAGES_SEND_SCRIPT, /service type is iMessage/);
  assert.equal(/\bSMS\b|\bRCS\b|inbox|Full Disk/i.test(MESSAGES_SEND_SCRIPT), false);
  assert.deepEqual(result, acceptedResult());
});

test('contact lookup parses fixture lines and does not run the script during this check', () => {
  const calls = [];
  const people = loadAddressBook('Luca', (command, args) => {
    calls.push({ command, args });
    return [
      '1\tLuca Meier\tphone\tmobile\t+1 555 111 2222',
      '1\tLuca Meier\temail\t\tluca@example.invalid',
      '2\tLuca Schmidt\tphone\thome\t+1 555 333 4444',
    ].join('\n');
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, 'osascript');
  assert.equal(calls[0].args[0], '-e');
  assert.equal(calls[0].args[1], CONTACTS_LOOKUP_SCRIPT);
  assert.equal(calls[0].args[2], 'Luca');
  assert.equal(CONTACTS_LOOKUP_SCRIPT.includes('Luca'), false);
  assert.equal(CONTACTS_LOOKUP_SCRIPT.includes(DRAFT), false);
  assert.equal(/\bMessages\b|\bsend\b/i.test(CONTACTS_LOOKUP_SCRIPT), false);
  assert.deepEqual(people, [
    {
      id: '1',
      name: 'Luca Meier',
      handle: LUCA_HANDLE,
      phone: LUCA_HANDLE,
      email: 'luca@example.invalid',
      company: '',
      label: `Luca Meier, ${LUCA_HANDLE}`,
    },
    {
      id: '2',
      name: 'Luca Schmidt',
      handle: OTHER_LUCA_HANDLE,
      phone: OTHER_LUCA_HANDLE,
      email: '',
      company: '',
      label: `Luca Schmidt, ${OTHER_LUCA_HANDLE}`,
    },
  ]);
  assert.deepEqual(peopleFromContactLines(''), []);
  assert.deepEqual(peopleFromContactLines('9\tLuca\tcompany\t\tNorthwind'), [
    {
      id: '9',
      name: 'Luca',
      handle: '',
      phone: '',
      email: '',
      company: 'Northwind',
      label: 'Luca, Northwind',
    },
  ]);

  const dir = mkdtempSync(path.join(tmpdir(), 'qsiri-contacts-'));
  try {
    writeFileSync(path.join(dir, 'lookup.applescript'), CONTACTS_LOOKUP_SCRIPT);
    writeFileSync(path.join(dir, 'id.applescript'), CONTACTS_ID_SCRIPT);
    execFileSync('osacompile', ['-o', path.join(dir, 'lookup.scpt'), path.join(dir, 'lookup.applescript')], { stdio: 'ignore' });
    execFileSync('osacompile', ['-o', path.join(dir, 'id.scpt'), path.join(dir, 'id.applescript')], { stdio: 'ignore' });
    assert.equal(/\bMessages\b|\bsend\b/i.test(CONTACTS_ID_SCRIPT), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the voice instructions draft the message and do not read it back', () => {
  const source = readFileSync(path.resolve(gatewayRoot, '../ios/QSiri/VoiceSession.swift'), 'utf8');
  const lookup = source.match(/lookup_contact finds[\s\S]*?(?=\n\n    send_imessage)/);
  assert.ok(lookup, 'lookup_contact instruction is missing');
  assert.match(lookup[0], /does not send/);
  assert.match(lookup[0], /Several matches are a normal result/);
  assert.match(lookup[0], /Mail later/);
  assert.match(lookup[0], /If nobody matches, say so/);
  const paragraph = source.match(/send_imessage asks[\s\S]*?(?=\n\n    create_calendar_event)/);
  assert.ok(paragraph, 'send_imessage instruction is missing');
  const instruction = paragraph[0];
  assert.match(instruction, /does not dictate the message/);
  assert.match(instruction, /Do not read a drafted message word for word/);
  assert.match(instruction, /If nobody matches, say so and send nothing/);
  assert.match(instruction, /ask which one and send nothing/);
  assert.match(instruction, /call send_imessage once with that contact's id/);
  assert.match(instruction, /A name alone is not enough when more than one entry matches/);
  assert.match(instruction, /Do not say the other person received it/);
  assert.equal(instruction.includes('exact text'), false);
  assert.equal(instruction.includes("that person's name"), false);
  assert.match(source, /The contact id from lookup_contact/);
  assert.equal(source.includes('exact text'), false);
  const weather = source.match(/current_weather asks[\s\S]*?(?=\n\n    lookup_contact)/);
  assert.match(weather[0], /Say only the temperature, condition, wind, and humidity/);
  const calendar = source.match(/create_calendar_event asks[\s\S]*?(?=\n\n    open_request)/);
  assert.match(calendar[0], /Repeat that title, that start, and that end/);
});
