import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PINNED_OH_MY_PI, buildSite, createJobDir } from './run.mjs';

const workerRoot = path.dirname(fileURLToPath(import.meta.url));
const evidencePath = path.join(workerRoot, 'evidence', 'confinement.json');

test('the worker records the CAR-4 oh-my-pi pin and does not depend on a newer package', () => {
  const pkg = JSON.parse(readFileSync(path.join(workerRoot, 'package.json'), 'utf8'));
  assert.equal(PINNED_OH_MY_PI, '19.2.1');
  assert.equal(pkg.qsiri.pinnedOhMyPi, '19.2.1');
  assert.equal(Object.hasOwn(pkg, 'dependencies'), false);
});

test('a linked job folder is refused before the sandbox starts', () => {
  const repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'qsiri-site-link-')));
  const outside = realpathSync(mkdtempSync(path.join(tmpdir(), 'qsiri-site-outside-')));
  try {
    const jobs = path.join(repo, 'jobs');
    const sites = path.join(jobs, 'sites');
    mkdirSync(sites, { recursive: true });
    const jobId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    symlinkSync(outside, path.join(sites, jobId));
    assert.throws(() => createJobDir(repo, jobId), /escaped/);
    assert.equal(existsSync(path.join(outside, 'index.html')), false);
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test('the site lands only in its folder and an outside write is refused', async () => {
  const repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'qsiri-site-')));
  const homeProbe = path.join(homedir(), `.qsiri-site-probe-${process.pid}`);
  try {
    mkdirSync(path.join(repo, 'ios'), { recursive: true });
    mkdirSync(path.join(repo, 'mac-gateway'), { recursive: true });
    mkdirSync(path.join(repo, 'experiments', 'omp-runtime'), { recursive: true });
    writeFileSync(path.join(repo, 'ios', 'KEEP'), 'ios\n');
    writeFileSync(path.join(repo, 'mac-gateway', 'KEEP'), 'gateway\n');
    writeFileSync(path.join(repo, 'experiments', 'omp-runtime', 'KEEP'), 'experiment\n');
    writeFileSync(path.join(repo, 'README.md'), 'root\n');
    const siblingId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const sibling = path.join(repo, 'jobs', 'sites', siblingId);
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
    const result = await buildSite({
      repoRoot: repo,
      jobId,
      title: 'Tide notes <script>',
      probes: probes.map((probe) => probe.path),
    });

    assert.equal(existsSync(result.previewPath), true);
    assert.equal(path.relative(jobDir, result.previewPath), 'index.html');
    const html = readFileSync(result.previewPath, 'utf8');
    assert.match(html, /Tide notes &lt;script&gt;/);
    assert.doesNotMatch(html, /<script>/);
    assert.equal(readFileSync(path.join(jobDir, 'site.css'), 'utf8').includes('sans-serif'), true);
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
      ohMyPiLaunched: false,
      filesInside: result.files,
      previewRelative: 'jobs/sites/<job-id>/index.html',
      outsideRefused: probes.map((probe) => probe.label),
      outsideCode: 'EPERM',
    };
    mkdirSync(path.dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  } finally {
    rmSync(homeProbe, { force: true });
    rmSync(repo, { recursive: true, force: true });
  }
});
