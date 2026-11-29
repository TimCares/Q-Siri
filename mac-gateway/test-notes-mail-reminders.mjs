import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { canonicalDateTime } from './src/calendar.mjs';
import { MAIL_SEND_SCRIPT, createMailSender, invokeMailSend } from './src/mail.mjs';
import { peopleFromContactLines } from './src/messages.mjs';
import { NOTES_CREATE_SCRIPT, createNotes, invokeNotesCreate, noteHtml } from './src/notes.mjs';
import { REMINDERS_CREATE_SCRIPT, createReminders, invokeRemindersCreate } from './src/reminders.mjs';
import { openLedger, resolveStateDir } from './src/ledger.mjs';
import { createRuntime } from './src/runtime.mjs';

const NOTE_TITLE = 'Packing list';
const NOTE_TEXT = 'Passport\nAdapter <spare>';
const REMINDER_TITLE = 'Call the dentist';
const WHEN = '2026-11-29T16:00';
const SUBJECT = 'Thursday';
const MAIL_TEXT = 'I can meet at four.';
const LUCA_EMAIL = 'luca.meier@example.invalid';
const OTHER_LUCA_EMAIL = 'luca.schmidt@example.invalid';
const CONTACTS = [
  { id: 'luca-meier', name: 'Luca Meier', handle: LUCA_EMAIL },
  { id: 'luca-schmidt', name: 'Luca Schmidt', handle: OTHER_LUCA_EMAIL },
  { id: 'anna', name: 'Anna Klein', handle: 'anna@example.invalid' },
  { id: 'phone-only', name: 'Sam Phone', handle: '+15551112222' },
];

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const gatewayRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)));

function withRuntime(extras, run) {
  mkdirSync(path.join(gatewayRoot, '.state'), { recursive: true });
  const parent = mkdtempSync(path.join(gatewayRoot, '.state', 'notes-mail-reminders-'));
  const stateDir = resolveStateDir(gatewayRoot, parent);
  const ledger = openLedger(stateDir);
  const runtime = createRuntime(ledger, extras);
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

function scriptChild(stdout) {
  return () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    queueMicrotask(() => {
      child.stdout.emit('data', stdout);
      child.emit('close', 0);
    });
    return child;
  };
}

test('a missing yes never calls Notes, Reminders, or Mail and stores no job', async () => {
  let notesCalls = 0;
  let reminderCalls = 0;
  let mailCalls = 0;
  let lookups = 0;
  const notes = createNotes({
    invoke: async () => {
      notesCalls += 1;
      return { noteId: 'note-1', folder: 'Notes' };
    },
  });
  const reminders = createReminders({
    invoke: async () => {
      reminderCalls += 1;
      return { reminderId: 'reminder-1', list: 'Reminders' };
    },
  });
  const mail = createMailSender({
    contacts: CONTACTS,
    lookup(query) {
      lookups += 1;
      return CONTACTS.filter((person) => person.name.includes(query));
    },
    invoke: async () => {
      mailCalls += 1;
      return { accepted: true };
    },
  });
  assert.equal(notes.usesNotesCommand, false);
  assert.equal(reminders.usesRemindersCommand, false);
  assert.equal(mail.usesMailCommand, false);
  assert.equal(mail.usesAddressBook, false);
  assert.throws(
    () => notes.prepare({ title: NOTE_TITLE, text: NOTE_TEXT, confirmed: false }),
    /Spoken confirmation/,
  );
  assert.throws(
    () => reminders.prepare({ title: REMINDER_TITLE, when: WHEN, confirmed: false }),
    /Spoken confirmation/,
  );
  assert.throws(
    () => mail.prepare({
      recipient: 'Luca Meier',
      subject: SUBJECT,
      text: MAIL_TEXT,
      confirmed: false,
    }),
    /Spoken confirmation/,
  );
  assert.equal(lookups, 0);

  await withRuntime({ notes, reminders, mail }, async (runtime) => {
    const refused = [
      ['note-no', 'notes.create', { title: NOTE_TITLE, text: NOTE_TEXT, confirmed: false }],
      ['note-later', 'notes.create', { title: 'Other', text: 'Later', confirmed: false }],
      ['reminder-no', 'reminders.create', { title: REMINDER_TITLE, confirmed: false }],
      ['reminder-later', 'reminders.create', { title: REMINDER_TITLE, when: WHEN, confirmed: false }],
      ['mail-no', 'mail.send', { recipient: 'Luca Meier', subject: SUBJECT, text: MAIL_TEXT, confirmed: false }],
      ['mail-later', 'mail.send', { recipient: 'Anna Klein', subject: 'Tomorrow', text: 'See you then.', confirmed: false }],
    ];
    for (const [key, command, args] of refused) {
      assert.throws(() => runtime.submit({ key, command, args }), /Spoken confirmation/);
      assert.equal(runtime.getJobByKey(key), null);
    }
    assert.throws(() => runtime.submit({ key: 'note-read', command: 'notes.read', args: {} }), /not enabled/);
    assert.throws(() => runtime.submit({ key: 'reminder-read', command: 'reminders.read', args: {} }), /not enabled/);
    assert.throws(() => runtime.submit({ key: 'mail-read', command: 'mail.read', args: {} }), /not enabled/);
    assert.equal(notesCalls, 0);
    assert.equal(reminderCalls, 0);
    assert.equal(mailCalls, 0);
    assert.equal(lookups, 0);
  });
});

