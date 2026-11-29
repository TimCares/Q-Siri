import {
  handleKind,
  loadAddressBook,
  matchContacts,
  normalizeHandle,
} from './messages.mjs';

/**
 * Mail's send command. The address, subject, and text are argv, not part of this text.
 * A return means Mail accepted the request. It does not mean the message was received.
 */
export const MAIL_SEND_SCRIPT = `on run argv
  if (count of argv) is not 3 then error "Mail send needs who it is for, a subject, and the text"
  set recipientAddress to item 1 of argv
  set messageSubject to item 2 of argv
  set messageBody to item 3 of argv
  tell application "Mail"
    set newMessage to make new outgoing message with properties {subject:messageSubject, content:messageBody, visible:false}
    tell newMessage
      make new to recipient at end of to recipients with properties {address:recipientAddress}
      send
    end tell
  end tell
  return "accepted"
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
  const counts = new Map();
  for (const person of matches) {
    counts.set(person.name, (counts.get(person.name) ?? 0) + 1);
  }
  return matches
    .map((person) => (
      counts.get(person.name) > 1 && person.handle
        ? `${person.name} (${person.handle})`
        : person.name
    ))
    .sort((left, right) => left.localeCompare(right, 'en'));
}

function loadMailAddresses(query) {
  return loadAddressBook(query, undefined, { prefer: 'email' });
}

async function spawnOsascript(command, args) {
  const { spawn } = await import('node:child_process');
  return spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
}

function watchMailChild(child, timeoutMs) {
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
      finish(new Error('Mail did not return. This request was not sent again.'));
    }, timeoutMs);
    child.on('error', () => {
      finish(new Error('Mail did not accept the request'));
    });
    child.on('close', (code) => {
      if (code === 0 && stdout.includes('accepted')) {
        finish(null, { accepted: true });
        return;
      }
      const detail = `${stderr} ${stdout}`.replace(/\s+/g, ' ').trim();
      if (/not authorized|(-1743)/i.test(detail)) {
        finish(new Error(`Mail permission blocked the message. ${detail}`.trim()));
        return;
      }
      finish(new Error('Mail did not accept the request'));
    });
  });
}

export function invokeMailSend(prepared, spawnImpl = spawnOsascript, timeoutMs = 45000) {
  const spawned = spawnImpl('osascript', [
    '-e',
    MAIL_SEND_SCRIPT,
    prepared.address,
    prepared.subject,
    prepared.text,
  ]);
  if (spawned && typeof spawned.then === 'function') {
    return spawned.then((child) => watchMailChild(child, timeoutMs));
  }
  return watchMailChild(spawned, timeoutMs);
}

export function createMailSender({
  contacts,
  lookup,
  invoke = invokeMailSend,
} = {}) {
  const directory = contacts ?? null;
  const usesAddressBook = directory == null && lookup == null;
  const find = lookup ?? (
    directory != null
      ? (query) => matchContacts(directory, query)
      : (query) => loadMailAddresses(query)
  );
  return {
    usesAddressBook,
    usesMailCommand: invoke === invokeMailSend,
    prepare(raw) {
      if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
        throw httpError(400, 'args must be an object');
      }
      for (const key of Object.keys(raw)) {
        if (!['recipient', 'subject', 'text', 'confirmed', 'contactName', 'handle'].includes(key)) {
          throw httpError(400, 'Unexpected arguments');
        }
      }
      if (raw.confirmed !== true) throw httpError(400, 'Spoken confirmation is required before send');
      if (typeof raw.subject !== 'string' || raw.subject.trim().length < 1 || raw.subject.trim().length > 200) {
        throw httpError(400, 'Mail subject must be 1 to 200 characters');
      }
      const subject = raw.subject.trim();
      if (/[\u0000-\u001f]/.test(subject)) throw httpError(400, 'Mail subject is invalid');
      if (typeof raw.text !== 'string' || raw.text.length < 1 || raw.text.length > 8000 || raw.text.trim().length === 0) {
        throw httpError(400, 'Mail text must be 1 to 8000 characters');
      }
      if (raw.text.includes('\0')) throw httpError(400, 'Mail text is invalid');
      if (typeof raw.recipient !== 'string' || raw.recipient.trim().length === 0 || raw.recipient.trim().length > 120) {
        throw httpError(400, 'Recipient is required');
      }
      if (raw.recipient.includes('\0')) throw httpError(400, 'Recipient is invalid');
      const query = raw.recipient.trim();
      let people;
      try {
        people = find(query);
      } catch (error) {
        if (error?.statusCode) throw error;
        throw httpError(400, 'Contacts could not be read. Nothing was sent.');
      }
      const matches = matchContacts(people, query);
      if (matches.length === 0) {
        throw httpError(400, `Nobody matches "${query}". Nothing was sent.`);
      }
      if (matches.length > 1) {
        throw httpError(400, `Several contacts match "${query}": ${labelsFor(matches).join(', ')}. Ask which one. Nothing was sent.`);
      }
      const person = matches[0];
      const handle = normalizeHandle(person.handle);
      if (handleKind(handle) !== 'email') {
        throw httpError(400, `${person.name} has no email address. Nothing was sent.`);
      }
      if (typeof raw.handle === 'string' && raw.handle.length > 0 && normalizeHandle(raw.handle) !== handle) {
        throw httpError(400, 'That contact no longer matches. Nothing was sent.');
      }
      return {
        recipient: query,
        subject,
        text: raw.text,
        confirmed: true,
        contactName: person.name,
        handle,
      };
    },
    async send(prepared, signal) {
      if (signal?.aborted) throw abortError();
      if (handleKind(prepared?.handle) !== 'email') throw new Error('Mail did not accept the request');
      try {
        const sent = await invoke({
          address: prepared.handle,
          subject: prepared.subject,
          text: prepared.text,
        });
        return {
          accepted: sent?.accepted === true,
          received: false,
          recipient: prepared.contactName,
          address: prepared.handle,
          subject: prepared.subject,
        };
      } catch (error) {
        if (error?.code === 'ABORT' || error?.statusCode) throw error;
        if (error?.message === 'Mail did not return. This request was not sent again.') throw error;
        if (typeof error?.message === 'string' && error.message.startsWith('Mail permission blocked')) throw error;
        throw new Error('Mail did not accept the request');
      }
    },
  };
}
