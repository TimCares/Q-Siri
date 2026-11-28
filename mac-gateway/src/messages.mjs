const EMAIL = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const PHONE = /^\+[1-9]\d{7,14}$/;

/**
 * Messages' published send command. The text and recipient are argv, not part of this text.
 * It addresses one participant of the iMessage account. It does not read a chat or a message.
 */
export const MESSAGES_SEND_SCRIPT = `on run argv
  if (count of argv) is not 2 then error "Messages send needs text and one recipient"
  set messageText to item 1 of argv
  set recipientHandle to item 2 of argv
  tell application "Messages"
    set imessageAccount to first account whose service type is iMessage
    send messageText to participant recipientHandle of imessageAccount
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

export function normalizeHandle(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (trimmed.includes('@')) return trimmed.toLowerCase();
  return trimmed.replace(/[\s().-]/g, '');
}

export function handleKind(value) {
  if (EMAIL.test(value)) return 'email';
  if (PHONE.test(value)) return 'phone';
  return '';
}

async function spawnOsascript(command, args) {
  const { spawn } = await import('node:child_process');
  return spawn(command, args, { stdio: 'ignore' });
}

/**
 * Calls Messages' send command. spawnImpl is injectable so tests never start Messages.
 * A zero exit means Messages accepted the request. It does not mean the other person received it.
 */
function watchMessagesChild(child) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(new Error('Messages did not return. This request was not sent again.'));
    }, 15000);
    child.on('error', () => {
      finish(new Error('Messages did not accept the request'));
    });
    child.on('close', (code) => {
      if (code === 0) {
        finish(null, {
          accepted: true,
          service: 'iMessage',
          receivedByOtherPerson: false,
        });
        return;
      }
      finish(new Error('Messages did not accept the request'));
    });
  });
}

export function invokeMessagesSend(prepared, spawnImpl = spawnOsascript) {
  const spawned = spawnImpl('osascript', [
    '-e',
    MESSAGES_SEND_SCRIPT,
    prepared.text,
    prepared.recipient,
  ]);
  if (spawned && typeof spawned.then === 'function') return spawned.then(watchMessagesChild);
  return watchMessagesChild(spawned);
}

export function createMessagesSender({ contact = '', invoke = invokeMessagesSend } = {}) {
  const named = normalizeHandle(contact);
  const contactNamed = handleKind(named) !== '';
  return {
    contactNamed,
    usesMessagesCommand: invoke === invokeMessagesSend,
    prepare(raw) {
      if (!contactNamed) throw httpError(400, 'The test contact is not named');
      if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
        throw httpError(400, 'args must be an object');
      }
      for (const key of Object.keys(raw)) {
        if (!['recipient', 'text', 'confirmed'].includes(key)) throw httpError(400, 'Unexpected arguments');
      }
      if (raw.confirmed !== true) throw httpError(400, 'Spoken confirmation is required before send');
      if (typeof raw.text !== 'string' || raw.text.length < 1 || raw.text.length > 1000 || raw.text.trim().length === 0) {
        throw httpError(400, 'Message text must be 1 to 1000 characters');
      }
      if (raw.text.includes('\0')) throw httpError(400, 'Message text is invalid');
      if (typeof raw.recipient !== 'string') throw httpError(400, 'Recipient is required');
      const recipient = normalizeHandle(raw.recipient);
      if (handleKind(recipient) === '' || recipient !== named) {
        throw httpError(400, 'Recipient does not match the named test contact');
      }
      return { recipient, text: raw.text, confirmed: true };
    },
    async send(prepared, signal) {
      if (signal?.aborted) throw abortError();
      try {
        return await invoke({ recipient: prepared.recipient, text: prepared.text });
      } catch (error) {
        if (error?.code === 'ABORT' || error?.statusCode) throw error;
        if (error?.message === 'Messages did not return. This request was not sent again.') throw error;
        throw new Error('Messages did not accept the request');
      }
    },
  };
}
