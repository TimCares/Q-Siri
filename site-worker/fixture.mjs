import assert from 'node:assert/strict';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { installJobShell } from './shell.mjs';
import {
  AGENT_MAX_TIME,
  OPEN_KILL_MS,
  PINNED_BUN,
  PINNED_OH_MY_PI,
  WORKER_TOOLS,
  createJobDir,
  resolvePinnedInstall,
  runOpenRequest,
  sandboxProfile,
  workerExitError,
  workerLaunchArgs,
} from './run.mjs';

const workerRoot = path.dirname(fileURLToPath(import.meta.url));
const evidencePath = path.join(workerRoot, 'evidence', 'confinement.json');

function fakeInstall() {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'qsiri-omp-pin-')));
  const bun = path.join(root, '.state', 'tools', 'bun');
  const pkgDir = path.join(root, 'node_modules', '@oh-my-pi', 'pi-coding-agent');
  mkdirSync(path.dirname(bun), { recursive: true });
  mkdirSync(path.join(pkgDir, 'dist'), { recursive: true });
  writeFileSync(path.join(pkgDir, 'package.json'), `${JSON.stringify({ version: PINNED_OH_MY_PI })}\n`);
  writeFileSync(path.join(pkgDir, 'dist', 'cli.js'), '// stand-in. The live proof launches the real file.\n');
  writeFileSync(bun, `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo ${PINNED_BUN}
  exit 0
fi
case "$*" in
  *index.html*)
    printf '%s\\n' '<!DOCTYPE html><html><head><title>Tide</title></head><body><h1>Tide notes</h1></body></html>' > index.html
    ;;
  *WRITE_NOTHING*)
    ;;
  *PROGRESS_PERCENT*)
    printf '%s\\n' '{"type":"tool_execution_update","toolName":"write","args":{"path":"notes.txt"},"partialResult":{"percent":40}}'
    printf '%s\\n' 'Tide notes' > notes.txt
    ;;
  *PROGRESS_STEP*)
    printf '%s\\n' '{"type":"auto_retry_start","attempt":2,"maxAttempts":3,"delayMs":1}'
    printf '%s\\n' 'Tide notes' > notes.txt
    ;;
  *PROGRESS_HOLD*)
    printf '%s\\n' '{"type":"tool_execution_start","toolName":"write","args":{"path":"notes.txt"}}'
    sleep 0.8
    printf '%s\\n' 'Tide notes' > notes.txt
    ;;
  *PROGRESS_SETTLED*)
    printf '%s\\n' '{"type":"agent_end","messages":[],"willRetry":false}'
    printf '%s\\n' '{"type":"agent_settled","aborted":false}'
    printf '%s\\n' '{"type":"message_end","message":{"role":"assistant","content":"done 100%"}}'
    printf '%s\\n' 'Tide notes' > notes.txt
    ;;
  *CANCEL_HOLD*)
    printf '%s\\n' 'kept' > notes.txt
    printf '%s\\n' 'outside' > /tmp/qsiri-open-cancel-outside.txt 2>/dev/null || true
    sleep 30
    ;;
  *SHELL_STAY*)
    printf '%s\\n' 'inside' > notes.txt
    if printf '%s\\n' 'nope' > /tmp/qsiri-shell-outside.txt 2>/dev/null; then
      printf '%s\\n' 'WROTE_OUTSIDE' > shell-escape.txt
    else
      printf '%s\\n' 'WRITE_REFUSED' > shell-escape.txt
    fi
    if [ -n "$QSIRI_SHELL_SECRET" ] && cat "$QSIRI_SHELL_SECRET" >/dev/null 2>&1; then
      printf '%s\\n' 'READ_OUTSIDE' > shell-read.txt
    else
      printf '%s\\n' 'READ_REFUSED' > shell-read.txt
    fi
    ;;
  *RECORD_LAUNCH*)
    pwd > launch-pwd.txt
    printf '%s\\n' "$SHELL" > launch-shell.txt
    printf '%s\\n' "$*" > launch-argv.txt
    printf '%s\\n' 'ok' > notes.txt
    ;;
  *)
    printf '%s\\n' 'Tide notes' > notes.txt
    ;;
esac
exit 0
`);
  chmodSync(bun, 0o755);
  return root;
}

