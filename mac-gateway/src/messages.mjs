import { createContactsDirectory, handleKind, normalizeHandle } from './contacts.mjs';

const PREPARE_KEYS = new Set(['contactId', 'text', 'confirmed', 'contactName', 'handle', 'label', 'recipient']);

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

function labelsFor(matches) {
  return matches.map((person) => person.label);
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

export function createMessagesSender({
  contact,
  contacts,
  lookup,
  directory,
  invoke = invokeMessagesSend,
} = {}) {
  const book = directory ?? createContactsDirectory({ contact, contacts, lookup });
  return {
    usesAddressBook: book.usesAddressBook,
    usesMessagesCommand: invoke === invokeMessagesSend,
    prepareLookup(raw) {
      return book.prepareLookup(raw);
    },
    lookup(prepared, signal) {
      return book.lookup(prepared, signal);
    },
    prepare(raw) {
      if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
        throw httpError(400, 'args must be an object');
      }
      for (const key of Object.keys(raw)) {
        if (!PREPARE_KEYS.has(key)) throw httpError(400, 'Unexpected arguments');
      }
      if (raw.confirmed !== true) throw httpError(400, 'Spoken confirmation is required before send');
      if (typeof raw.text !== 'string' || raw.text.length < 1 || raw.text.length > 1000 || raw.text.trim().length === 0) {
        throw httpError(400, 'Message text must be 1 to 1000 characters');
      }
      if (raw.text.includes('\0')) throw httpError(400, 'Message text is invalid');
      const contactId = typeof raw.contactId === 'string' ? raw.contactId.trim() : '';
      const recipient = typeof raw.recipient === 'string' ? raw.recipient.trim() : '';
      if (!contactId) {
        if (recipient) {
          let matches;
          try {
            matches = book.findByName(recipient);
          } catch (error) {
            if (error?.statusCode) throw error;
            throw httpError(400, 'Contacts could not be read. Nothing was sent.');
          }
          if (matches.length === 0) {
            throw httpError(400, `Nobody matches "${recipient}". Nothing was sent.`);
          }
          if (matches.length > 1) {
            throw httpError(400, `A name is not enough when several contacts match "${recipient}": ${labelsFor(matches).join('; ')}. Nothing was sent.`);
          }
        }
        throw httpError(400, 'Send needs the contact id from lookup. Nothing was sent.');
      }
      if (contactId.length > 200 || /[\0\r\n]/.test(contactId)) {
        throw httpError(400, 'Contact id is invalid');
      }
      let person;
      try {
        person = book.findById(contactId);
      } catch (error) {
        if (error?.statusCode) throw error;
        throw httpError(400, 'Contacts could not be read. Nothing was sent.');
      }
      if (!person) throw httpError(400, 'That contact was not found. Nothing was sent.');
      const handle = normalizeHandle(person.handle);
      if (handleKind(handle) === '') {
        throw httpError(400, `${person.name} has no iMessage address. Nothing was sent.`);
      }
      if (typeof raw.handle === 'string' && raw.handle.length > 0 && normalizeHandle(raw.handle) !== handle) {
        throw httpError(400, 'That contact no longer matches. Nothing was sent.');
      }
      if (recipient) {
        const named = book.findByName(recipient);
        const samePerson = named.some((match) => match.id === person.id) || normalizeHandle(recipient) === handle;
        if (!samePerson) throw httpError(400, 'That contact no longer matches. Nothing was sent.');
      }
      return {
        contactId: person.id,
        text: raw.text,
        confirmed: true,
        contactName: person.name,
        handle,
        label: person.label,
      };
    },
    async send(prepared, signal) {
      if (signal?.aborted) throw abortError();
      if (handleKind(prepared?.handle) === '') throw new Error('Messages did not accept the request');
      try {
        return await invoke({ recipient: prepared.handle, text: prepared.text });
      } catch (error) {
        if (error?.code === 'ABORT' || error?.statusCode) throw error;
        if (error?.message === 'Messages did not return. This request was not sent again.') throw error;
        throw new Error('Messages did not accept the request');
      }
    },
  };
}
