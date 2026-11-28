import { stateDirectory } from './paths.mjs';
/** Experimental single-owner durable queue; only safe local fixtures are admitted. */
import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { AsyncJobManager } from '@oh-my-pi/pi-coding-agent/async/job-manager';

const dir = stateDirectory(process.argv[2]);
const limit = Number(process.env.CAR4_CONCURRENCY ?? 2);
const maxQueued = Number(process.env.CAR4_MAX_QUEUED ?? 4);
if (!Number.isSafeInteger(limit) || limit < 1 || !Number.isSafeInteger(maxQueued) || maxQueued < 1) throw Error('Invalid limits');
mkdirSync(dir, { recursive: true });
const db = new Database(join(dir, 'jobs.sqlite'));
db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=1000;
CREATE TABLE IF NOT EXISTS owner (id INTEGER PRIMARY KEY CHECK(id=1), pid INTEGER);
CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, request_key TEXT UNIQUE, spec TEXT, status TEXT, progress TEXT, result TEXT, error TEXT);
CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, job_id TEXT, status TEXT, progress TEXT, at INTEGER);`);
function event(id: string, status: string, progress: string | null = null) {
  db.query('INSERT INTO events(job_id,status,progress,at) VALUES(?,?,?,?)').run(id, status, progress, Date.now());
}
function alive(pid: number) { try { process.kill(pid, 0); return true; } catch (e: any) { if (e.code === 'ESRCH') return false; throw e; } }
db.transaction(() => {
  const old = db.query('SELECT pid FROM owner WHERE id=1').get() as any;
  if (old && alive(old.pid)) throw Error('Controller already owns this state directory');
  db.query('INSERT OR REPLACE INTO owner VALUES(1,?)').run(process.pid);
  for (const row of db.query("SELECT id FROM jobs WHERE status IN ('queued','running','cancelling')").all() as any[]) {
    db.query("UPDATE jobs SET status='interrupted',error='Controller lost; no work replayed' WHERE id=?").run(row.id);
    event(row.id, 'interrupted');
  }
}).immediate();
const manager = new AsyncJobManager({ maxRunningJobs: limit, onJobComplete: () => {} });
const active = new Set<string>();
let closing = false;
function transition(id: string, status: string, result: string | null = null, error: string | null = null) {
  db.transaction(() => {
    db.query('UPDATE jobs SET status=?,result=?,error=? WHERE id=?').run(status, result, error, id);
    event(id, status);
  })();
}
async function fixture(spec: any, signal: AbortSignal, progress: (s: string) => Promise<void>) {
  const hash = createHash('sha256');
  for (let i = 0; i < spec.steps; i++) {
    await new Promise<void>((resolve, reject) => {
      const abort = () => { clearTimeout(timer); reject(Error('Fixture aborted')); };
      const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, spec.delayMs);
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) { signal.removeEventListener('abort', abort); abort(); }
    });
    // Bounded CPU chunks keep input responsive, and produce a reproducible result.
    for (let j = 0; j < 1000; j++) hash.update(`car4:${i}:${j}\n`);
    await progress(`${i + 1}/${spec.steps}`);
  }
  if (spec.fail) throw Error('Deliberate fixture failure');
  return JSON.stringify({ fixture: true, sha256: hash.digest('hex'), records: spec.steps * 1000 });
}
function pump() {
  if (closing) return;
  while (active.size < limit) {
    const row = db.query("SELECT * FROM jobs WHERE status='queued' ORDER BY rowid LIMIT 1").get() as any;
    if (!row) return;
    transition(row.id, 'running'); // durable intent before execution
    active.add(row.id);
    manager.register('task', 'SYNTHETIC local hash fixture', async ({ signal, reportProgress }) => {
      // Make registration observable before even a zero-delay fixture finishes.
      await Promise.resolve();
      return fixture(JSON.parse(row.spec), signal, reportProgress);
    }, { id: row.id, onProgress: text => {
      db.transaction(() => {
        db.query('UPDATE jobs SET progress=? WHERE id=?').run(text, row.id);
        event(row.id, 'progress', text);
      })();
    } });
    const native = manager.getJob(row.id)!;
    native.promise.then(() => {
      const persisted = db.query('SELECT status FROM jobs WHERE id=?').get(row.id) as any;
      const status = persisted.status === 'cancelling' ? 'cancelled' : closing ? 'interrupted' : native.status;
      transition(row.id, status, status === 'completed' ? native.resultText ?? null : null, status === 'failed' ? native.errorText ?? null : null);
      active.delete(row.id); // release only after actual worker settlement
      pump();
    }).catch(error => { console.error(error); process.exit(1); });
  }
}
function validate(spec: any) {
  if (!spec || Object.keys(spec).some(k => !['steps','delayMs','fail'].includes(k)) ||
      !Number.isSafeInteger(spec.steps) || spec.steps < 1 || spec.steps > 600 ||
      !Number.isSafeInteger(spec.delayMs) || spec.delayMs < 1 || spec.delayMs > 1000 ||
      (spec.fail !== undefined && typeof spec.fail !== 'boolean')) throw Error('Invalid safe fixture spec');
  return { steps: spec.steps, delayMs: spec.delayMs, fail: spec.fail ?? false };
}
function command(req: any): any {
  switch (req.op) {
    case 'quick': return { answer: 42, running: active.size };
    case 'submit': {
      const spec = JSON.stringify(validate(req.spec));
      if (typeof req.key !== 'string' || !req.key || req.key.length > 128) throw Error('Request key required');
      const old = db.query('SELECT * FROM jobs WHERE request_key=?').get(req.key) as any;
      if (old) { if (old.spec !== spec) throw Error('Request key conflict'); return old; }
      if (active.size >= limit && (db.query("SELECT count(*) AS n FROM jobs WHERE status='queued'").get() as any).n >= maxQueued) throw Error('Queue full');
      const id = crypto.randomUUID();
      db.transaction(() => {
        db.query("INSERT INTO jobs(id,request_key,spec,status) VALUES(?,?,?,'queued')").run(id, req.key, spec);
        event(id, 'queued');
      })();
      pump();
      return db.query('SELECT * FROM jobs WHERE id=?').get(id);
    }
    case 'status': return req.jobId ? db.query('SELECT * FROM jobs WHERE id=?').get(req.jobId) : db.query('SELECT * FROM jobs ORDER BY rowid').all();
    case 'events': {
      if (!Number.isSafeInteger(req.after ?? 0) || (req.after ?? 0) < 0) throw Error('Invalid event cursor');
      return db.query('SELECT * FROM events WHERE seq>? ORDER BY seq LIMIT 256').all(req.after ?? 0);
    }
    case 'cancel': {
      const row = db.query('SELECT * FROM jobs WHERE id=?').get(req.jobId) as any;
      if (!row || !['queued','running'].includes(row.status)) return { cancelled: false };
      if (row.status === 'queued') transition(row.id, 'cancelled');
      else { transition(row.id, 'cancelling'); manager.cancel(row.id); }
      return { cancelled: true };
    }
    default: throw Error('Unknown operation');
  }
}
const input = createInterface({ input: process.stdin });
input.on('line', line => {
  let req: any;
  try { req = JSON.parse(line); const data = command(req); console.log(JSON.stringify({ id: req.id, ok: true, data })); }
  catch (e: any) { console.log(JSON.stringify({ id: req?.id, ok: false, error: e.message })); }
});
async function close() {
  if (closing) return;
  closing = true;
  await manager.dispose();
  await Promise.all([...active].map(id => manager.getJob(id)?.promise));
  // Any untouched queued intent will become interrupted at the next startup.
  db.query('DELETE FROM owner WHERE pid=?').run(process.pid);
  db.close();
  process.exit(0);
}
input.on('close', close);
process.on('SIGTERM', close);
console.log(JSON.stringify({ ready: true, fixture: true, limit, maxQueued }));
