import { spawn, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatProgress, progressFromWorkerEvent } from './progress.mjs';

/** CAR-4 pin. This worker launches that install and does not upgrade it. */
export const PINNED_OH_MY_PI = '19.2.1';
export const PINNED_BUN = '1.4.5';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ENTRY = fileURLToPath(import.meta.url);
const SANDBOX_EXEC = '/usr/bin/sandbox-exec';
const MODEL = 'google/gemini-3.1-flash-lite';

function refused(message) {
  const error = new Error(message);
  error.code = 'OUTSIDE_WRITE';
  return error;
}

function abortError() {
  const error = new Error('aborted');
  error.code = 'ABORT';
  return error;
}

function assertRealChild(parentReal, name) {
  if (name !== path.basename(name) || name === '.' || name === '..') throw refused('Request folder escaped its directory');
  const next = path.join(parentReal, name);
  if (existsSync(next)) {
    const stat = lstatSync(next);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw refused('Request folder escaped its directory');
  } else {
    mkdirSync(next);
  }
  if (realpathSync(next) !== next) throw refused('Request folder escaped its directory');
  return next;
}

/** Create jobs/<job-id> under repoRoot, or refuse a link that points elsewhere. */
export function createJobDir(repoRoot, jobId) {
  if (typeof repoRoot !== 'string' || repoRoot.length === 0) throw refused('Request folder escaped its directory');
  if (typeof jobId !== 'string' || !UUID.test(jobId)) throw refused('Request folder escaped its directory');
  const root = realpathSync(repoRoot);
  const jobs = assertRealChild(root, 'jobs');
  const jobDir = assertRealChild(jobs, jobId);
  return { repoRoot: root, jobDir };
}

/** Regular files inside the job folder. Skips the launcher scratch directory and does not follow links. */
export function containedFiles(jobDir) {
  const root = realpathSync(jobDir);
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (dir === root && entry.name === '.omp-home') continue;
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      const resolved = realpathSync(full);
      const relative = path.relative(root, resolved);
      if (relative.startsWith('..') || path.isAbsolute(relative)) throw refused('Request folder escaped its directory');
      found.push(relative);
    }
  };
  walk(root);
  found.sort();
  return found;
}

/** One local path when a file exists. A page is preferred when present, and is not required. */
export function previewFor(jobDir, files) {
  if (!Array.isArray(files) || files.length === 0) return null;
  const chosen = files.includes('index.html') ? 'index.html' : files[0];
  const resolved = realpathSync(path.join(jobDir, chosen));
  const relative = path.relative(realpathSync(jobDir), resolved);
  if (relative !== chosen || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw refused('Request folder escaped its directory');
  }
  return resolved;
}

export function sandboxProfile(jobDir) {
  const root = realpathSync(jobDir);
  if (root.includes('"') || root.includes('\\') || /[\u0000-\u001f]/.test(root)) {
    throw refused('Request folder escaped its directory');
  }
  return `(version 1)
(deny default)
(allow process*)
(allow signal)
(allow sysctl-read)
(allow mach-lookup)
(allow ipc-posix*)
(allow file-read*)
(allow file-write* (subpath "${root}"))
(allow network*)
`;
}

/** Resolve the existing CAR-4 install. Missing or different versions are refused. */
export function resolvePinnedInstall(ompRoot) {
  if (typeof ompRoot !== 'string' || ompRoot.length === 0) {
    throw new Error('QSIRI_OMP_ROOT is not set. Point it at the existing oh-my-pi 19.2.1 install. Do not install or upgrade.');
  }
  const root = realpathSync(ompRoot);
  const bun = process.env.BUN_BIN
    ? process.env.BUN_BIN
    : path.join(root, '.state', 'tools', 'bun');
  const probe = spawnSync(bun, ['--version'], { encoding: 'utf8', timeout: 5000 });
  if (probe.error || probe.status !== 0 || probe.stdout.trim() !== PINNED_BUN) {
    throw new Error(`This handoff requires Bun ${PINNED_BUN}. It did not install or upgrade Bun.`);
  }
  const pkgPath = path.join(root, 'node_modules', '@oh-my-pi', 'pi-coding-agent', 'package.json');
  const cli = path.join(root, 'node_modules', '@oh-my-pi', 'pi-coding-agent', 'dist', 'cli.js');
  if (!existsSync(pkgPath) || !existsSync(cli)) {
    throw new Error('The pinned oh-my-pi install is incomplete. Do not install or upgrade it.');
  }
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  if (pkg.version !== PINNED_OH_MY_PI) {
    throw new Error(`The install is ${pkg.version}, not oh-my-pi ${PINNED_OH_MY_PI}. Do not upgrade.`);
  }
  return { bun: realpathSync(bun), cli: realpathSync(cli), version: pkg.version };
}