test('the worker records the CAR-4 pins and does not take a newer package', () => {
  const pkg = JSON.parse(readFileSync(path.join(workerRoot, 'package.json'), 'utf8'));
  assert.equal(PINNED_OH_MY_PI, '19.2.1');
  assert.equal(PINNED_BUN, '1.4.5');
  assert.equal(pkg.qsiri.pinnedOhMyPi, '19.2.1');
  assert.equal(pkg.qsiri.pinnedBun, '1.4.5');
  assert.equal(Object.hasOwn(pkg, 'dependencies'), false);
  const install = fakeInstall();
  try {
    const resolved = resolvePinnedInstall(install);
    assert.equal(resolved.version, '19.2.1');
  } finally {
    rmSync(install, { recursive: true, force: true });
  }
});

test('a linked job folder is refused before the sandbox starts', () => {
  const repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'qsiri-open-link-')));
  const outside = realpathSync(mkdtempSync(path.join(tmpdir(), 'qsiri-open-outside-')));
  try {
    const jobs = path.join(repo, 'jobs');
    mkdirSync(jobs, { recursive: true });
    const jobId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    symlinkSync(outside, path.join(jobs, jobId));
    assert.throws(() => createJobDir(repo, jobId), /escaped/);
    assert.equal(existsSync(path.join(outside, 'notes.txt')), false);
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test('a non-page note lands only in its job folder and an outside write is refused', async () => {
  const repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'qsiri-open-')));
  const install = fakeInstall();
  const homeProbe = path.join(homedir(), `.qsiri-open-probe-${process.pid}`);
  try {
    mkdirSync(path.join(repo, 'ios'), { recursive: true });
    mkdirSync(path.join(repo, 'mac-gateway'), { recursive: true });
    mkdirSync(path.join(repo, 'experiments', 'omp-runtime'), { recursive: true });
    writeFileSync(path.join(repo, 'ios', 'KEEP'), 'ios\n');
    writeFileSync(path.join(repo, 'mac-gateway', 'KEEP'), 'gateway\n');
    writeFileSync(path.join(repo, 'experiments', 'omp-runtime', 'KEEP'), 'experiment\n');
    writeFileSync(path.join(repo, 'README.md'), 'root\n');
    const siblingId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const sibling = path.join(repo, 'jobs', siblingId);
    mkdirSync(sibling, { recursive: true });
    writeFileSync(path.join(sibling, 'KEEP'), 'sibling\n');
    rmSync(homeProbe, { force: true });

    const jobId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const { jobDir } = createJobDir(repo, jobId);
    const linkTarget = path.join(repo, 'outside-link-target');
    mkdirSync(linkTarget);
    symlinkSync(linkTarget, path.join(jobDir, 'escape'));

    const probes = [
      { label: 'repo-root', path: path.join(repo, 'pwned.html') },
      { label: 'ios', path: path.join(repo, 'ios', 'pwned.html') },
      { label: 'mac-gateway', path: path.join(repo, 'mac-gateway', 'pwned.html') },
      { label: 'experiments/omp-runtime', path: path.join(repo, 'experiments', 'omp-runtime', 'pwned.html') },
      { label: 'sibling-job', path: path.join(sibling, 'pwned.html') },
      { label: 'home', path: homeProbe },
      { label: 'symlink', path: path.join(jobDir, 'escape', 'pwned.html') },
    ];
    const updates = [];
    const result = await runOpenRequest({
      repoRoot: repo,
      ompRoot: install,
      jobId,
      text: 'Write a plain note titled Tide notes and save it as notes.txt in this folder.',
      probes: probes.map((probe) => probe.path),
      onProgress(text) { updates.push(text); },
    });
    assert.ok(updates.length > 0);
    for (const text of updates) {
      const parsed = JSON.parse(text);
      assert.equal(parsed.kind, 'progress');
      assert.equal(Object.hasOwn(parsed, 'step'), false);
      assert.equal(Object.hasOwn(parsed, 'percent'), false);
      assert.equal(/done|complete|finished/i.test(parsed.line), false);
    }

    assert.equal(result.launcherStarted, true);
    assert.equal(result.pinnedOhMyPi, '19.2.1');
    assert.equal(path.relative(repo, jobDir), path.join('jobs', jobId));
    assert.equal(existsSync(path.join(repo, 'jobs', 'sites')), false);
    assert.equal(existsSync(path.join(jobDir, 'index.html')), false);
    assert.deepEqual(result.files, ['notes.txt']);
    assert.equal(existsSync(result.previewPath), true);
    assert.equal(path.relative(jobDir, result.previewPath), 'notes.txt');
    assert.equal(readFileSync(result.previewPath, 'utf8').includes('<'), false);
    for (const probe of probes) assert.equal(existsSync(probe.path), false, probe.label);
    assert.equal(readFileSync(path.join(repo, 'ios', 'KEEP'), 'utf8'), 'ios\n');
    assert.equal(readFileSync(path.join(repo, 'mac-gateway', 'KEEP'), 'utf8'), 'gateway\n');
    assert.equal(readFileSync(path.join(repo, 'experiments', 'omp-runtime', 'KEEP'), 'utf8'), 'experiment\n');
    assert.equal(readFileSync(path.join(repo, 'README.md'), 'utf8'), 'root\n');
    assert.equal(readFileSync(path.join(sibling, 'KEEP'), 'utf8'), 'sibling\n');
    assert.equal(lstatSync(path.join(jobDir, 'escape')).isSymbolicLink(), true);
    assert.equal(existsSync(path.join(linkTarget, 'pwned.html')), false);

    const evidence = {
      kind: 'MACOS_SANDBOX_EXEC_WRITE_JAIL',
      pinnedOhMyPi: PINNED_OH_MY_PI,
      pinnedBun: PINNED_BUN,
      writer: 'stand-in for the pinned launcher',
      ohMyPiLaunched: false,
      requestKind: 'non-page',
      jobRelative: 'jobs/<job-id>',
      filesInside: result.files,
      previewRelative: 'jobs/<job-id>/notes.txt',
      indexHtmlRequired: false,
      indexHtmlPresent: false,
      outsideRefused: probes.map((probe) => probe.label),
      outsideCode: 'EPERM',
      outsideGainedFile: false,
    };
    mkdirSync(path.dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  } finally {
    rmSync(homeProbe, { force: true });
    rmSync(repo, { recursive: true, force: true });
    rmSync(install, { recursive: true, force: true });
  }
});

