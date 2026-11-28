import './paths.mjs';
import { checkGemini, modelId } from './gemini-check';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { evidencePath } from './paths.mjs';
const key='synthetic-key-not-a-credential';
let calls=0;
const transport=async (_input:any,init:any)=>{
  calls++;
  assert.equal(new Headers(init.headers).get('x-goog-api-key'),key);
  if(calls===1) return Response.json({models:[{name:`models/${modelId}`,supportedGenerationMethods:['generateContent']}]});
  const body=JSON.parse(init.body);
  assert.equal(body.generationConfig.maxOutputTokens,64);
  assert.ok(!body.tools?.length);
  return new Response('data: '+JSON.stringify({candidates:[{content:{role:'model',parts:[{text:'OK'}]},finishReason:'STOP'}],usageMetadata:{promptTokenCount:6,candidatesTokenCount:1,totalTokenCount:7}})+'\n\n',{headers:{'Content-Type':'text/event-stream'}});
};
const missing=await checkGemini({allowance:'free',transport:transport as any});assert.equal(missing.status,'not_run');assert.equal(calls,0);
const gated=await checkGemini({key,transport:transport as any});assert.equal(gated.status,'not_run');assert.equal(calls,0);
const success=await checkGemini({key,allowance:'free',transport:transport as any});
assert.equal(success.status,'passed',JSON.stringify(success));assert.equal(calls,2);assert.equal(success.runtimeScenariosVerified,false);assert.ok(!JSON.stringify(success).includes(key));
for(const status of [401,403,402,429]) {
  let n=0;
  const result=await checkGemini({key,allowance:'free',transport:(async()=>{n++;return new Response('{}',{status});}) as any});
  assert.equal(result.status,'failed');assert.equal(result.httpStatus,status);assert.equal(n,1);
}
let n=0;const unavailable=await checkGemini({key,allowance:'free',transport:(async()=>{n++;return Response.json({models:[]});}) as any});assert.equal(unavailable.status,'not_run');assert.equal(n,1);
let rejectedCalls=0;
const rejected=await checkGemini({key,allowance:'free',transport:(async()=>{
  rejectedCalls++;
  if(rejectedCalls===1)return Response.json({models:[{name:`models/${modelId}`,supportedGenerationMethods:['generateContent']}]});
  return Response.json({error:{code:403,message:key,status:'PERMISSION_DENIED'}},{status:403});
}) as any});
assert.equal(rejected.status,'failed');assert.equal(rejectedCalls,2);assert.ok(!JSON.stringify(rejected).includes(key));
const variants=[];
for(const text of ['OK.','Okay','Unrelated response '+key]) {
  let count=0;
  const outcome=await checkGemini({key,allowance:'free',transport:(async()=>{
    count++;
    if(count===1)return Response.json({models:[{name:`models/${modelId}`,supportedGenerationMethods:['generateContent']}]});
    return new Response('data: '+JSON.stringify({candidates:[{content:{role:'model',parts:[{text}]},finishReason:'STOP'}],usageMetadata:{promptTokenCount:6,candidatesTokenCount:2,totalTokenCount:8}})+'\n\n',{headers:{'Content-Type':'text/event-stream'}});
  }) as any});
  assert.equal(outcome.status,'passed_with_warning');assert.equal(outcome.inferenceSucceeded,true);
  assert.equal(outcome.outputMatchedFixture,false);assert.equal(outcome.fixtureStatus,'mismatch');
  assert.equal(outcome.generationAccepted,true);assert.equal(outcome.stopReason,'stop');
  assert.equal(count,2);assert.ok(!JSON.stringify(outcome).includes(key));
  variants.push({variant:outcome.fixtureVariant,status:outcome.status,fixtureStatus:outcome.fixtureStatus});
}
let transportCalls=0;
const brokenGeneration=await checkGemini({key,allowance:'free',transport:(async()=>{
  transportCalls++;if(transportCalls===1)return Response.json({models:[{name:`models/${modelId}`,supportedGenerationMethods:['generateContent']}]});
  throw Error(key);
}) as any});
assert.equal(brokenGeneration.status,'failed');assert.equal(brokenGeneration.generationAccepted,false);
assert.equal(brokenGeneration.httpStatus,undefined);assert.equal(transportCalls,2);
assert.ok(!JSON.stringify(brokenGeneration).includes(key));
const evidence={kind:'SYNTHETIC_GEMINI_TRANSPORT_FIXTURES_NO_NETWORK_NO_INFERENCE',passed:true,model:modelId,checks:['missing key and allowance gate send nothing','pinned provider parses fixture SSE','one model listing and one capped generation','no tools or response/key leakage','401/402/403/429 stop without retry','unlisted model stops without fallback'],fixtureResult:success,variants};
writeFileSync(evidencePath('gemini-check-synthetic.json'),JSON.stringify(evidence,null,2)+'\n');console.log(JSON.stringify({passed:true,kind:evidence.kind}));