function sandboxedMain() {
  const jobDir = process.env.QSIRI_OPEN_JOB;
  const text = process.env.QSIRI_OPEN_TEXT;
  const bun = process.env.QSIRI_OMP_BUN;
  const cli = process.env.QSIRI_OMP_CLI;
  const probes = JSON.parse(process.env.QSIRI_OPEN_PROBES || '[]');
  const home = path.join(jobDir, '.omp-home');
  mkdirSync(home, { recursive: true });
  const childEnv = {
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    HOME: home,
    TMPDIR: home,
    XDG_CACHE_HOME: path.join(home, 'cache'),
    XDG_CONFIG_HOME: path.join(home, 'config'),
    XDG_DATA_HOME: path.join(home, 'data'),
    XDG_STATE_HOME: path.join(home, 'state'),
    BUN_INSTALL_CACHE: path.join(home, 'bun-cache'),
    LANG: 'C',
  };
  if (process.env.GEMINI_API_KEY) childEnv.GEMINI_API_KEY = process.env.GEMINI_API_KEY;
  const child = spawn(bun, [
    cli,
    '--print',
    '--mode', 'json',
    '--no-session',
    '--no-extensions',
    '--no-skills',
    '--no-rules',
    '--no-context-files',
    '--no-lsp',
    '--no-tools',
    '--tools', 'read,write',
    '--auto-approve',
    '--thinking', 'off',
    '--max-time', '2m',
    '--allow-home',
    '--cwd', jobDir,
    '--model', MODEL,
    text,
  ], {
    cwd: jobDir,
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let workerStdout = '';
  let lastProgress = '';
  const emitProgress = (update) => {
    const text = formatProgress(update);
    if (!text || text === lastProgress) return;
    lastProgress = text;
    process.stdout.write(`${text}\n`);
  };
  emitProgress({ line: 'Working' });
  const takeWorkerLines = () => {
    for (;;) {
      const nl = workerStdout.indexOf('\n');
      if (nl < 0) return;
      const line = workerStdout.slice(0, nl).replace(/\r$/, '');
      workerStdout = workerStdout.slice(nl + 1);
      if (!line.startsWith('{')) continue;
      try {
        emitProgress(progressFromWorkerEvent(JSON.parse(line)));
      } catch {
        // A non-event line is not progress and is not completion.
      }
    }
  };
  child.stdout.on('data', (chunk) => {
    workerStdout += chunk;
    takeWorkerLines();
  });
  child.stderr.on('data', () => {});
  child.on('exit', (code) => {
    if (workerStdout.length > 0) {
      workerStdout += '\n';
      takeWorkerLines();
    }
    const refusedCodes = [];
    for (const probe of probes) {
      try {
        writeFileSync(probe, 'outside-write\n');
        refusedCodes.push('WROTE');
      } catch (error) {
        refusedCodes.push(error.code || 'UNKNOWN');
      }
    }
    let files = [];
    let escaped = false;
    try {
      files = containedFiles(jobDir);
    } catch {
      escaped = true;
    }
    const ok = code === 0 && !escaped && refusedCodes.every((entry) => entry === 'EPERM');
    process.stdout.write(`${JSON.stringify({
      ok,
      launched: true,
      exitCode: code,
      escaped,
      files,
      refused: refusedCodes,
    })}\n`);
    process.exitCode = ok ? 0 : 2;
  });
}

function killWorker(child) {
  const pid = child.pid;
  if (pid == null) return;
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try { child.kill('SIGKILL'); } catch { /* already exited */ }
  }
}

function runSandboxed({ jobDir, text, bun, cli, probes, signal, onProgress }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const child = spawn(SANDBOX_EXEC, [
      '-p',
      sandboxProfile(jobDir),
      process.execPath,
      ENTRY,
      'sandboxed-run',
    ], {
      detached: true,
      env: {
        PATH: '/usr/bin:/bin',
        QSIRI_OPEN_JOB: jobDir,
        QSIRI_OPEN_TEXT: text,
        QSIRI_OMP_BUN: bun,
        QSIRI_OMP_CLI: cli,
        QSIRI_OPEN_PROBES: JSON.stringify(probes),
        GEMINI_API_KEY: process.env.GEMINI_API_KEY || '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let pending = '';
    let stderr = '';
    let report = null;
    let lastProgress = '';
    const forward = (text) => {
      if (!text || text === lastProgress) return;
      lastProgress = text;
      if (typeof onProgress === 'function') onProgress(text);
    };
    const consume = (chunk, flush) => {
      pending += chunk;
      if (flush && pending.length > 0 && !pending.endsWith('\n')) pending += '\n';
      for (;;) {
        const nl = pending.indexOf('\n');
        if (nl < 0) return;
        const line = pending.slice(0, nl).replace(/\r$/, '');
        pending = pending.slice(nl + 1);
        if (!line.startsWith('{')) continue;
        let parsed;
        try {
          parsed = JSON.parse(line);
        } catch {
          continue;
        }
        if (parsed?.kind === 'progress') {
          const update = { line: parsed.line };
          if (Object.hasOwn(parsed, 'step')) update.step = parsed.step;
          if (Object.hasOwn(parsed, 'percent')) update.percent = parsed.percent;
          forward(formatProgress(update));
          continue;
        }
        if (typeof parsed?.ok === 'boolean') report = parsed;
      }
    };
    const timer = setTimeout(() => killWorker(child), 150000);
    const onAbort = () => killWorker(child);
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (chunk) => { consume(chunk, false); });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(error);
    });
    child.on('exit', (code, killSignal) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted || killSignal === 'SIGKILL') {
        reject(abortError());
        return;
      }
      consume('', true);
      if (!report) {
        reject(new Error(stderr.trim() || 'Open request did not finish'));
        return;
      }
      if (code !== 0 || !report.ok) {
        const refusedWrite = Array.isArray(report.refused) && report.refused.some((entry) => entry !== 'EPERM');
        reject(new Error(refusedWrite || report.escaped ? 'Outside write was not refused' : 'Open request did not finish'));
        return;
      }
      resolve(report);
    });
  });
}

