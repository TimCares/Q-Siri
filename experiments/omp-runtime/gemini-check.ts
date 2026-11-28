import { evidencePath } from './paths.mjs';
import { writeFileSync } from 'node:fs';
import { getBundledModel } from '@oh-my-pi/pi-catalog/models';
import { streamGoogle } from '@oh-my-pi/pi-ai/providers/google';

export const modelId = 'gemini-3.1-flash-lite';
// This is a model access/inference smoke check, not the runtime scheduler proof.
export async function checkGemini({ key, allowance, transport = fetch }: {
  key?: string; allowance?: string; transport?: typeof fetch;
}) {
  const result:any = { kind:'GEMINI_ACCESS_AND_TINY_INFERENCE', provider:'google', model:modelId,
    allowanceBasis:'user-confirmed eligible free quota', status:'not_run', modelListed:false,
    generationAccepted:false, inferenceSucceeded:false, requests:{modelList:0,generation:0}, maxOutputTokens:64,
    timeoutMs:30000, runtimeScenariosVerified:false };
  if (!key?.trim()) return {...result,reason:'GEMINI_API_KEY is missing in this local process'};
  if (allowance !== 'free') return {...result,reason:'Set CAR4_GEMINI_ALLOWANCE=free only for the confirmed eligible project'};
  const model=getBundledModel('google',modelId);
  if (!model || model.api!=='google-generative-ai') return {...result,reason:'Selected model unavailable in pinned OMP catalog; no fallback attempted'};
  const abort=new AbortController();
  const timer=setTimeout(()=>abort.abort(),result.timeoutMs);
  const start=performance.now();
  let lastHttpStatus:number|undefined;
  let generationHttpStatus:number|undefined;
  const guardedFetch:typeof fetch=async (input:any,init?:RequestInit) => {
    const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
    if(url.origin!=='https://generativelanguage.googleapis.com') throw Error('Unexpected provider origin');
    let kind:'modelList'|'generation';
    if(url.pathname==='/v1beta/models' && (init?.method??'GET')==='GET') kind='modelList';
    else if(url.pathname===`/v1beta/models/${modelId}:streamGenerateContent` && init?.method==='POST') kind='generation';
    else throw Error('Unexpected provider operation');
    if(result.requests[kind]>=1) throw Error('Request cap reached; automatic retry suppressed');
    result.requests[kind]++;
    const response=await transport(input,{...init,redirect:'error',signal:abort.signal});
    lastHttpStatus=response.status;
    if(kind==='generation')generationHttpStatus=response.status;
    return response;
  };
  try {
    const listed=await guardedFetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000',{
      method:'GET',headers:{'x-goog-api-key':key},signal:abort.signal,
    });
    if(!listed.ok) return {...result,status:'failed',reason:'Model listing rejected',httpStatus:listed.status};
    const body=await listed.json() as any;
    const match=body.models?.find((m:any)=>m.name===`models/${modelId}` && m.supportedGenerationMethods?.includes('generateContent'));
    if(!match) return {...result,status:'not_run',reason:'Selected model not listed for this key; no fallback or generation attempted'};
    result.modelListed=true;
    const stream=streamGoogle(model as any,{messages:[{role:'user',content:'Reply with exactly OK.',timestamp:Date.now()}]}, {
      apiKey:key,maxTokens:64,temperature:0,thinking:{enabled:false},signal:abort.signal,fetch:guardedFetch,
    });
    const output=await stream.result();
    result.generationAccepted=generationHttpStatus!==undefined && generationHttpStatus>=200 && generationHttpStatus<300;
    result.stopReason=output.stopReason;
    result.usage={input:output.usage.input,output:output.usage.output,totalTokens:output.usage.totalTokens};
    if(output.stopReason==='error'||output.stopReason==='aborted') return {...result,status:'failed',reason:abort.signal.aborted?'Deadline exceeded':'Pinned OMP inference failed',httpStatus:generationHttpStatus};
    const text=output.content.filter((p:any)=>p.type==='text').map((p:any)=>p.text).join('').trim();
    result.visibleTextReceived=text.length>0;
    result.textCharacters=text.length;
    result.textBlocks=output.content.filter((p:any)=>p.type==='text').length;
    result.thinkingBlocks=output.content.filter((p:any)=>p.type==='thinking').length;
    result.inferenceSucceeded=result.visibleTextReceived;
    result.outputMatchedFixture=text==='OK';
    result.fixtureStatus=result.outputMatchedFixture?'matched':'mismatch';
    result.fixtureVariant=result.outputMatchedFixture?'exact_OK':/^OK[.!]$/i.test(text)?'OK_with_punctuation':/^okay[.!]?$/i.test(text)?'okay_variant':text.length?'different_text':'no_visible_text';
    result.status=!result.inferenceSucceeded?'failed':result.outputMatchedFixture?'passed':'passed_with_warning';
    result.reason=!result.inferenceSucceeded?'Provider returned no visible text':result.outputMatchedFixture?'Model access and exact fixture response succeeded':'Model access and visible inference succeeded; exact fixture response differs';
    // Preserve fixture mismatch explicitly; never expose arbitrary response text or key.
    return result;
  } catch {
    return {...result,status:'failed',reason:abort.signal.aborted?'Deadline exceeded':'Provider transport/protocol failed',httpStatus:result.requests.generation?generationHttpStatus:lastHttpStatus};
  } finally {clearTimeout(timer);result.elapsedMs=performance.now()-start;}
}
if(import.meta.main) {
  const result=await checkGemini({key:process.env.GEMINI_API_KEY,allowance:process.env.CAR4_GEMINI_ALLOWANCE});
  writeFileSync(evidencePath('gemini-access-local.json'),JSON.stringify(result,null,2)+'\n');
  console.log(JSON.stringify(result));
  process.exitCode=result.inferenceSucceeded?0:1;
}
