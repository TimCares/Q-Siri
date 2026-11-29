import { randomUUID } from 'node:crypto';
import { parseCommand } from './commands.mjs';
import { currentOpenStatus } from './open-resume.mjs';
import { createCalendar } from './calendar.mjs';
import { createMailSender } from './mail.mjs';
import { createMessagesSender } from './messages.mjs';
import { createNotes } from './notes.mjs';
import { createReminders } from './reminders.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const REQUEST_KEY = /^[A-Za-z0-9._:-]{1,128}$/;

function httpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function publicJob(row) {
  if (!row) return null;
  return {
    id: row.id,
    key: row.request_key,
    command: row.command,
    args: JSON.parse(row.args_json),
    status: row.status,
    progress: row.progress,
    result: row.result_json == null ? null : JSON.parse(row.result_json),
    error: row.error,
    executionCount: row.execution_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * In-process workers over the durable ledger.
 * Same rules as the CAR-4 controller, without importing that experiment:
 * one execution per accepted request key, cancel waits until the worker settles,
 * and a dead process does not start a running or cancelling job again.
 * Queued work can start after those rows are interrupted.
 */
export function createRuntime(ledger, options = {}) {
  const { db, transaction } = ledger;
  const messages = options.messages ?? createMessagesSender({ contact: '' });
  const requests = options.requests ?? null;
  const calendar = options.calendar ?? createCalendar();
  const notes = options.notes ?? createNotes();
  const reminders = options.reminders ?? createReminders();
  const mail = options.mail ?? createMailSender();
  const commandContext = {
    messages,
    requests,
    calendar,
    notes,
    reminders,
    mail,
    hindsightUrl: options.hindsightUrl,
  };
  const controllers = new Map();
  let accepting = true;
  let frozen = false;

  function rowById(id) {
    return db.prepare('SELECT * FROM jobs WHERE id = ?').get(id);
  }

  function insertEvent(id, status, progress, at) {
    db.prepare('INSERT INTO events (job_id, status, progress, at) VALUES (?, ?, ?, ?)').run(
      id,
      status,
      progress,
      at,
    );
  }

  function claimNext() {
    return transaction(() => {
      const active = db.prepare(
        "SELECT count(*) AS n FROM jobs WHERE status IN ('running', 'cancelling')",
      ).get().n;
      if (active >= ledger.maxRunning) return null;
      const row = db.prepare("SELECT * FROM jobs WHERE status = 'queued' ORDER BY rowid LIMIT 1").get();
      if (!row) return null;
      const now = Date.now();
      const updated = db.prepare(
        "UPDATE jobs SET status = 'running', execution_count = execution_count + 1, updated_at = ? WHERE id = ? AND status = 'queued'",
      ).run(now, row.id);
      if (updated.changes !== 1) return null;
      insertEvent(row.id, 'running', null, now);
      return rowById(row.id);
    });
  }

  function pump() {
    if (!accepting || frozen) return;
    for (;;) {
      const row = claimNext();
      if (!row) return;
      startWorker(row);
    }
  }

  function reportProgress(id, text) {
    if (frozen || typeof text !== 'string' || text.length === 0 || text.length > 200) return;
    transaction(() => {
      const current = db.prepare('SELECT status FROM jobs WHERE id = ?').get(id);
      if (!current || current.status !== 'running') return;
      const now = Date.now();
      db.prepare('UPDATE jobs SET progress = ?, updated_at = ? WHERE id = ?').run(text, now, id);
      insertEvent(id, 'progress', text, now);
    });
  }

  function finish(id, outcome, result, error) {
    if (frozen) return;
    transaction(() => {
      const current = db.prepare('SELECT status FROM jobs WHERE id = ?').get(id);
      if (!current) return;
      let status;
      let errorText = null;
      let resultJson = null;
      const accepted = outcome === 'completed' && result?.accepted === true;
      if (accepted) {
        status = 'completed';
        resultJson = JSON.stringify(result);
      } else if (current.status === 'cancelling' || error?.code === 'ABORT') {
        status = 'cancelled';
      } else if (current.status !== 'running') {
        return;
      } else if (outcome === 'completed') {
        status = 'completed';
        resultJson = JSON.stringify(result ?? null);
      } else {
        status = 'failed';
        errorText = error?.message || 'Command failed';
      }
      const now = Date.now();
      const written = db.prepare(
        'UPDATE jobs SET status = ?, result_json = ?, error = ?, updated_at = ? WHERE id = ? AND status = ?',
      ).run(status, resultJson, errorText, now, id, current.status);
      if (written.changes === 1) insertEvent(id, status, null, now);
    });
  }

  function startWorker(row) {
    const controller = new AbortController();
    controllers.set(row.id, controller);
    Promise.resolve()
      .then(() => {
        const spec = parseCommand(row.command, JSON.parse(row.args_json), commandContext);
        return spec.run(spec.args, controller.signal, (text) => reportProgress(row.id, text), {
          jobId: row.id,
          requestKey: row.request_key,
        });
      })
      .then((result) => finish(row.id, 'completed', result, null))
      .catch((error) => finish(row.id, 'failed', null, error))
      .finally(() => {
        controllers.delete(row.id);
        try {
          pump();
        } catch (error) {
          console.error(error);
        }
      });
  }

  function submit(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw httpError(400, 'JSON object required');
    const extra = Object.keys(body).filter((key) => !['key', 'command', 'args'].includes(key));
    if (extra.length > 0) throw httpError(400, 'Unexpected fields');
    if (typeof body.key !== 'string' || !REQUEST_KEY.test(body.key)) {
      throw httpError(400, 'Request key must be 1-128 characters: letters, numbers, dot, underscore, colon, or hyphen');
    }
    const spec = parseCommand(body.command, body.args, commandContext);
    const argsJson = JSON.stringify(spec.args);
    const outcome = transaction(() => {
      const existing = db.prepare('SELECT * FROM jobs WHERE request_key = ?').get(body.key);
      if (existing) {
        if (existing.command !== spec.command || existing.args_json !== argsJson) {
          throw httpError(409, 'Request key was already used for a different command');
        }
        return { created: false, id: existing.id };
      }
      const active = db.prepare(
        "SELECT count(*) AS n FROM jobs WHERE status IN ('running', 'cancelling')",
      ).get().n;
      const queued = db.prepare("SELECT count(*) AS n FROM jobs WHERE status = 'queued'").get().n;
      if (active >= ledger.maxRunning && queued >= ledger.maxQueued) {
        throw httpError(429, 'Queue is full');
      }
      const id = randomUUID();
      const now = Date.now();
      db.prepare(
        'INSERT INTO jobs (id, request_key, command, args_json, status, execution_count, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)',
      ).run(id, body.key, spec.command, argsJson, 'queued', now, now);
      insertEvent(id, 'queued', null, now);
      return { created: true, id };
    });
    if (outcome.created) pump();
    return { created: outcome.created, job: publicJob(rowById(outcome.id)) };
  }

  function getJob(id) {
    if (typeof id !== 'string' || !UUID.test(id)) throw httpError(400, 'Invalid job id');
    return publicJob(rowById(id));
  }

  function listOpenRequests() {
    const rows = db.prepare(
      "SELECT * FROM jobs WHERE command = 'open.request' AND status IN ('queued', 'running', 'cancelling') ORDER BY created_at ASC",
    ).all();
    return rows.map((row) => currentOpenStatus(publicJob(row))).filter(Boolean);
  }

  function getJobByKey(key) {
    if (typeof key !== 'string' || !REQUEST_KEY.test(key)) {
      throw httpError(400, 'Invalid request key');
    }
    return publicJob(db.prepare('SELECT * FROM jobs WHERE request_key = ?').get(key));
  }

  function settleCancel(id, requiredCommand) {
    if (typeof id !== 'string' || !UUID.test(id)) throw httpError(400, 'Invalid job id');
    return transaction(() => {
      const row = rowById(id);
      if (!row) return { found: false, abort: false };
      if (requiredCommand && row.command !== requiredCommand) {
        return { found: true, refused: true, abort: false, cancelled: false };
      }
      if (row.status === 'queued') {
        const now = Date.now();
        db.prepare(
          "UPDATE jobs SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'queued'",
        ).run(now, id);
        insertEvent(id, 'cancelled', null, now);
        return { found: true, refused: false, abort: false, cancelled: true };
      }
      if (row.status === 'running') {
        const now = Date.now();
        db.prepare(
          "UPDATE jobs SET status = 'cancelling', updated_at = ? WHERE id = ? AND status = 'running'",
        ).run(now, id);
        insertEvent(id, 'cancelling', null, now);
        return { found: true, refused: false, abort: true, cancelled: true };
      }
      return { found: true, refused: false, abort: false, cancelled: false };
    });
  }

  function applyCancel(outcome, id) {
    if (!outcome.found) return null;
    if (outcome.abort) controllers.get(id)?.abort();
    return { cancelled: outcome.cancelled, job: publicJob(rowById(id)) };
  }

  function cancel(id) {
    return applyCancel(settleCancel(id, null), id);
  }

  /**
   * Stop one open request. Weather, a message, a calendar event, a note,
   * a reminder, and an email are refused before any row changes. A second
   * call does not start the worker again.
   * A finished job keeps its result. An unknown id creates nothing.
   */
  function cancelOpenRequest(id) {
    const outcome = settleCancel(id, 'open.request');
    if (!outcome.found) return null;
    if (outcome.refused) throw httpError(409, 'That job is not an open request');
    return applyCancel(outcome, id);
  }

  function events(after, jobId) {
    if (!Number.isSafeInteger(after) || after < 0) throw httpError(400, 'after must be a non-negative integer');
    if (jobId != null && (typeof jobId !== 'string' || !UUID.test(jobId))) throw httpError(400, 'Invalid job id');
    const rows = jobId
      ? db.prepare(
        'SELECT seq, job_id, status, progress, at FROM events WHERE seq > ? AND job_id = ? ORDER BY seq LIMIT 256',
      ).all(after, jobId)
      : db.prepare(
        'SELECT seq, job_id, status, progress, at FROM events WHERE seq > ? ORDER BY seq LIMIT 256',
      ).all(after);
    const eventsOut = rows.map((row) => ({
      seq: row.seq,
      jobId: row.job_id,
      status: row.status,
      progress: row.progress,
      at: row.at,
    }));
    return {
      events: eventsOut,
      nextAfter: eventsOut.length > 0 ? eventsOut[eventsOut.length - 1].seq : after,
    };
  }

  function health() {
    const counts = { queued: 0, running: 0, cancelling: 0 };
    for (const row of db.prepare('SELECT status, count(*) AS n FROM jobs GROUP BY status').all()) {
      if (Object.hasOwn(counts, row.status)) counts[row.status] = row.n;
    }
    return { ok: true, ...counts };
  }

  function freeze() {
    accepting = false;
    frozen = true;
  }

  pump();
  return { submit, getJob, getJobByKey, listOpenRequests, cancel, cancelOpenRequest, events, health, freeze };
}
