import assert from 'node:assert/strict';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PINNED_BUN, PINNED_OH_MY_PI, createJobDir, resolvePinnedInstall, runOpenRequest } from './run.mjs';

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
    const result = await runOpenRequest({
      repoRoot: repo,
      ompRoot: install,
      jobId,
      text: 'Write a plain note titled Tide notes and save it as notes.txt in this folder.',
      probes: probes.map((probe) => probe.path),
    });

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
