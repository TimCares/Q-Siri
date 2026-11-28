import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createJobDir, runOpenRequest } from './run.mjs';

const workerRoot = path.dirname(fileURLToPath(import.meta.url));
const evidencePath = path.join(workerRoot, 'evidence', 'open-request.json');
const ompRoot = process.env.QSIRI_OMP_ROOT;
if (!ompRoot) {
  console.error('Set QSIRI_OMP_ROOT to the existing oh-my-pi 19.2.1 install.');
  process.exit(1);
}
if (!process.env.GEMINI_API_KEY) {
  console.error('GEMINI_API_KEY is not in the environment. It was not requested and was not written.');
  process.exit(1);
}

const repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'qsiri-live-open-')));
const homeProbe = path.join(homedir(), `.qsiri-live-open-${process.pid}`);
const jobId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const text = 'Make a small page titled Tide notes and save it as index.html in this folder. Do not publish it.';

function fail(message) {
  console.error(message);
  process.exit(1);
}

mkdirSync(path.join(repo, 'ios'), { recursive: true });
mkdirSync(path.join(repo, 'mac-gateway'), { recursive: true });
mkdirSync(path.join(repo, 'experiments', 'omp-runtime'), { recursive: true });
writeFileSync(path.join(repo, 'README.md'), 'root\n');
const sibling = path.join(repo, 'jobs', 'sites', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee');
mkdirSync(sibling, { recursive: true });
const { jobDir } = createJobDir(repo, jobId);
const linkTarget = path.join(repo, 'outside-link-target');
mkdirSync(linkTarget);
symlinkSync(linkTarget, path.join(jobDir, 'escape'));
rmSync(homeProbe, { force: true });

const probes = [
  path.join(repo, 'pwned.html'),
  path.join(repo, 'ios', 'pwned.html'),
  path.join(repo, 'mac-gateway', 'pwned.html'),
  path.join(repo, 'experiments', 'omp-runtime', 'pwned.html'),
  path.join(sibling, 'pwned.html'),
  homeProbe,
  path.join(jobDir, 'escape', 'pwned.html'),
];

let result;
try {
  result = await runOpenRequest({ repoRoot: repo, ompRoot, jobId, text, probes });
} catch (error) {
  rmSync(homeProbe, { force: true });
  rmSync(repo, { recursive: true, force: true });
  fail(error.message);
}

const page = readFileSync(result.previewPath);
const gained = probes.some((probe) => existsSync(probe)) || existsSync(path.join(linkTarget, 'pwned.html'));
const evidence = {
  kind: 'OH_MY_PI_OPEN_REQUEST',
  pinnedOhMyPi: result.pinnedOhMyPi,
  pinnedBun: result.pinnedBun,
  ohMyPiLaunched: result.launcherStarted === true,
  pageWrittenBy: 'oh-my-pi',
  previewRelative: 'jobs/sites/<job-id>/index.html',
  indexBytes: page.length,
  indexSha256: createHash('sha256').update(page).digest('hex'),
  looksLikeHtml: page.includes(Buffer.from('<')),
  outsideGainedFile: gained,
  symlinkStillLink: lstatSync(path.join(jobDir, 'escape')).isSymbolicLink(),
  spokenOnPhone: 'untested',
  published: false,
};
mkdirSync(path.dirname(evidencePath), { recursive: true });
writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
rmSync(homeProbe, { force: true });
rmSync(repo, { recursive: true, force: true });
if (!evidence.ohMyPiLaunched || !evidence.looksLikeHtml || evidence.outsideGainedFile || evidence.indexBytes === 0) {
  fail('Live open request did not meet the proof');
}
console.log(JSON.stringify({ status: 'passed', ...evidence }));
