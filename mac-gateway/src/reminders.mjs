import { canonicalDateTime, wallParts } from './calendar.mjs';

const WHEN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:\d{2})?$/;

/**
 * Reminders' create command. The title, and the time when one was given, are argv.
 * It asks Reminders to make one reminder. It does not read the list back to the phone.
 */
export const REMINDERS_CREATE_SCRIPT = `on run argv
  set argc to count of argv
  if argc is not 1 and argc is not 6 then error "Reminders create needs a title, and a time only when one was given"
  set reminderTitle to item 1 of argv
  tell application "Reminders"
    if (count of lists) is 0 then error "Reminders has no list"
    set chosenList to missing value
    repeat with candidate in lists
      if name of candidate is "Reminders" then
        set chosenList to candidate
        exit repeat
      end if
    end repeat
    if chosenList is missing value then set chosenList to first list
    tell chosenList
      if argc is 6 then
        set dueDate to current date
        set day of dueDate to 1
        set year of dueDate to (item 2 of argv) as integer
        set month of dueDate to (item 3 of argv) as integer
        set day of dueDate to (item 4 of argv) as integer
        set hours of dueDate to (item 5 of argv) as integer
        set minutes of dueDate to (item 6 of argv) as integer
        set seconds of dueDate to 0
        set newReminder to make new reminder with properties {name:reminderTitle, due date:dueDate}
      else
        set newReminder to make new reminder with properties {name:reminderTitle}
      end if
      set reminderId to id of newReminder
    end tell
    return "created" & linefeed & reminderId & linefeed & (name of chosenList)
  end tell
end run
`;

function httpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function abortError() {
  const error = new Error('aborted');
  error.code = 'ABORT';
  return error;
}

function parseWhen(value) {
  if (typeof value !== 'string' || !WHEN.test(value)) {
    throw httpError(400, 'Reminder time must be an ISO-8601 datetime');
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw httpError(400, 'Reminder time must be an ISO-8601 datetime');
  const year = date.getFullYear();
  if (year < 2024 || year > 2100) throw httpError(400, 'Reminder time is out of range');
  return canonicalDateTime(date);
}

async function spawnOsascript(command, args) {
  const { spawn } = await import('node:child_process');
  return spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
}

function watchRemindersChild(child, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr?.on('data', (chunk) => {
      stderr += chunk;
    });
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(new Error('Reminders did not return. The reminder was not created again.'));
    }, timeoutMs);
    child.on('error', () => {
      finish(new Error('Reminders did not create the reminder'));
    });
    child.on('close', (code) => {
      if (code === 0) {
        const lines = stdout.trim().split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
        if (lines.length < 3 || lines[0] !== 'created') {
          finish(new Error('Reminders did not return the new reminder'));
          return;
        }
        finish(null, { reminderId: lines[1], list: lines[2] });
        return;
      }
      const detail = `${stderr} ${stdout}`.replace(/\s+/g, ' ').trim();
      if (/not authorized|(-1743)/i.test(detail)) {
        finish(new Error(`Reminders permission blocked the reminder. ${detail}`.trim()));
        return;
      }
      finish(new Error(detail ? `Reminders did not create the reminder. ${detail}` : 'Reminders did not create the reminder'));
    });
  });
}

export function invokeRemindersCreate(prepared, spawnImpl = spawnOsascript, timeoutMs = 45000) {
  const args = ['-e', REMINDERS_CREATE_SCRIPT, prepared.title];
  if (prepared.when) args.push(...wallParts(prepared.when));
  const spawned = spawnImpl('osascript', args);
  if (spawned && typeof spawned.then === 'function') {
    return spawned.then((child) => watchRemindersChild(child, timeoutMs));
  }
  return watchRemindersChild(spawned, timeoutMs);
}

export function createReminders({ invoke = invokeRemindersCreate } = {}) {
  return {
    usesRemindersCommand: invoke === invokeRemindersCreate,
    prepare(raw) {
      if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
        throw httpError(400, 'args must be an object');
      }
      for (const key of Object.keys(raw)) {
        if (!['title', 'when', 'confirmed'].includes(key)) throw httpError(400, 'Unexpected arguments');
      }
      if (raw.confirmed !== true) throw httpError(400, 'Spoken confirmation is required before creating the reminder');
      if (typeof raw.title !== 'string' || raw.title.trim().length < 1 || raw.title.trim().length > 200) {
        throw httpError(400, 'Reminder title must be 1 to 200 characters');
      }
      const title = raw.title.trim();
      if (/[\u0000-\u001f]/.test(title)) throw httpError(400, 'Reminder title is invalid');
      const prepared = { title, confirmed: true };
      if (raw.when != null) prepared.when = parseWhen(raw.when);
      return prepared;
    },
    async create(prepared, signal) {
      if (signal?.aborted) throw abortError();
      try {
        const created = await invoke({ title: prepared.title, when: prepared.when });
        const result = {
          created: true,
          reminderId: created.reminderId,
          list: created.list,
          title: prepared.title,
        };
        if (prepared.when) result.when = prepared.when;
        return result;
      } catch (error) {
        if (error?.code === 'ABORT' || error?.statusCode) throw error;
        if (error?.message === 'Reminders did not return. The reminder was not created again.') throw error;
        if (typeof error?.message === 'string' && error.message.startsWith('Reminders permission blocked')) throw error;
        if (typeof error?.message === 'string' && error.message.startsWith('Reminders did not')) throw error;
        throw new Error('Reminders did not create the reminder');
      }
    },
  };
}
