import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertBindAllowed } from './bind.mjs';
import { openLedger, resolveStateDir } from './ledger.mjs';
import { createRuntime } from './runtime.mjs';
import { createLiveMinter } from './live-token.mjs';
import { createCalendar } from './calendar.mjs';
import { createMailSender } from './mail.mjs';
import { createMessagesSender } from './messages.mjs';
import { createNotes } from './notes.mjs';
import { createReminders } from './reminders.mjs';
import { createOpenRequest } from './open-request.mjs';
import { startServer } from './server.mjs';

const gatewayRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function fail(message) {
  console.error(message);
  process.exit(1);
}

function integerEnv(name, fallback, min, max) {
  const raw = process.env[name];
  if (raw == null || raw === '') return fallback;
  if (!/^\d+$/.test(raw)) fail(`${name} must be an integer`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) fail(`${name} is out of range`);
  return value;
}

const token = process.env.QSIRI_GATEWAY_TOKEN ?? '';
if (token.length < 16) {
  fail('Set QSIRI_GATEWAY_TOKEN in the environment to at least 16 characters. Do not store it in the repository.');
}

const host = process.env.QSIRI_GATEWAY_HOST ?? '127.0.0.1';
const port = integerEnv('QSIRI_GATEWAY_PORT', 8787, 0, 65535);
const allowRemote = process.env.QSIRI_GATEWAY_ALLOW_REMOTE === '1';
try {
  assertBindAllowed(host, allowRemote);
} catch (error) {
  fail(error.message);
}

const maxRunning = integerEnv('QSIRI_GATEWAY_MAX_RUNNING', 2, 1, 8);
const maxQueued = integerEnv('QSIRI_GATEWAY_MAX_QUEUED', 4, 1, 32);

let stateDir;
try {
  stateDir = resolveStateDir(gatewayRoot, process.env.QSIRI_GATEWAY_STATE_DIR);
} catch (error) {
  fail(error.message);
}

let ledger;
try {
  ledger = openLedger(stateDir, { maxRunning, maxQueued });
} catch (error) {
  fail(error.message);
}

const messages = createMessagesSender();
const repoRoot = path.resolve(gatewayRoot, '..');
const hindsightUrl = process.env.QSIRI_HINDSIGHT_URL ?? null;
const calendar = createCalendar();
const notes = createNotes();
const reminders = createReminders();
const mail = createMailSender();
const runtime = createRuntime(ledger, {
  messages,
  calendar,
  notes,
  reminders,
  mail,
  requests: createOpenRequest({ repoRoot, ompRoot: process.env.QSIRI_OMP_ROOT ?? '' }),
  hindsightUrl,
});
const liveMinter = createLiveMinter({ apiKey: process.env.QSIRI_GEMINI_API_KEY ?? '', hindsightUrl });
const server = startServer({
  host,
  port,
  token,
  runtime,
  mintLiveToken: (body) => liveMinter.mint(body),
});
server.on('listening', () => {
  const address = server.address();
  console.log(JSON.stringify({
    ready: true,
    host: address.address,
    port: address.port,
    maxRunning,
    maxQueued,
    geminiKeyConfigured: liveMinter.configured,
    imessageAddressBook: messages.usesAddressBook,
    calendarCommand: calendar.usesCalendarCommand,
    notesCommand: notes.usesNotesCommand,
    remindersCommand: reminders.usesRemindersCommand,
    mailCommand: mail.usesMailCommand,
  }));
});
server.on('error', (error) => {
  fail(error.message);
});

function shutdown() {
  runtime.freeze();
  server.close();
  try { ledger.close(); } catch { /* process is exiting */ }
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
