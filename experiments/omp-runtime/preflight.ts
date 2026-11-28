// Local, credential-free configuration check. Does not discover private provider stores.
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Settings } from '@oh-my-pi/pi-coding-agent/config/settings';
import { cfgAsyncEnabled, cfgAsyncMaxJobs } from '@oh-my-pi/pi-coding-agent/tools/settings';
import { cfgTaskBatch, cfgTaskMaxConcurrency } from '@oh-my-pi/pi-coding-agent/task/settings';
const defaults=Settings.isolated();
for(const setting of [cfgAsyncEnabled,cfgAsyncMaxJobs,cfgTaskBatch,cfgTaskMaxConcurrency]) setting.pinDefault(defaults);
const explicit=Settings.isolated({'async.enabled':true,'async.maxJobs':2,'task.batch':true,'task.maxConcurrency':1});
for(const setting of [cfgAsyncEnabled,cfgAsyncMaxJobs,cfgTaskBatch,cfgTaskMaxConcurrency]) setting.pinDefault(explicit);
const values=(s:any)=>({asyncEnabled:cfgAsyncEnabled.get(s),asyncMaxJobs:cfgAsyncMaxJobs.get(s),taskBatch:cfgTaskBatch.get(s),taskMaxConcurrency:cfgTaskMaxConcurrency.get(s)});
assert.deepEqual(values(defaults),{asyncEnabled:true,asyncMaxJobs:100,taskBatch:true,taskMaxConcurrency:32});
assert.deepEqual(values(explicit),{asyncEnabled:true,asyncMaxJobs:2,taskBatch:true,taskMaxConcurrency:1});
const path='node_modules/@oh-my-pi/pi-coding-agent/src/async/job-manager.ts';
const sha256=createHash('sha256').update(readFileSync(path)).digest('hex');
assert.equal(sha256,'d8216e824a998f7a4769acdb7df6b69cab224d368daa8cbdd8986bbf18829573');
const evidence={bun:Bun.version,packageVersion:'19.2.1',upstreamCommit:'b55cd1bb664d8ab46ddc77f2a34eb47555dbf1ac',managerSha256:sha256,protocolPinnedDefaults:values(defaults),explicitOverrides:values(explicit),credentialEnvironment:Object.fromEntries(['OPENAI_API_KEY','ANTHROPIC_API_KEY','GEMINI_API_KEY','GOOGLE_API_KEY','OMP_AUTH_BROKER_URL','OMP_AUTH_BROKER_ACCOUNT_POOL_FILE'].map(k=>[k,Boolean(process.env[k])])),realInference:'not_run: no supported OMP credential binding supplied; Paperclip AI availability is separate'};
writeFileSync('evidence/preflight.json',JSON.stringify(evidence,null,2)+'\n');console.log(JSON.stringify(evidence));
