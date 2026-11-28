// Reproduce ENOENT with no Bun on PATH, then perform the real local bootstrap.
import { experimentRoot, evidencePath } from './paths.mjs';
import { spawnSync } from 'node:child_process';
import { renameSync, existsSync, rmSync, readdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import assert from 'node:assert/strict';
const binary=join(experimentRoot,'.state/tools/bun'), backup=binary+'.bootstrap-backup';
const caller=dirname(experimentRoot), before=readdirSync(caller).sort();
assert.equal(existsSync(backup),false,'Previous bootstrap backup exists');
const hadBinary=existsSync(binary);
if(hadBinary) renameSync(binary,backup);
const env={...process.env,PATH:''};delete env.BUN_BIN;delete env.GEMINI_API_KEY;
function run(operation) { const r=spawnSync(process.execPath,[join(experimentRoot,'run.mjs'),operation],{cwd:caller,env,encoding:'utf8',timeout:90000});assert.ifError(r.error);return r; }
let passed=false;
try {
  const missing=run('preflight');assert.equal(missing.status,1);assert.match(missing.stderr,/was not found/);assert.match(missing.stderr,/setup/);assert.doesNotMatch(missing.stderr,/node:internal/);
  const setup=run('setup');assert.equal(setup.status,0,setup.stderr);assert.ok(existsSync(binary));
  const check=spawnSync(binary,['--version'],{env,encoding:'utf8'});assert.equal(check.stdout.trim(),'1.4.5');
  const install=run('install');assert.equal(install.status,0,install.stderr);
  const preflight=run('preflight');assert.equal(preflight.status,0,preflight.stderr);assert.equal(JSON.parse(preflight.stdout).credentialEnvironment.GEMINI_API_KEY,false);
  const repeat=run('setup');assert.equal(repeat.status,0,repeat.stderr);assert.match(repeat.stdout,/is ready/);
  assert.deepEqual(readdirSync(caller).sort(),before);
  const evidence={kind:'LOCAL_BUN_BOOTSTRAP_NO_MODEL',platform:process.platform,arch:process.arch,version:'1.4.5',checks:['missing Bun produces setup instructions without Node stack trace','real pinned download with SHA-256 verification','local executable version verified','frozen install and preflight with empty PATH from different cwd','idempotent setup','caller listing unchanged'],geminiCredentialSupplied:false,passed:true};
  writeFileSync(evidencePath('bootstrap.json'),JSON.stringify(evidence,null,2)+'\n');console.log(JSON.stringify(evidence));passed=true;
} finally {
  if(existsSync(backup)) {if(passed)rmSync(backup);else {rmSync(binary,{force:true});renameSync(backup,binary);}}
}