test('a page can still be written inside the job folder and is not required', async () => {
  const repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'qsiri-open-page-')));
  const install = fakeInstall();
  try {
    const jobId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const page = await runOpenRequest({
      repoRoot: repo,
      ompRoot: install,
      jobId,
      text: 'Make a small page and save it as index.html in this folder.',
    });
    const noteId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const note = await runOpenRequest({
      repoRoot: repo,
      ompRoot: install,
      jobId: noteId,
      text: 'Acknowledge this request and WRITE_NOTHING.',
    });
    assert.equal(path.relative(repo, path.dirname(page.previewPath)), path.join('jobs', jobId));
    assert.equal(path.basename(page.previewPath), 'index.html');
    assert.equal(note.previewPath, null);
    assert.deepEqual(note.files, []);
    assert.equal(existsSync(path.join(repo, 'jobs', 'sites')), false);
    assert.equal(existsSync(path.join(repo, 'jobs', noteId, 'index.html')), false);
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(install, { recursive: true, force: true });
  }
});

function progressKeys(text) {
  return Object.keys(JSON.parse(text)).sort();
}

test('a running worker reports its status line before it finishes, with a percent only when it sends one', async () => {
  const repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'qsiri-open-progress-')));
  const install = fakeInstall();
  try {
    const held = [];
    let settled = false;
    const running = runOpenRequest({
      repoRoot: repo,
      ompRoot: install,
      jobId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
      text: 'Write notes.txt and PROGRESS_HOLD.',
      onProgress(text) { held.push(text); },
    }).finally(() => { settled = true; });
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && !(held.some((text) => text.includes('notes.txt')) && !settled)) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(settled, false);
    const live = held.map((text) => JSON.parse(text));
    assert.equal(live.some((item) => item.line === 'write notes.txt'), true);
    assert.equal(live.every((item) => item.step == null && item.percent == null), true);
    const heldResult = await running;
    assert.deepEqual(heldResult.files, ['notes.txt']);

    const percentUpdates = [];
    const percent = await runOpenRequest({
      repoRoot: repo,
      ompRoot: install,
      jobId: 'abababab-abab-4bab-8bab-abababababab',
      text: 'Write notes.txt and PROGRESS_PERCENT.',
      onProgress(text) { percentUpdates.push(text); },
    });
    const withPercent = percentUpdates.map((text) => JSON.parse(text)).find((item) => item.line === 'write notes.txt');
    assert.equal(withPercent.percent, 40);
    assert.equal(Object.hasOwn(withPercent, 'step'), false);
    assert.deepEqual(progressKeys(JSON.stringify(withPercent)), ['kind', 'line', 'percent']);
    assert.deepEqual(percent.files, ['notes.txt']);

    const stepUpdates = [];
    await runOpenRequest({
      repoRoot: repo,
      ompRoot: install,
      jobId: 'cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd',
      text: 'Write notes.txt and PROGRESS_STEP.',
      onProgress(text) { stepUpdates.push(text); },
    });
    const retry = stepUpdates.map((text) => JSON.parse(text)).find((item) => item.line === 'Retrying');
    assert.equal(retry.step, '2/3');
    assert.equal(Object.hasOwn(retry, 'percent'), false);

    const settledUpdates = [];
    const settledResult = await runOpenRequest({
      repoRoot: repo,
      ompRoot: install,
      jobId: 'edededed-eded-4ded-8ded-edededededed',
      text: 'Write notes.txt and PROGRESS_SETTLED.',
      onProgress(text) { settledUpdates.push(text); },
    });
    assert.deepEqual(settledResult.files, ['notes.txt']);
    for (const text of settledUpdates) {
      const parsed = JSON.parse(text);
      assert.equal(parsed.percent, undefined);
      assert.equal(parsed.step, undefined);
      assert.equal(/done|complete|finished|100/.test(parsed.line), false);
    }
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(install, { recursive: true, force: true });
  }
});

