import { execFileSync } from 'node:child_process';

const EMAIL = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const PHONE = /^\+[1-9]\d{7,14}$/;
const PREPARE_KEYS = new Set(['recipient', 'text', 'confirmed', 'contactName', 'handle']);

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

/**
 * Reads matching people from Contacts. The name is argv, not part of this text.
 * It does not talk to Messages.
 */
export const CONTACTS_LOOKUP_SCRIPT = `on run argv
  if (count of argv) is not 1 then error "Contacts lookup needs one name"
  set queryText to item 1 of argv
  set resultLines to {}
  tell application "Contacts"
    set matchedPeople to {}
    ignoring case
      set matchedPeople to (every person whose name contains queryText)
    end ignoring
    set personIndex to 0
    repeat with p in matchedPeople
      set personIndex to personIndex + 1
      set personId to personIndex as text
      set personName to my clean(name of p as text)
      set emitted to 0
      repeat with phoneRef in phones of p
        set phoneValue to my clean(value of phoneRef as text)
        set phoneLabel to ""
        try
          set phoneLabel to my clean(label of phoneRef as text)
        end try
        set end of resultLines to personId & tab & personName & tab & "phone" & tab & phoneLabel & tab & phoneValue
        set emitted to emitted + 1
      end repeat
      repeat with emailRef in emails of p
        set emailValue to my clean(value of emailRef as text)
        set end of resultLines to personId & tab & personName & tab & "email" & tab & "" & tab & emailValue
        set emitted to emitted + 1
      end repeat
      if emitted is 0 then set end of resultLines to personId & tab & personName & tab & "none" & tab & "" & tab & ""
    end repeat
  end tell
  set AppleScript's text item delimiters to linefeed
  set output to resultLines as text
  set AppleScript's text item delimiters to ""
  return output
end run

on clean(value)
  set cleaned to my replace(value, tab, " ")
  set cleaned to my replace(cleaned, linefeed, " ")
  set cleaned to my replace(cleaned, return, " ")
  return cleaned
end clean

on replace(source, search, replacement)
  set AppleScript's text item delimiters to search
  set parts to text items of source
  set AppleScript's text item delimiters to replacement
  set replaced to parts as text
  set AppleScript's text item delimiters to ""
  return replaced
end replace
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
  let phone = trimmed.replace(/[\s().-]/g, '');
  if (phone.startsWith('00')) phone = `+${phone.slice(2)}`;
  return phone;
}

export function handleKind(value) {
  if (EMAIL.test(value)) return 'email';
  if (PHONE.test(value)) return 'phone';
  return '';
}

export function foldName(value) {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLocaleLowerCase('en')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function chooseHandle(entries) {
  const phones = [];
  const emails = [];
  for (const entry of entries ?? []) {
    const normalized = normalizeHandle(entry?.value);
    if (entry?.kind === 'phone' && handleKind(normalized) === 'phone') {
      phones.push({ label: String(entry.label ?? ''), handle: normalized });
    } else if (entry?.kind === 'email' && handleKind(normalized) === 'email') {
      emails.push(normalized);
    }
  }
  const mobile = phones.find((phone) => /mobile|iphone|cell/i.test(phone.label));
  if (mobile) return mobile.handle;
  if (phones.length > 0) return phones[0].handle;
  if (emails.length > 0) return emails[0];
  return '';
}

export function chooseEmail(entries) {
  for (const entry of entries ?? []) {
    const normalized = normalizeHandle(entry?.value);
    if (entry?.kind === 'email' && handleKind(normalized) === 'email') return normalized;
  }
  return '';
}

export function peopleFromContactLines(text, options = {}) {
  const preferEmail = options.prefer === 'email';
  const grouped = new Map();
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    if (parts.length < 5) continue;
    const [id, name, kind, label, ...rest] = parts;
    const personName = name.trim();
    if (!id || !personName) continue;
    if (!grouped.has(id)) grouped.set(id, { name: personName, entries: [] });
    grouped.get(id).entries.push({ kind, label, value: rest.join('\t') });
  }
  const people = [];
  for (const [id, group] of grouped) {
    const handle = preferEmail ? chooseEmail(group.entries) : chooseHandle(group.entries);
    people.push({ id, name: group.name, handle });
  }
  return people;
}

export function matchContacts(people, query) {
  const list = Array.isArray(people) ? people : [];
  const trimmed = typeof query === 'string' ? query.trim() : '';
  if (!trimmed) return [];
  const handle = normalizeHandle(trimmed);
  if (handleKind(handle)) {
    return list.filter((person) => normalizeHandle(person.handle) === handle);
  }
  const tokens = foldName(trimmed).split(' ').filter(Boolean);
  if (tokens.length === 0) return [];
  return list.filter((person) => {
    const nameTokens = new Set(foldName(person.name).split(' ').filter(Boolean));
    return tokens.every((token) => nameTokens.has(token));
  });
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

function runOsascript(command, args) {
  return execFileSync(command, args, {
    encoding: 'utf8',
    timeout: 15000,
    maxBuffer: 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export function loadAddressBook(query, run = runOsascript, options = {}) {
  const execute = typeof run === 'function' ? run : runOsascript;
  const name = typeof query === 'string' ? query.trim() : '';
  if (!name) return [];
  let stdout;
  try {
    stdout = execute('osascript', ['-e', CONTACTS_LOOKUP_SCRIPT, name]);
  } catch (error) {
    if (error?.statusCode) throw error;
    throw httpError(400, 'Contacts could not be read. Nothing was sent.');
  }
  return peopleFromContactLines(stdout, options);
}

function fixtureFromContact(contact) {
  if (typeof contact !== 'string') return [];
  const named = normalizeHandle(contact);
  if (!named || handleKind(named) === '') return [];
  return [{ id: 'fixture', name: named, handle: named }];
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
  invoke = invokeMessagesSend,
} = {}) {
  const directory = contacts ?? (contact !== undefined ? fixtureFromContact(contact) : null);
  const usesAddressBook = directory == null && lookup == null;
  const find = lookup ?? (
    directory != null
      ? (query) => matchContacts(directory, query)
      : (query) => loadAddressBook(query)
  );
  return {
    usesAddressBook,
    usesMessagesCommand: invoke === invokeMessagesSend,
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
      if (handleKind(handle) === '') {
        throw httpError(400, `${person.name} has no iMessage address. Nothing was sent.`);
      }
      if (typeof raw.handle === 'string' && raw.handle.length > 0 && normalizeHandle(raw.handle) !== handle) {
        throw httpError(400, 'That contact no longer matches. Nothing was sent.');
      }
      return {
        recipient: query,
        text: raw.text,
        confirmed: true,
        contactName: person.name,
        handle,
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
