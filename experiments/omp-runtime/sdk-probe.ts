import { stateDirectory, evidencePath } from './paths.mjs';
/** Native SDK + actual TaskTool/subagent, SCRIPTED MOCK provider; no model inference. */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createMockModel, registerMockApi } from '@oh-my-pi/pi-ai/providers/mock';
import { createAgentSession } from '@oh-my-pi/pi-coding-agent/sdk';
import { AuthStorage } from '@oh-my-pi/pi-coding-agent/session/auth-storage';
import { ModelRegistry } from '@oh-my-pi/pi-coding-agent/config/model-registry';
import { Settings } from '@oh-my-pi/pi-coding-agent/config/settings';
import { AgentRegistry } from '@oh-my-pi/pi-coding-agent/registry/agent-registry';
import { SessionManager } from '@oh-my-pi/pi-coding-agent/session/session-manager';
const root=stateDirectory('.state/sdk-probe'); mkdirSync(root,{recursive:true});
const auth=await AuthStorage.create(':memory:'); auth.keys.setRuntime('mock','fixture-not-a-credential');
registerMockApi('car4-native-sdk-fixture');
let launched=false;
const model=createMockModel({handler: context=>{
  const last=context.messages.at(-1);
  if(context.tools?.some(t=>t.name==='yield')) return {delayMs:1500,content:[{type:'toolCall',name:'yield',arguments:{type:'result',data:'SYNTHETIC_CHILD_RESULT'}}]};
  if(context.tools?.some(t=>t.name==='task') && !launched && last?.role==='user') {
    launched=true;
    return {content:[{type:'toolCall',name:'task',arguments:{context:'Safe report-only fixture. No tool effects.',tasks:[{name:'Car4FixtureWorker',agent:'task',task:'Yield the fixture result. Do not use other tools.',solutionSpace:'Report only.',outputSchema:{}}]}}]};
  }
  return {content:['42']};
}});
const registry=new ModelRegistry(auth,join(root,'models.yml'));
const find=registry.find.bind(registry);registry.find=(provider,id)=>provider==='mock'&&id===model.id?model:find(provider,id);
registry.getAvailable=()=>[model];
const settings=Settings.isolated({'async.enabled':true,'async.maxJobs':2,'async.widgets':false,'task.batch':true,'task.workerThreads':0,'task.maxConcurrency':1,'task.isolation.enabled':false,'task.structured':true,'task.completionProbe':false,'task.agentIdleTtlMs':0,'compaction.enabled':false,'retry.enabled':false,'todo.enabled':false,'todo.reminders':false,'advisor.enabled':false,'autolearn.enabled':false,modelRoles:{default:'mock/mock-model'}});
const frames:any[]=[];let session:any;
const deadline=setTimeout(()=>{console.error('SDK probe timeout');process.exit(1);},20000);
try {
  ({session}=await createAgentSession({cwd:root,agentDir:root,authStorage:auth,modelRegistry:registry,model,settings,agentRegistry:new AgentRegistry(),sessionManager:SessionManager.create(root,join(root,'sessions')),disableExtensionDiscovery:true,preloadedExtensionPaths:[],preloadedCustomToolPaths:[],skills:[],contextFiles:[],promptTemplates:[],slashCommands:[],enableMCP:false,enableLsp:false,enableIrc:true,skipPythonPreflight:true,cacheWarming:'off',toolNames:['task'],restrictToolNames:true}));
  session.subscribe((e:any)=>{if(['agent_start','agent_pause','agent_end','tool_execution_start','tool_execution_end'].includes(e.type))frames.push({type:e.type,toolName:e.toolName,yielded:e.yielded,at:Date.now()});});
  await session.prompt('Launch the scripted child');
  const pendingAtYield=session.asyncJobManager.getRunningJobs().length;
  assert.equal(pendingAtYield,1,'Expected native async task to remain live at root yield');
  const quickStart=performance.now();await session.prompt('Quick request');const quickMs=performance.now()-quickStart;
  assert.equal(session.asyncJobManager.getRunningJobs().length,1,'Child should still be active after quick reply');
  assert.ok(quickMs<1000);
  await session.waitForRunEnd();
  const jobs=session.asyncJobManager.getAllJobs();
  assert.ok(jobs.some((j:any)=>j.resultText?.includes('SYNTHETIC_CHILD_RESULT')),'Native result must reach manager');
  const evidence={kind:'SYNTHETIC_NATIVE_SDK_TASK_WITH_SCRIPTED_MOCK_PROVIDER_NO_INFERENCE',pendingAtYield,quickMs,isRunActive:session.isRunActive,frames,jobs:jobs.map((j:any)=>({id:j.id,type:j.type,status:j.status,resultText:j.resultText,errorText:j.errorText})),sessionFilePersisted:Boolean(session.sessionFile)};
  writeFileSync(evidencePath('sdk-synthetic.json'),JSON.stringify(evidence,null,2)+'\n');console.log(JSON.stringify({passed:true,pendingAtYield,quickMs}));
} finally {clearTimeout(deadline);if(session)await session.dispose();auth.close();}