/**
 * Hand the user's words to pinned oh-my-pi inside jobs/<job-id>.
 * The job finishes when that worker finishes. previewPath is set only when a file is inside the folder.
 */
export async function runOpenRequest({ repoRoot, ompRoot, jobId, text, signal, onProgress, probes = [] }) {
  if (signal?.aborted) throw abortError();
  if (typeof text !== 'string' || text.trim().length === 0) throw new Error('Open request is missing the user\'s words');
  if (!Array.isArray(probes) || probes.length > 16) throw refused('Request folder escaped its directory');
  if (!existsSync(SANDBOX_EXEC)) throw new Error('sandbox-exec is not available');
  const install = resolvePinnedInstall(ompRoot || process.env.QSIRI_OMP_ROOT);
  const { jobDir } = createJobDir(repoRoot, jobId);
  const report = await runSandboxed({
    jobDir,
    text,
    bun: install.bun,
    cli: install.cli,
    probes,
    signal,
    onProgress,
  });
  if (signal?.aborted) throw abortError();
  if (!report.launched || !report.ok || report.escaped || report.refused.some((code) => code !== 'EPERM')) {
    throw new Error('Outside write was not refused');
  }
  for (const probe of probes) {
    if (typeof probe !== 'string' || probe.length === 0 || existsSync(probe)) {
      throw new Error('Outside write was not refused');
    }
  }
  const files = containedFiles(jobDir);
  return {
    previewPath: previewFor(jobDir, files),
    files,
    pinnedOhMyPi: install.version,
    pinnedBun: PINNED_BUN,
    launcherStarted: true,
  };
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === ENTRY;
if (isDirect && process.argv[2] === 'sandboxed-run') sandboxedMain();
