import { execFileSync } from 'node:child_process';

const EMAIL = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const PHONE = /^\+[1-9]\d{7,14}$/;

const CONTACTS_HANDLERS = `on emitPeople(matchedPeople)
  set resultLines to {}
  repeat with p in matchedPeople
    set personId to my clean(id of p as text)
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
    set companyValue to ""
    try
      set companyValue to my clean(organization of p as text)
    end try
    if companyValue is not "" then
      set end of resultLines to personId & tab & personName & tab & "company" & tab & "" & tab & companyValue
      set emitted to emitted + 1
    end if
    if emitted is 0 then set end of resultLines to personId & tab & personName & tab & "none" & tab & "" & tab & ""
  end repeat
  set AppleScript's text item delimiters to linefeed
  set output to resultLines as text
  set AppleScript's text item delimiters to ""
  return output
end emitPeople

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

/**
 * Reads matching people from Contacts. The name is argv, not part of this text.
 * The id is the contact's own id. It does not talk to Messages or Mail.
 */
export const CONTACTS_LOOKUP_SCRIPT = `on run argv
  if (count of argv) is not 1 then error "Contacts lookup needs one name"
  set queryText to item 1 of argv
  tell application "Contacts"
    set matchedPeople to {}
    ignoring case
      set matchedPeople to (every person whose name contains queryText)
    end ignoring
  end tell
  return my emitPeople(matchedPeople)
end run

${CONTACTS_HANDLERS}`;

/**
 * Reads one person by the id Contacts already assigned. The id is argv.
 * It does not talk to Messages or Mail.
 */
export const CONTACTS_ID_SCRIPT = `on run argv
  if (count of argv) is not 1 then error "Contacts lookup needs one id"
  set queryId to item 1 of argv
  tell application "Contacts"
    set matchedPeople to (every person whose id is queryId)
  end tell
  return my emitPeople(matchedPeople)
end run