test('one yes creates one note and a replay does not create another', async () => {
  const handed = [];
  const notes = createNotes({
    invoke: async (prepared) => {
      handed.push(prepared);
      return { noteId: 'fixture-note', folder: 'Notes' };
    },
  });
  await withRuntime({ notes }, async (runtime) => {
    const created = runtime.submit({
      key: 'note-1',
      command: 'notes.create',
      args: { title: `  ${NOTE_TITLE}  `, text: NOTE_TEXT, confirmed: true },
    });
    const job = await until(runtime, created.job.id);
    assert.equal(job.status, 'completed');
    assert.equal(job.executionCount, 1);
    assert.equal(job.result.created, true);
    assert.equal(job.result.title, NOTE_TITLE);
    assert.equal(job.result.noteId, 'fixture-note');
    assert.equal(job.args.text, NOTE_TEXT);
    assert.equal(handed.length, 1);
    assert.equal(handed[0].text, NOTE_TEXT);

    const replay = runtime.submit({
      key: 'note-1',
      command: 'notes.create',
      args: { title: NOTE_TITLE, text: NOTE_TEXT, confirmed: true },
    });
    assert.equal(replay.created, false);
    assert.equal(replay.job.executionCount, 1);
    assert.equal(handed.length, 1);

    assert.throws(
      () => runtime.submit({
        key: 'note-1',
        command: 'notes.create',
        args: { title: 'Different', text: NOTE_TEXT, confirmed: true },
      }),
      /different command/,
    );
    assert.equal(handed.length, 1);
  });
});

test('a reminder keeps a given time and omits a time that was not given', async () => {
  const handed = [];
  const reminders = createReminders({
    invoke: async (prepared) => {
      handed.push(prepared);
      return { reminderId: 'fixture-reminder', list: 'Reminders' };
    },
  });
  const whenCanonical = canonicalDateTime(new Date(WHEN));
  await withRuntime({ reminders }, async (runtime) => {
    const timed = runtime.submit({
      key: 'reminder-time',
      command: 'reminders.create',
      args: { title: REMINDER_TITLE, when: WHEN, confirmed: true },
    });
    const timedJob = await until(runtime, timed.job.id);
    assert.equal(timedJob.result.created, true);
    assert.equal(timedJob.result.title, REMINDER_TITLE);
    assert.equal(timedJob.result.when, whenCanonical);
    assert.equal(handed[0].when, whenCanonical);

    const plain = runtime.submit({
      key: 'reminder-plain',
      command: 'reminders.create',
      args: { title: REMINDER_TITLE, confirmed: true },
    });
    const plainJob = await until(runtime, plain.job.id);
    assert.equal(plainJob.result.created, true);
    assert.equal(Object.hasOwn(plainJob.result, 'when'), false);
    assert.equal(handed[1].when, undefined);

    const replay = runtime.submit({
      key: 'reminder-time',
      command: 'reminders.create',
      args: { title: REMINDER_TITLE, when: whenCanonical, confirmed: true },
    });
    assert.equal(replay.created, false);
    assert.equal(handed.length, 2);
  });
});