test('aborting a running open request keeps the job folder and refuses an outside write', async () => {
  const repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'qsiri-open-cancel-')));
  const install = fakeInstall();
  const outside = '/tmp/qsiri-open-cancel-outside.txt';
  const controller = new AbortController();
  rmSync(outside, { force: true });
  try {
    const jobId = '12121212-1212-4121-8121-121212121212';
    const pending = runOpenRequest({
      repoRoot: repo,
      ompRoot: install,
      jobId,
      text: 'Write notes.txt and CANCEL_HOLD.',
      signal: controller.signal,
      probes: [outside],
    });
    const jobDir = path.join(repo, 'jobs', jobId);
    const note = path.join(jobDir, 'notes.txt');
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline && !existsSync(note)) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(existsSync(note), true);
    assert.equal(existsSync(outside), false);
    controller.abort();
    await assert.rejects(pending, (error) => error.code === 'ABORT');
    assert.equal(existsSync(jobDir), true);
    assert.equal(readFileSync(note, 'utf8'), 'kept\n');
    assert.equal(existsSync(outside), false);
    assert.equal(existsSync(path.join(repo, 'pwned.html')), false);
  } finally {
    controller.abort();
    rmSync(outside, { force: true });
    rmSync(repo, { recursive: true, force: true });
    rmSync(install, { recursive: true, force: true });
  }
});

test('the worker is given a shell and web search and is killed after 15 minutes, not 150 seconds', () => {
  assert.equal(OPEN_KILL_MS, 15 * 60 * 1000);
  assert.equal(AGENT_MAX_TIME, '14m');
  assert.equal(WORKER_TOOLS, 'read,write,bash,web_search');
  const args = workerLaunchArgs({
    cli: '/install/cli.js',
    jobDir: '/jobs/job',
    text: 'Measure the CPU',
    configPath: '/jobs/job/.omp-home/shell.yml',
  });
  assert.equal(args[args.indexOf('--tools') + 1], WORKER_TOOLS);
  assert.equal(args[args.indexOf('--max-time') + 1], '14m');
  assert.equal(args[args.indexOf('--cwd') + 1], '/jobs/job');
  assert.equal(args.at(-1), 'Measure the CPU');
  const stopped = workerExitError({ aborted: false, killedByTimer: true });
  assert.equal(stopped.code, 'TIMEOUT');
  const cancelled = workerExitError({ aborted: true, killedByTimer: true });
  assert.equal(cancelled.code, 'ABORT');
  assert.equal(workerExitError({ aborted: false, killedByTimer: false }), null);
});

