import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { experimentRoot } from './paths.mjs';
export const bunVersion = '1.4.5';
export function resolveBun() {
  const candidates = process.env.BUN_BIN ? [process.env.BUN_BIN] : [join(experimentRoot,'.state/tools/bun'),'bun'];
  for (const executable of candidates) {
    const probe=spawnSync(executable,['--version'],{encoding:'utf8',timeout:5000});
    if(probe.error?.code==='ENOENT') continue;
    if(!probe.error && probe.status===0 && probe.stdout.trim()===bunVersion) return executable;
    throw Error(`This experiment requires Bun ${bunVersion}. Remove BUN_BIN to use the local runtime, or point it to Bun ${bunVersion}.`);
  }
  throw Error(`Bun ${bunVersion} was not found. Run:\n  node ${JSON.stringify(join(experimentRoot,'run.mjs'))} setup\nThen run the install and preflight operations. No key is needed for setup.`);
}