test('mail uses one matching email, and several or none send nothing', async () => {
  const lookups = [];
  const handed = [];
  const mail = createMailSender({
    contacts: CONTACTS,
    lookup(query) {
      lookups.push(query);
      return CONTACTS;
    },
    invoke: async (prepared) => {
      handed.push(prepared);
      return { accepted: true };
    },
  });
  await withRuntime({ mail }, async (runtime) => {
    const created = runtime.submit({
      key: 'mail-1',
      command: 'mail.send',
      args: { recipient: '  Luca Meier ', subject: `  ${SUBJECT}  `, text: MAIL_TEXT, confirmed: true },
    });
    const job = await until(runtime, created.job.id);
    assert.equal(job.status, 'completed');
    assert.equal(job.executionCount, 1);
    assert.equal(job.result.accepted, true);
    assert.equal(job.result.received, false);
    assert.equal(job.result.recipient, 'Luca Meier');
    assert.equal(job.result.address, LUCA_EMAIL);
    assert.equal(job.result.subject, SUBJECT);
    assert.equal(JSON.stringify(job.result).includes(MAIL_TEXT), false);
    assert.deepEqual(handed, [{ address: LUCA_EMAIL, subject: SUBJECT, text: MAIL_TEXT }]);

    const replay = runtime.submit({
      key: 'mail-1',
      command: 'mail.send',
      args: { recipient: 'Luca Meier', subject: SUBJECT, text: MAIL_TEXT, confirmed: true },
    });
    assert.equal(replay.created, false);
    assert.equal(handed.length, 1);

    assert.throws(
      () => runtime.submit({
        key: 'mail-several',
        command: 'mail.send',
        args: { recipient: 'Luca', subject: SUBJECT, text: MAIL_TEXT, confirmed: true },
      }),
      /Several contacts match "Luca": Luca Meier, Luca Schmidt/,
    );
    assert.throws(
      () => runtime.submit({
        key: 'mail-nobody',
        command: 'mail.send',
        args: { recipient: 'Bob', subject: SUBJECT, text: MAIL_TEXT, confirmed: true },
      }),
      /Nobody matches "Bob"/,
    );
    assert.throws(
      () => runtime.submit({
        key: 'mail-no-address',
        command: 'mail.send',
        args: { recipient: 'Sam Phone', subject: SUBJECT, text: MAIL_TEXT, confirmed: true },
      }),
      /Sam Phone has no email address/,
    );
    assert.equal(runtime.getJobByKey('mail-several'), null);
    assert.equal(runtime.getJobByKey('mail-nobody'), null);
    assert.equal(runtime.getJobByKey('mail-no-address'), null);
    assert.equal(handed.length, 1);
    assert.deepEqual(lookups, ['Luca Meier', 'Luca Meier', 'Luca Meier', 'Luca', 'Bob', 'Sam Phone']);
  });
});

test('cancel before the app starts does not hand off the note, reminder, or mail', async () => {
  let calls = 0;
  const invoke = async () => {
    calls += 1;
    return { noteId: 'x', folder: 'Notes', reminderId: 'y', list: 'Reminders', accepted: true };
  };
  const notes = createNotes({ invoke });
  const reminders = createReminders({ invoke });
  const mail = createMailSender({ contacts: CONTACTS, invoke });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () => notes.create(notes.prepare({ title: NOTE_TITLE, text: NOTE_TEXT, confirmed: true }), controller.signal),
    /aborted/,
  );
  await assert.rejects(
    () => reminders.create(reminders.prepare({ title: REMINDER_TITLE, confirmed: true }), controller.signal),
    /aborted/,
  );
  await assert.rejects(
    () => mail.send(mail.prepare({
      recipient: 'Luca Meier',
      subject: SUBJECT,
      text: MAIL_TEXT,
      confirmed: true,
    }), controller.signal),
    /aborted/,
  );
  assert.equal(calls, 0);
});