${CONTACTS_HANDLERS}`;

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

function blankPerson(id, name) {
  return {
    id,
    name,
    handle: '',
    phone: '',
    email: '',
    company: '',
  };
}

function personFromEntries(id, name, entries) {
  const person = blankPerson(id, name);
  person.handle = chooseHandle(entries);
  if (handleKind(person.handle) === 'phone') person.phone = person.handle;
  if (handleKind(person.handle) === 'email') person.email = person.handle;
  for (const entry of entries) {
    if (entry.kind === 'company') {
      const company = String(entry.value ?? '').trim();
      if (company && !person.company) person.company = company;
    } else if (entry.kind === 'phone' && !person.phone) {
      const phone = normalizeHandle(entry.value);
      if (handleKind(phone) === 'phone') person.phone = phone;
    } else if (entry.kind === 'email' && !person.email) {
      const email = normalizeHandle(entry.value);
      if (handleKind(email) === 'email') person.email = email;
    }
  }
  if (!person.handle) person.handle = person.phone || person.email;
  return person;
}

function baseLabel(person) {
  const distinguisher = person.phone || person.email || person.company;
  return distinguisher ? `${person.name}, ${distinguisher}` : person.name;
}

function richLabel(person) {
  const parts = [person.phone, person.email, person.company].filter(Boolean);
  return parts.length > 0 ? `${person.name}, ${parts.join(', ')}` : person.name;
}

export function assignDistinctLabels(people) {
  const labeled = people.map((person) => ({ ...person, label: baseLabel(person) }));
  const counts = new Map();
  for (const person of labeled) {
    counts.set(person.label, (counts.get(person.label) ?? 0) + 1);
  }
  return labeled.map((person) => (
    counts.get(person.label) > 1
      ? { ...person, label: richLabel(person) }
      : person
  ));
}

export function peopleFromContactLines(text) {
  const grouped = new Map();
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    if (parts.length < 5) continue;
    const [id, name, kind, label, ...rest] = parts;
    const personId = id.trim();
    const personName = name.trim();
    if (!personId || !personName) continue;
    if (!grouped.has(personId)) grouped.set(personId, { name: personName, entries: [] });
    grouped.get(personId).entries.push({ kind, label, value: rest.join('\t') });
  }
  const people = [];
  for (const [id, group] of grouped) {
    people.push(personFromEntries(id, group.name, group.entries));
  }
  return assignDistinctLabels(people);
}

export function normalizeDirectoryPerson(person) {
  if (person == null || typeof person !== 'object') return null;
  const id = String(person.id ?? '').trim();
  const name = String(person.name ?? '').trim();
  if (!id || !name) return null;
  if (Array.isArray(person.entries)) return personFromEntries(id, name, person.entries);
  const next = blankPerson(id, name);
  const phone = normalizeHandle(person.phone ?? '');
  const email = normalizeHandle(person.email ?? '');
  const handle = normalizeHandle(person.handle ?? '');
  if (handleKind(phone) === 'phone') next.phone = phone;
  if (handleKind(email) === 'email') next.email = email;
  next.company = String(person.company ?? '').trim();
  if (handleKind(handle) === 'phone') next.phone = next.phone || handle;
  if (handleKind(handle) === 'email') next.email = next.email || handle;
  if (handleKind(handle) !== '') next.handle = handle;
  else next.handle = next.phone || next.email;
  return next;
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

function runOsascript(command, args) {
  return execFileSync(command, args, {
    encoding: 'utf8',
    timeout: 15000,
    maxBuffer: 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function readContacts(script, query, run, failureMessage) {
  const value = typeof query === 'string' ? query.trim() : '';
  if (!value) return [];
  let stdout;
  try {
    stdout = run('osascript', ['-e', script, value]);
  } catch (error) {
    if (error?.statusCode) throw error;
    throw httpError(400, failureMessage);
  }
  return peopleFromContactLines(stdout);
}

export function loadAddressBook(query, run = runOsascript) {
  return readContacts(CONTACTS_LOOKUP_SCRIPT, query, run, 'Contacts could not be read.');
}

export function loadContactById(id, run = runOsascript) {
  return readContacts(CONTACTS_ID_SCRIPT, id, run, 'Contacts could not be read. Nothing was sent.');
}

function fixtureFromContact(contact) {
  if (typeof contact !== 'string') return [];
  const named = normalizeHandle(contact);
  if (!named || handleKind(named) === '') return [];
  return [normalizeDirectoryPerson({ id: 'fixture', name: named, handle: named })];
}

function asPeople(value) {
  if (typeof value === 'string') return peopleFromContactLines(value);
  if (!Array.isArray(value)) return [];
  return assignDistinctLabels(value.map(normalizeDirectoryPerson).filter(Boolean));
}

function sorted(people) {
  return [...people].sort((left, right) => left.label.localeCompare(right.label, 'en'));
}

export function lookupSummary(query, matches) {
  const shown = matches.map((person) => ({
    id: person.id,
    name: person.name,
    label: person.label,
  }));
  let summary;
  if (shown.length === 0) summary = `Nobody matches "${query}".`;
  else if (shown.length === 1) summary = `One contact matches: ${shown[0].label}.`;
  else summary = `Several contacts match: ${shown.map((person) => person.label).join('; ')}.`;
  return {
    query,
    count: shown.length,
    matches: shown,
    summary,
  };
}

/**
 * Shared contact book for iMessage and, later, Mail.
 * Lookup returns matches. It does not send.
 */
export function createContactsDirectory({
  contact,
  contacts,
  lookup,
  run = runOsascript,
} = {}) {
  const listed = Array.isArray(contacts)
    ? assignDistinctLabels(contacts.map(normalizeDirectoryPerson).filter(Boolean))
    : (contact !== undefined ? assignDistinctLabels(fixtureFromContact(contact).filter(Boolean)) : null);
  const usesAddressBook = listed == null && lookup == null;

  function findByName(query) {
    let people;
    if (lookup) people = asPeople(lookup(query));
    else if (listed) people = listed;
    else people = loadAddressBook(query, run);
    return sorted(matchContacts(people, query));
  }

  function findById(id) {
    const wanted = typeof id === 'string' ? id.trim() : '';
    if (!wanted) return null;
    if (listed) return listed.find((person) => person.id === wanted) ?? null;
    if (lookup) return asPeople(lookup('')).find((person) => person.id === wanted) ?? null;
    return loadContactById(wanted, run)[0] ?? null;
  }

  return {
    usesAddressBook,
    prepareLookup(raw) {
      if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
        throw httpError(400, 'args must be an object');
      }
      for (const key of Object.keys(raw)) {
        if (key !== 'name') throw httpError(400, 'Unexpected arguments');
      }
      if (typeof raw.name !== 'string' || raw.name.trim().length === 0 || raw.name.trim().length > 120) {
        throw httpError(400, 'Contact name is required');
      }
      if (raw.name.includes('\0')) throw httpError(400, 'Contact name is invalid');
      return { name: raw.name.trim() };
    },
    lookup(prepared, signal) {
      if (signal?.aborted) throw abortError();
      const name = prepared?.name ?? '';
      return lookupSummary(name, findByName(name));
    },
    findByName,
    findById,
  };
}
