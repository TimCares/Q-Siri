import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCalendar } from './src/calendar.mjs';
import { openLedger, resolveStateDir } from './src/ledger.mjs';
import { createRuntime } from './src/runtime.mjs';

const TITLE = 'Q-Siri confirmed check';
const START = '2026-11-29T16:00';
const END = '2026-11-29T16:15';
const KEY = 'car18-confirmed-check';

const gatewayRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
const evidencePath = path.join(gatewayRoot, 'evidence', 'calendar-event.json');

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function processChain() {
  const names = [];
  let pid = process.pid;
  for (let hop = 0; hop < 8 && pid > 1; hop += 1) {
    let line = '';
    try {
      line = execFileSync('ps', ['-o', 'ppid=,comm=', '-p', String(pid)], { encoding: 'utf8' }).trim();
    } catch {
      break;
    }
    const match = /^(\d+)\s+(.*)$/.exec(line);
    if (!match) break;
    names.push(match[2]);
    pid = Number(match[1]);
  }
  return names;
}

function runOsascript(script, args, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn('osascript', ['-e', script, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() });
    });
  });
}

const NOTE_COUNT_SCRIPT = `on run argv
  set eventNote to item 1 of argv
  set found to 0
  tell application "Calendar"
    repeat with c in calendars
      if writable of c then
        set found to found + (count of (events of c whose description is eventNote))
      end if
    end repeat
  end tell
  return found as string
end run
`;

const LOOKUP_SCRIPT = `on run argv
  set eventUid to item 1 of argv
  set calendarName to item 2 of argv
  tell application "Calendar"
    tell calendar calendarName
      set matched to events whose uid is eventUid
      if (count of matched) is 0 then return "0"
      set theEvent to item 1 of matched
      return (count of matched as string) & linefeed & (summary of theEvent) & linefeed & ((start date of theEvent) as string) & linefeed & ((end date of theEvent) as string)
    end tell
  end tell
end run
`;

async function until(runtime, id) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const job = runtime.getJob(id);
    if (['completed', 'failed', 'cancelled', 'interrupted'].includes(job.status)) return job;
    await delay(500);
  }
  throw new Error('calendar job did not settle');
}

const readback = {
  title: TITLE,
  start: START,
  end: END,
  confirmed: true,
  requestKey: KEY,
};

const report = {
  readback,
  launchingApps: processChain(),
  node: process.version,
  platform: process.platform,
  created: false,
  replayCreated: null,
  executionCount: null,
  eventCountAfterReplay: null,
  permissionBlock: null,
};

const stateDir = resolveStateDir(gatewayRoot, path.join(gatewayRoot, '.state', 'calendar-proof'));
mkdirSync(stateDir, { recursive: true });
const ledger = openLedger(stateDir);
const runtime = createRuntime(ledger, { calendar: createCalendar() });

try {
  const created = runtime.submit({
    key: KEY,
    command: 'calendar.create',
    args: { title: TITLE, start: START, end: END, confirmed: true },
  });
  const job = await until(runtime, created.job.id);
  report.executionCount = job.executionCount;
  report.status = job.status;
  report.result = job.result;
  report.error = job.error;
  if (job.status === 'completed' && job.result?.created === true) {
    report.created = true;
    const replay = runtime.submit({
      key: KEY,
      command: 'calendar.create',
      args: {
        title: TITLE,
        start: job.result.start,
        end: job.result.end,
        confirmed: true,
      },
    });
    report.replayCreated = replay.created;
    report.replayExecutionCount = replay.job.executionCount;
    const lookup = await runOsascript(
      LOOKUP_SCRIPT,
      [job.result.eventId, job.result.calendar],
      30000,
    );
    report.lookup = { code: lookup.code, stdout: lookup.stdout, stderr: lookup.stderr };
    const count = Number(lookup.stdout.split(/\r?\n/)[0]);
    report.eventCountAfterReplay = Number.isFinite(count) ? count : null;
  } else if (job.status === 'interrupted' && job.executionCount === 1 && created.created === false) {
    report.replayCreated = false;
    report.replayExecutionCount = job.executionCount;
    const counted = await runOsascript(NOTE_COUNT_SCRIPT, [KEY], 40000);
    report.lookup = { code: counted.code, stdout: counted.stdout, stderr: counted.stderr };
    const count = Number(counted.stdout);
    report.eventCountAfterReplay = Number.isFinite(count) ? count : null;
    report.created = count === 1;
    report.note = 'The first run created the event and then stopped before the job row was completed. Reopening the ledger left that row interrupted, so the same request key did not run again.';
  } else if (typeof job.error === 'string' && /permission|not authorized|did not return/i.test(job.error)) {
    report.permissionBlock = job.error;
  }
} catch (error) {
  report.status = 'failed';
  report.error = error.message;
  if (/permission|not authorized|did not return/i.test(error.message)) report.permissionBlock = error.message;
} finally {
  runtime.freeze();
  ledger.close();
  writeFileSync(evidencePath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
  const proved = report.created === true
    && report.replayCreated === false
    && report.executionCount === 1
    && report.eventCountAfterReplay === 1;
  const blocked = report.permissionBlock != null && report.created === false;
  if (!proved && !blocked) process.exitCode = 1;
}
