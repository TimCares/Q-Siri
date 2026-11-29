import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import path from 'node:path';

function existingAncestor(target) {
  let current = path.resolve(target);
  const missing = [];
  while (!existsSync(current)) {
    missing.push(path.basename(current));
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return path.join(realpathSync(current), ...missing.reverse());
}

function assertInside(root, candidate) {
  const relative = path.relative(root, candidate);
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('State directory must stay inside mac-gateway');
  }
}

/** Keep the sqlite ledger inside this gateway directory, including through symlinks. */
export function resolveStateDir(gatewayRoot, requested) {
  const root = realpathSync(gatewayRoot);
  const target = requested ? path.resolve(requested) : path.join(root, '.state');
  assertInside(root, existingAncestor(target));
  mkdirSync(target, { recursive: true });
  const real = realpathSync(target);
  assertInside(root, real);
  return real;
}

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    if (error.code === 'EPERM') return true;
    throw error;
  }
}

/**
 * Durable job ledger.
 * Intent is committed before a worker starts. A restart marks leftover
 * running and cancelling rows interrupted and does not start them again.
 * Queued rows stay queued. Finished rows stay finished.
 * A live owner pid refuses a second gateway on the same directory.
 * Pid reuse can refuse startup; that conservative false refusal is accepted.
 */
export function openLedger(stateDir, { maxRunning = 2, maxQueued = 4 } = {}) {
  if (!Number.isSafeInteger(maxRunning) || maxRunning < 1 || maxRunning > 8) {
    throw new Error('Invalid max running');
  }
  if (!Number.isSafeInteger(maxQueued) || maxQueued < 1 || maxQueued > 32) {
    throw new Error('Invalid max queued');
  }
  const db = new DatabaseSync(path.join(stateDir, 'jobs.sqlite'));
  try {
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA busy_timeout = 2000;
      CREATE TABLE IF NOT EXISTS owner (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        pid INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY,
        request_key TEXT NOT NULL UNIQUE,
        command TEXT NOT NULL,
        args_json TEXT NOT NULL,
        status TEXT NOT NULL,
        progress TEXT,
        result_json TEXT,
        error TEXT,
        execution_count INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        job_id TEXT NOT NULL,
        status TEXT NOT NULL,
        progress TEXT,
        at INTEGER NOT NULL
      );
    `);
    const transaction = (fn) => {
      db.exec('BEGIN IMMEDIATE');
      try {
        const value = fn();
        db.exec('COMMIT');
        return value;
      } catch (error) {
        try { db.exec('ROLLBACK'); } catch { /* already closed */ }
        throw error;
      }
    };
    transaction(() => {
      const owner = db.prepare('SELECT pid FROM owner WHERE id = 1').get();
      if (owner && alive(owner.pid)) {
        throw new Error('Gateway already owns this state directory');
      }
      db.prepare('INSERT OR REPLACE INTO owner (id, pid) VALUES (1, ?)').run(process.pid);
      const now = Date.now();
      const stale = db.prepare(
        "SELECT id FROM jobs WHERE status IN ('running', 'cancelling')",
      ).all();
      const mark = db.prepare(
        "UPDATE jobs SET status = 'interrupted', error = ?, updated_at = ? WHERE id = ? AND status IN ('running', 'cancelling')",
      );
      const event = db.prepare(
        'INSERT INTO events (job_id, status, progress, at) VALUES (?, ?, NULL, ?)',
      );
      for (const row of stale) {
        mark.run('Gateway restarted; the job was not run again', now, row.id);
        event.run(row.id, 'interrupted', now);
      }
    });
    return {
      db,
      transaction,
      maxRunning,
      maxQueued,
      close() {
        db.close();
      },
    };
  } catch (error) {
    try { db.close(); } catch { /* ignore close after failed open */ }
    throw error;
  }
}
