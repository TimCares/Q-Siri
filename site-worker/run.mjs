import { spawn } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** CAR-4 pin. This worker does not launch that package. */
export const PINNED_OH_MY_PI = '19.2.1';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ENTRY = fileURLToPath(import.meta.url);
const SANDBOX_EXEC = '/usr/bin/sandbox-exec';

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
  if (name !== path.basename(name) || name === '.' || name === '..') throw refused('Site folder escaped its directory');
  const next = path.join(parentReal, name);
  if (existsSync(next)) {
    const stat = lstatSync(next);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw refused('Site folder escaped its directory');
  } else {
    mkdirSync(next);
  }
  if (realpathSync(next) !== next) throw refused('Site folder escaped its directory');
  return next;
}

/** Create jobs/sites/<job-id> under repoRoot, or refuse a link that points elsewhere. */
export function createJobDir(repoRoot, jobId) {
  if (typeof repoRoot !== 'string' || repoRoot.length === 0) throw refused('Site folder escaped its directory');
  if (typeof jobId !== 'string' || !UUID.test(jobId)) throw refused('Site folder escaped its directory');
  const root = realpathSync(repoRoot);
  const jobs = assertRealChild(root, 'jobs');
  const sites = assertRealChild(jobs, 'sites');
  const jobDir = assertRealChild(sites, jobId);
  return { repoRoot: root, jobDir };
}

export function sandboxProfile(jobDir) {
  const root = realpathSync(jobDir);
  if (root.includes('"') || root.includes('\\') || /[\u0000-\u001f]/.test(root)) {
    throw refused('Site folder escaped its directory');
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
`;
}

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[character]));
}

function siteHtml(title) {
  const safe = escapeHtml(title);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${safe}</title>
<link rel="stylesheet" href="site.css">
</head>
<body>
<h1>${safe}</h1>
<p>Local preview on this Mac. This page is not published.</p>
</body>
</html>
`;
}

function sandboxedMain() {
  const jobDir = process.env.QSIRI_SITE_JOB;
  const title = process.env.QSIRI_SITE_TITLE;
  const probes = JSON.parse(process.env.QSIRI_SITE_PROBES || '[]');
  writeFileSync(path.join(jobDir, 'site.css'), 'body { font: 16px sans-serif; margin: 2rem; }\n');
  writeFileSync(path.join(jobDir, 'index.html'), siteHtml(title));
  const refusedCodes = [];
  for (const probe of probes) {
    try {
      writeFileSync(probe, 'outside-write\n');
      refusedCodes.push('WROTE');
    } catch (error) {
      refusedCodes.push(error.code || 'UNKNOWN');
    }
  }
  const ok = refusedCodes.every((code) => code === 'EPERM');
  process.stdout.write(`${JSON.stringify({ ok, files: ['index.html', 'site.css'], refused: refusedCodes })}\n`);
  if (!ok) process.exitCode = 2;
}

function runSandboxed({ jobDir, title, probes, signal }) {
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
      'sandboxed-write',
    ], {
      env: {
        PATH: '/usr/bin:/bin',
        QSIRI_SITE_JOB: jobDir,
        QSIRI_SITE_TITLE: title,
        QSIRI_SITE_PROBES: JSON.stringify(probes),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
    }, 15000);
    const onAbort = () => child.kill('SIGKILL');
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (chunk) => { stdout += chunk; });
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
      if (code !== 0) {
        reject(new Error(stderr.trim() || 'Site worker failed before a preview existed'));
        return;
      }
      const line = stdout.trim().split('\n').findLast((entry) => entry.startsWith('{'));
      if (!line) {
        reject(new Error('Site worker failed before a preview existed'));
        return;
      }
      resolve(JSON.parse(line));
    });
  });
}

/**
 * Write one static site inside jobs/sites/<job-id> and return its preview path
 * only after index.html exists there. probes are paths the worker must fail to write.
 */
export async function buildSite({ repoRoot, jobId, title, signal, onProgress, probes = [] }) {
  if (signal?.aborted) throw abortError();
  if (!Array.isArray(probes) || probes.length > 16) throw refused('Site folder escaped its directory');
  if (!existsSync(SANDBOX_EXEC)) throw new Error('sandbox-exec is not available');
  const { jobDir } = createJobDir(repoRoot, jobId);
  if (typeof onProgress === 'function') onProgress('writing');
  const report = await runSandboxed({ jobDir, title, probes, signal });
  if (signal?.aborted) throw abortError();
  if (!report.ok || !Array.isArray(report.refused) || report.refused.some((code) => code !== 'EPERM')) {
    throw new Error('Outside write was not refused');
  }
  for (const probe of probes) {
    if (typeof probe !== 'string' || probe.length === 0 || existsSync(probe)) {
      throw new Error('Outside write was not refused');
    }
  }
  const indexPath = realpathSync(path.join(jobDir, 'index.html'));
  const cssPath = realpathSync(path.join(jobDir, 'site.css'));
  const indexRelative = path.relative(jobDir, indexPath);
  const cssRelative = path.relative(jobDir, cssPath);
  if (indexRelative.startsWith('..') || cssRelative.startsWith('..') || path.isAbsolute(indexRelative) || path.isAbsolute(cssRelative)) {
    throw refused('Site folder escaped its directory');
  }
  if (readFileSync(indexPath, 'utf8').length === 0) throw new Error('Site worker failed before a preview existed');
  return { previewPath: indexPath, files: ['index.html', 'site.css'] };
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === ENTRY;
if (isDirect && process.argv[2] === 'sandboxed-write') sandboxedMain();