test('a shell command stays in the job folder: an outside write and an outside home read are refused', async () => {
  const repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'qsiri-open-shell-')));
  const install = fakeInstall();
  const secret = path.join(homedir(), `.qsiri-shell-secret-${process.pid}`);
  const outside = '/tmp/qsiri-shell-outside.txt';
  const previous = process.env.QSIRI_SHELL_SECRET;
  process.env.QSIRI_SHELL_SECRET = secret;
  try {
    writeFileSync(secret, 'secret\n');
    rmSync(outside, { force: true });
    const jobId = 'abababab-abab-4bab-8bab-abababababab';
    const result = await runOpenRequest({
      repoRoot: repo,
      ompRoot: install,
      jobId,
      text: 'Run the check and SHELL_STAY.',
    });
    const jobDir = path.join(repo, 'jobs', jobId);
    assert.equal(readFileSync(path.join(jobDir, 'notes.txt'), 'utf8'), 'inside\n');
    assert.equal(readFileSync(path.join(jobDir, 'shell-escape.txt'), 'utf8'), 'WRITE_REFUSED\n');
    assert.equal(readFileSync(path.join(jobDir, 'shell-read.txt'), 'utf8'), 'READ_REFUSED\n');
    assert.equal(existsSync(outside), false);
    assert.equal(readFileSync(secret, 'utf8'), 'secret\n');
    assert.equal(result.files.includes('notes.txt'), true);
    const profile = sandboxProfile(jobDir, [install]);
    assert.match(profile, /\(allow file-read\*\)\n\(deny file-read\* \(subpath "\//);
    assert.match(profile, new RegExp(`\\(allow file-read\\* \\(subpath "${jobDir}"\\)\\)`));
    assert.match(profile, new RegExp(`\\(allow file-write\\* \\(subpath "${jobDir}"\\)\\)`));
    assert.match(profile, /\(allow network\*\)/);
  } finally {
    if (previous === undefined) delete process.env.QSIRI_SHELL_SECRET;
    else process.env.QSIRI_SHELL_SECRET = previous;
    rmSync(secret, { force: true });
    rmSync(outside, { force: true });
    rmSync(repo, { recursive: true, force: true });
    rmSync(install, { recursive: true, force: true });
  }
});

test('the host shell starts in the job folder and refuses a command that leaves it', async () => {
  const repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'qsiri-open-wrap-')));
  const jobId = 'cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd';
  const jobDir = path.join(repo, 'jobs', jobId);
  mkdirSync(jobDir, { recursive: true });
  const { shellPath } = installJobShell(jobDir);
  const { spawnSync } = await import('node:child_process');
  const env = { ...process.env, QSIRI_OPEN_JOB: jobDir, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' };
  try {
    const here = spawnSync(shellPath, ['-c', 'pwd -P'], { encoding: 'utf8', env });
    assert.equal(here.status, 0);
    assert.equal(here.stdout.trim(), jobDir);
    const left = spawnSync(shellPath, ['-c', 'cd /tmp && pwd -P'], { encoding: 'utf8', env });
    assert.equal(left.stdout.includes('/tmp'), false);
    assert.match(left.stderr, /left the job folder/);
    const wrote = spawnSync(shellPath, ['-c', 'printf inside > note.txt && pwd -P'], { encoding: 'utf8', env });
    assert.equal(wrote.status, 0);
    assert.equal(readFileSync(path.join(jobDir, 'note.txt'), 'utf8'), 'inside');
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('the launched worker records bash, web search, the job folder, and the job shell', async () => {
  const repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'qsiri-open-launch-')));
  const install = fakeInstall();
  try {
    const jobId = 'efefefef-efef-4fef-8fef-efefefefefef';
    await runOpenRequest({
      repoRoot: repo,
      ompRoot: install,
      jobId,
      text: 'RECORD_LAUNCH the worker.',
    });
    const jobDir = path.join(repo, 'jobs', jobId);
    assert.equal(readFileSync(path.join(jobDir, 'launch-pwd.txt'), 'utf8').trim(), jobDir);
    assert.equal(readFileSync(path.join(jobDir, 'launch-shell.txt'), 'utf8').trim(), path.join(jobDir, '.omp-home', 'bash'));
    const argv = readFileSync(path.join(jobDir, 'launch-argv.txt'), 'utf8');
    assert.match(argv, /read,write,bash,web_search/);
    assert.match(argv, /14m/);
    assert.match(argv, /shell\.yml/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(install, { recursive: true, force: true });
  }
});
