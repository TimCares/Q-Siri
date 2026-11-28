// Explicit, experiment-local install; no global PATH, shell profile or sudo changes.
import { stateDirectory } from './paths.mjs';
import { bunVersion } from './bun-runtime.mjs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { mkdtempSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
if(process.platform!=='darwin' || !['arm64','x64'].includes(process.arch)) throw Error('Local setup currently supports macOS arm64/x64 only. Supply BUN_BIN for another supported Bun platform.');
const tools=stateDirectory('.state/tools');
const target=join(tools,'bun');
const existing=spawnSync(target,['--version'],{encoding:'utf8',timeout:5000});
if(!existing.error && existing.status===0 && existing.stdout.trim()===bunVersion) {
  console.log(`Experiment-local Bun ${bunVersion} is ready.`);
} else {
  const asset=process.arch==='arm64'?'bun-darwin-aarch64':'bun-darwin-x64';
  const digest=process.arch==='arm64'?'b5d6bc2e13caf14e57c89661e89efd073ff16165b41bfe43882616410609cd10':'a4972e778cce4b6a194d7d289f326aa61576d71d80b7a53e9da2f3739566e5fd';
  const response=await fetch(`https://github.com/oven-sh/bun/releases/download/bun-v${bunVersion}/${asset}.zip`,{signal:AbortSignal.timeout(60000)});
  if(!response.ok) throw Error(`Bun download failed: HTTP ${response.status}`);
  const bytes=Buffer.from(await response.arrayBuffer());
  if(createHash('sha256').update(bytes).digest('hex')!==digest) throw Error('Bun release checksum mismatch');
  const temp=mkdtempSync(join(tools,'setup-'));
  try {
    const archive=join(temp,'bun.zip');writeFileSync(archive,bytes);
    const extracted=spawnSync('/usr/bin/unzip',['-p',archive,`${asset}/bun`],{maxBuffer:150*1024*1024,timeout:30000});
    if(extracted.error || extracted.status!==0) throw Error('Could not extract the pinned Bun executable');
    const binary=join(temp,'bun');writeFileSync(binary,extracted.stdout,{mode:0o755});
    const check=spawnSync(binary,['--version'],{encoding:'utf8',timeout:5000});
    if(check.error || check.status!==0 || check.stdout.trim()!==bunVersion) throw Error('Downloaded Bun failed version verification');
    renameSync(binary,target);console.log(`Installed Bun ${bunVersion} under experiments/omp-runtime/.state/tools.`);
  } finally {rmSync(temp,{recursive:true,force:true});}
}
