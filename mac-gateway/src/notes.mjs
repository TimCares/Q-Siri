/**
 * Notes' create command. The title and text are argv, not part of this text.
 * It asks Notes to make one note. It does not read notes back to the phone.
 */
export const NOTES_CREATE_SCRIPT = `on run argv
  if (count of argv) is not 2 then error "Notes create needs a title and the text"
  set noteTitle to item 1 of argv
  set noteBody to item 2 of argv
  tell application "Notes"
    set chosenFolder to missing value
    repeat with acct in accounts
      try
        if name of acct is "iCloud" then
          set chosenFolder to folder "Notes" of acct
          exit repeat
        end if
      end try
    end repeat
    if chosenFolder is missing value then
      set chosenFolder to folder "Notes" of first account
    end if
    set newNote to make new note at chosenFolder with properties {name:noteTitle, body:noteBody}
    return "created" & linefeed & (id of newNote) & linefeed & (name of chosenFolder)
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

export function noteHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\r\n|\n|\r/g, '<br>');
}

function cleanField(value, label, max) {
  if (typeof value !== 'string' || value.trim().length < 1 || value.trim().length > max) {
    throw httpError(400, `${label} must be 1 to ${max} characters`);
  }
  if (value.includes('\0')) throw httpError(400, `${label} is invalid`);
  return value.trim();
}

async function spawnOsascript(command, args) {
  const { spawn } = await import('node:child_process');
  return spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
}

function watchNotesChild(child, timeoutMs) {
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
      finish(new Error('Notes did not return. The note was not created again.'));
    }, timeoutMs);
    child.on('error', () => {
      finish(new Error('Notes did not create the note'));
    });
    child.on('close', (code) => {
      if (code === 0) {
        const lines = stdout.trim().split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
        if (lines.length < 3 || lines[0] !== 'created') {
          finish(new Error('Notes did not return the new note'));
          return;
        }
        finish(null, { noteId: lines[1], folder: lines[2] });
        return;
      }
      const detail = `${stderr} ${stdout}`.replace(/\s+/g, ' ').trim();
      if (/not authorized|(-1743)/i.test(detail)) {
        finish(new Error(`Notes permission blocked the note. ${detail}`.trim()));
        return;
      }
      finish(new Error(detail ? `Notes did not create the note. ${detail}` : 'Notes did not create the note'));
    });
  });
}

export function invokeNotesCreate(prepared, spawnImpl = spawnOsascript, timeoutMs = 45000) {
  const spawned = spawnImpl('osascript', [
    '-e',
    NOTES_CREATE_SCRIPT,
    prepared.title,
    noteHtml(prepared.text),
  ]);
  if (spawned && typeof spawned.then === 'function') {
    return spawned.then((child) => watchNotesChild(child, timeoutMs));
  }
  return watchNotesChild(spawned, timeoutMs);
}

export function createNotes({ invoke = invokeNotesCreate } = {}) {
  return {
    usesNotesCommand: invoke === invokeNotesCreate,
    prepare(raw) {
      if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
        throw httpError(400, 'args must be an object');
      }
      for (const key of Object.keys(raw)) {
        if (!['title', 'text', 'confirmed'].includes(key)) throw httpError(400, 'Unexpected arguments');
      }
      if (raw.confirmed !== true) throw httpError(400, 'Spoken confirmation is required before creating the note');
      const title = cleanField(raw.title, 'Note title', 200);
      if (/[\u0000-\u001f]/.test(title)) throw httpError(400, 'Note title is invalid');
      if (typeof raw.text !== 'string' || raw.text.trim().length < 1 || raw.text.length > 8000) {
        throw httpError(400, 'Note text must be 1 to 8000 characters');
      }
      if (raw.text.includes('\0')) throw httpError(400, 'Note text is invalid');
      return { title, text: raw.text, confirmed: true };
    },
    async create(prepared, signal) {
      if (signal?.aborted) throw abortError();
      try {
        const created = await invoke({ title: prepared.title, text: prepared.text });
        return {
          created: true,
          noteId: created.noteId,
          folder: created.folder,
          title: prepared.title,
        };
      } catch (error) {
        if (error?.code === 'ABORT' || error?.statusCode) throw error;
        if (error?.message === 'Notes did not return. The note was not created again.') throw error;
        if (typeof error?.message === 'string' && error.message.startsWith('Notes permission blocked')) throw error;
        if (typeof error?.message === 'string' && error.message.startsWith('Notes did not')) throw error;
        throw new Error('Notes did not create the note');
      }
    },
  };
}
