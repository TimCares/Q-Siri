// Regression: invoke entry points from the parent directory with hostile path env.
import { experimentRoot, stateRoot, evidencePath } from './paths.mjs';
import { spawnSync } from 'node:child_process';
import { readdirSync, realpathSync, lstatSync, symlinkSync, unlinkSync, existsSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';
const caller = dirname(experimentRoot);
const before = readdirSync(caller).sort();
const bun = process.env.BUN_BIN ?? 'bun';
const hostileEnv = { ...process.env,
  PI_CODING_AGENT_DIR: join(caller, 'unexpected-agent'),
  OMP_PROFILE: 'unexpected-profile',
  XDG_CACHE_HOME: join(caller, 'unexpected-cache'),
  TMPDIR: caller,
};
const checks=[];
function run(args, expected=0, input) {
  const result=spawnSync(process.execPath,[join(experimentRoot,'run.mjs'),...args],{cwd:caller,env:{...hostileEnv,BUN_BIN:bun},encoding:'utf8',input,timeout:30000});
  assert.ifError(result.error);
  if(expected===0) assert.equal(result.status,0,result.stderr+result.stdout);
  else assert.notEqual(result.status,0,result.stderr+result.stdout);
  return result;
}
assert.equal(lstatSync(join(experimentRoot,'node_modules')).isSymbolicLink(),false,'Dependencies must live in experiment');
assert.ok(realpathSync(join(experimentRoot,'node_modules')).startsWith(experimentRoot+'/'));
run(['preflight']); checks.push('preflight launcher from parent cwd');
run(['sdk']); checks.push('native SDK launcher from parent cwd');
const controller='controller';
const response=run([controller],0,'{"id":"layout","op":"quick"}\n');
assert.ok(response.stdout.split('\n').filter(Boolean).map(JSON.parse).some(x=>x.id==='layout'&&x.data.answer===42));
assert.ok(existsSync(join(stateRoot,'controller/jobs.sqlite')));checks.push('default controller database anchored to experiment');
run([controller,'../outside-state'],1,'');
run([controller,join(caller,'outside-state')],1,'');
const escape=join(stateRoot,'layout-escape');
symlinkSync(caller,escape);
try {run([controller,join(escape,'must-not-exist')],1,'');} finally {unlinkSync(escape);}
checks.push('relative traversal, absolute external path and symlink escape rejected');
// The launcher also confines installation cache/temp paths without requiring caller cd.
const install=spawnSync(process.execPath,[join(experimentRoot,'run.mjs'),'install'],{cwd:caller,env:{...hostileEnv,BUN_BIN:bun},encoding:'utf8',timeout:30000});
assert.ifError(install.error);assert.equal(install.status,0,install.stderr+install.stdout);
checks.push('caller-independent frozen install launcher');
assert.deepEqual(readdirSync(caller).sort(),before,'Entry points wrote outside experiment');
checks.push('caller directory unchanged');
const evidence={kind:'SYNTHETIC_LAYOUT_CONFINEMENT_NO_MODEL',caller:'parent of experiments/omp-runtime',checks,passed:true};
writeFileSync(evidencePath('layout.json'),JSON.stringify(evidence,null,2)+'\n');
console.log(JSON.stringify(evidence));
