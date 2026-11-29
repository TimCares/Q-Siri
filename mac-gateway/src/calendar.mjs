const WHEN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:\d{2})?$/;
const MIN_MS = 60 * 1000;
const MAX_MS = 24 * 60 * 60 * 1000;

/**
 * Calendar's create command. The title and times are argv, not part of this text.
 * It asks Calendar to make one event. It does not read the calendar list back to the phone.
 */
export const CALENDAR_CREATE_SCRIPT = `on run argv
  if (count of argv) is not 12 then error "Calendar create needs a title, a start, and an end"
  set eventTitle to item 1 of argv
  set eventNote to item 12 of argv
  set startDate to current date
  set day of startDate to 1
  set year of startDate to (item 2 of argv) as integer
  set month of startDate to (item 3 of argv) as integer
  set day of startDate to (item 4 of argv) as integer
  set hours of startDate to (item 5 of argv) as integer
  set minutes of startDate to (item 6 of argv) as integer
  set seconds of startDate to 0
  set endDate to current date
  set day of endDate to 1
  set year of endDate to (item 7 of argv) as integer
  set month of endDate to (item 8 of argv) as integer
  set day of endDate to (item 9 of argv) as integer
  set hours of endDate to (item 10 of argv) as integer
  set minutes of endDate to (item 11 of argv) as integer
  set seconds of endDate to 0
  if application "Calendar" is not running then
    do shell script "/usr/bin/open -g -a Calendar"
    repeat 50 times
      if application "Calendar" is running then exit repeat
      delay 0.2
    end repeat
    delay 1
  end if
  tell application "Calendar"
    set chosenName to ""
    if (count of (calendars whose name is "Calendar" and writable is true)) > 0 then
      set chosenName to "Calendar"
    else if (count of (calendars whose name is "Home" and writable is true)) > 0 then
      set chosenName to "Home"
    else
      set chosenName to name of first calendar whose writable is true
    end if
    tell calendar chosenName
      if eventNote is not "" then
        set prior to events whose description is eventNote
        if (count of prior) > 0 then
          return "existing" & linefeed & (uid of item 1 of prior) & linefeed & chosenName
        end if
      end if
      set newEvent to make new event with properties {summary:eventTitle, start date:startDate, end date:endDate, description:eventNote}
      set eventUid to uid of newEvent
    end tell
    return "created" & linefeed & eventUid & linefeed & chosenName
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

function pad(value) {
  return String(value).padStart(2, '0');
}

export function canonicalDateTime(date) {
  const offsetMin = -date.getTimezoneOffset();
  const sign = offsetMin >= 0 ? '+' : '-';
  const absolute = Math.abs(offsetMin);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${pad(Math.floor(absolute / 60))}:${pad(absolute % 60)}`;
}

export function wallParts(canonical) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(canonical);
  if (!match) throw httpError(400, 'Start and end must be ISO-8601 datetimes');
  return [String(Number(match[1])), String(Number(match[2])), String(Number(match[3])), String(Number(match[4])), String(Number(match[5]))];
}

function parseWhen(value, label) {
  if (typeof value !== 'string' || !WHEN.test(value)) {
    throw httpError(400, `${label} must be an ISO-8601 datetime`);
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw httpError(400, `${label} must be an ISO-8601 datetime`);
  const year = date.getFullYear();
  if (year < 2024 || year > 2100) throw httpError(400, `${label} is out of range`);
  return date;
}

async function spawnOsascript(command, args) {
  const { spawn } = await import('node:child_process');
  return spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
}

function watchCalendarChild(child, timeoutMs) {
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
      finish(new Error('Calendar did not return. The event was not created again.'));
    }, timeoutMs);
    child.on('error', () => {
      finish(new Error('Calendar did not accept the request'));
    });
    child.on('close', (code) => {
      if (code === 0) {
        const lines = stdout.trim().split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
        if (lines.length < 3 || (lines[0] !== 'created' && lines[0] !== 'existing')) {
          finish(new Error('Calendar did not return the new event'));
          return;
        }
        finish(null, { eventId: lines[1], calendar: lines[2], alreadyPresent: lines[0] === 'existing' });
        return;
      }
      const detail = `${stderr} ${stdout}`.replace(/\s+/g, ' ').trim();
      if (/not authorized|(-1743)/i.test(detail)) {
        finish(new Error(`Calendar permission blocked the event. ${detail}`.trim()));
        return;
      }
      finish(new Error(detail ? `Calendar did not create the event. ${detail}` : 'Calendar did not create the event'));
    });
  });
}

export function invokeCalendarCreate(prepared, meta = {}, spawnImpl = spawnOsascript, timeoutMs = 45000) {
  const note = typeof meta.requestKey === 'string' ? meta.requestKey : '';
  const spawned = spawnImpl('osascript', [
    '-e',
    CALENDAR_CREATE_SCRIPT,
    prepared.title,
    ...wallParts(prepared.start),
    ...wallParts(prepared.end),
    note,
  ]);
  if (spawned && typeof spawned.then === 'function') {
    return spawned.then((child) => watchCalendarChild(child, timeoutMs));
  }
  return watchCalendarChild(spawned, timeoutMs);
}

export function createCalendar({ invoke = invokeCalendarCreate } = {}) {
  return {
    usesCalendarCommand: invoke === invokeCalendarCreate,
    prepare(raw) {
      if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
        throw httpError(400, 'args must be an object');
      }
      for (const key of Object.keys(raw)) {
        if (!['title', 'start', 'end', 'confirmed'].includes(key)) throw httpError(400, 'Unexpected arguments');
      }
      if (raw.confirmed !== true) throw httpError(400, 'Spoken confirmation is required before creating the event');
      if (typeof raw.title !== 'string' || raw.title.trim().length < 1 || raw.title.trim().length > 200) {
        throw httpError(400, 'Event title must be 1 to 200 characters');
      }
      if (/[\u0000-\u001f]/.test(raw.title)) throw httpError(400, 'Event title is invalid');
      const startDate = parseWhen(raw.start, 'Start');
      const endDate = parseWhen(raw.end, 'End');
      const span = endDate.getTime() - startDate.getTime();
      if (span < MIN_MS || span > MAX_MS) {
        throw httpError(400, 'The event must last at least a minute and at most a day');
      }
      return {
        title: raw.title.trim(),
        start: canonicalDateTime(startDate),
        end: canonicalDateTime(endDate),
        confirmed: true,
      };
    },
    async create(prepared, signal, meta) {
      if (signal?.aborted) throw abortError();
      try {
        const created = await invoke(
          { title: prepared.title, start: prepared.start, end: prepared.end },
          { requestKey: meta?.requestKey ?? '' },
        );
        return {
          created: created.alreadyPresent !== true,
          alreadyPresent: created.alreadyPresent === true,
          calendar: created.calendar,
          eventId: created.eventId,
          title: prepared.title,
          start: prepared.start,
          end: prepared.end,
        };
      } catch (error) {
        if (error?.code === 'ABORT' || error?.statusCode) throw error;
        if (error?.message === 'Calendar did not return. The event was not created again.') throw error;
        if (typeof error?.message === 'string' && error.message.startsWith('Calendar permission blocked')) throw error;
        if (typeof error?.message === 'string' && error.message.startsWith('Calendar did not')) throw error;
        throw new Error('Calendar did not create the event');
      }
    },
  };
}