test('the published commands keep the words out of the scripts and do not run them', async () => {
  const calls = [];
  const note = await invokeNotesCreate(
    { title: NOTE_TITLE, text: NOTE_TEXT },
    (command, args) => {
      calls.push({ command, args });
      return scriptChild('created\nfixture-note\nNotes\n')();
    },
  );
  assert.equal(note.noteId, 'fixture-note');
  assert.equal(calls[0].command, 'osascript');
  assert.equal(calls[0].args[1], NOTES_CREATE_SCRIPT);
  assert.equal(calls[0].args[2], NOTE_TITLE);
  assert.equal(calls[0].args[3], noteHtml(NOTE_TEXT));
  assert.equal(NOTES_CREATE_SCRIPT.includes(NOTE_TITLE), false);
  assert.equal(NOTES_CREATE_SCRIPT.includes('Passport'), false);
  assert.match(calls[0].args[3], /Passport<br>Adapter &lt;spare&gt;/);

  const whenCanonical = canonicalDateTime(new Date(WHEN));
  const reminder = await invokeRemindersCreate(
    { title: REMINDER_TITLE, when: whenCanonical },
    (command, args) => {
      calls.push({ command, args });
      return scriptChild('created\nfixture-reminder\nReminders\n')();
    },
  );
  assert.equal(reminder.reminderId, 'fixture-reminder');
  assert.equal(calls[1].args[1], REMINDERS_CREATE_SCRIPT);
  assert.equal(calls[1].args[2], REMINDER_TITLE);
  assert.equal(calls[1].args.length, 8);
  assert.equal(REMINDERS_CREATE_SCRIPT.includes(REMINDER_TITLE), false);

  const plain = await invokeRemindersCreate(
    { title: REMINDER_TITLE },
    (command, args) => {
      calls.push({ command, args });
      return scriptChild('created\nfixture-reminder\nReminders\n')();
    },
  );
  assert.equal(plain.list, 'Reminders');
  assert.equal(calls[2].args.length, 3);

  const sent = await invokeMailSend(
    { address: LUCA_EMAIL, subject: SUBJECT, text: MAIL_TEXT },
    (command, args) => {
      calls.push({ command, args });
      return scriptChild('accepted\n')();
    },
  );
  assert.deepEqual(sent, { accepted: true });
  assert.equal(calls[3].args[1], MAIL_SEND_SCRIPT);
  assert.equal(calls[3].args[2], LUCA_EMAIL);
  assert.equal(calls[3].args[3], SUBJECT);
  assert.equal(calls[3].args[4], MAIL_TEXT);
  assert.equal(MAIL_SEND_SCRIPT.includes(MAIL_TEXT), false);
  assert.equal(MAIL_SEND_SCRIPT.includes(LUCA_EMAIL), false);
  assert.match(MAIL_SEND_SCRIPT, /send/);
  assert.equal(/\binbox\b|Full Disk/i.test(MAIL_SEND_SCRIPT), false);

  const lines = [
    '1\tLuca Meier\tphone\tmobile\t+1 555 111 2222',
    '1\tLuca Meier\temail\t\tLuca.Meier@example.invalid',
  ].join('\n');
  assert.equal(peopleFromContactLines(lines)[0].handle, '+15551112222');
  assert.equal(peopleFromContactLines(lines, { prefer: 'email' })[0].handle, LUCA_EMAIL);

  const dir = mkdtempSync(path.join(tmpdir(), 'qsiri-apps-'));
  try {
    for (const [name, source] of [
      ['notes', NOTES_CREATE_SCRIPT],
      ['reminders', REMINDERS_CREATE_SCRIPT],
      ['mail', MAIL_SEND_SCRIPT],
    ]) {
      const file = path.join(dir, `${name}.applescript`);
      writeFileSync(file, source);
      execFileSync('osacompile', ['-o', path.join(dir, `${name}.scpt`), file], { stdio: 'ignore' });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the voice repeats each action and waits for its own yes', () => {
  const source = readFileSync(path.resolve(gatewayRoot, '../ios/QSiri/VoiceSession.swift'), 'utf8');
  const gateway = readFileSync(path.resolve(gatewayRoot, '../ios/QSiri/MacGateway.swift'), 'utf8');
  const note = source.match(/create_note asks[\s\S]*?(?=\n\n    create_reminder)/);
  const reminder = source.match(/create_reminder asks[\s\S]*?(?=\n\n    send_mail)/);
  const mail = source.match(/send_mail asks[\s\S]*?(?=\n\n    open_request)/);
  assert.ok(note && reminder && mail);
  assert.match(note[0], /Ask for a title and the text/);
  assert.match(note[0], /Repeat that title and that text, then wait/);
  assert.match(note[0], /only after the user says yes to that same title and that same text/);
  assert.match(note[0], /A different note needs its own title, text, repeat, and yes/);
  assert.match(reminder[0], /If the user did not give a time, do not invent one/);
  assert.match(reminder[0], /Repeat the title, and the time when he gave one, then wait/);
  assert.match(reminder[0], /A different reminder needs its own repeat and its own yes/);
  assert.match(mail[0], /Repeat who it is for, the subject, and the text, then wait/);
  assert.match(mail[0], /looks that name up the same way an iMessage does/);
  assert.match(mail[0], /ask which person and send nothing/);
  assert.match(mail[0], /If nobody matches, say so and send nothing/);
  assert.match(mail[0], /Do not say the message was received/);
  assert.match(mail[0], /A later email needs its own repeat and its own yes/);
  assert.match(gateway, /"confirmed": true/);
  assert.match(gateway, /static let command = "notes.create"/);
  assert.match(gateway, /static let command = "reminders.create"/);
  assert.match(gateway, /static let command = "mail.send"/);
  const audio = readFileSync(path.resolve(gatewayRoot, '../ios/QSiri/AudioIO.swift'), 'utf8');
  assert.equal(source.includes('func startCapture'), false);
  assert.match(audio, /AirPods/);
});
