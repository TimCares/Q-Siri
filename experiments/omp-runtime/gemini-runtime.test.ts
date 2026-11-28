import './paths.mjs';
import { runGeminiRuntime } from './gemini-runtime.ts';
import { modelId } from './gemini-check.ts';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { evidencePath } from './paths.mjs';

const key = 'synthetic-runtime-key-not-a-credential';

function sse(text: string) {
  return new Response(
    'data: ' + JSON.stringify({
      candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 6, candidatesTokenCount: 1, totalTokenCount: 7 },
    }) + '\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } },
  );
}

const missing = await runGeminiRuntime({ allowance: 'free', holdMs: 20, cancelHoldMs: 80 });
assert.equal(missing.status, 'not_run');
assert.equal(missing.runtimeScenariosVerified, false);

const gated = await runGeminiRuntime({ key, holdMs: 20, cancelHoldMs: 80 });
assert.equal(gated.status, 'not_run');

let generationCalls = 0;
const transport = (async (_input: any, init: any) => {
  assert.equal(new Headers(init.headers).get('x-goog-api-key'), key);
  generationCalls++;
  await new Promise((r) => setTimeout(r, 5));
  if (init.signal?.aborted) throw Error('aborted');
  return sse('OK');
}) as any;

const passed = await runGeminiRuntime({
  key,
  allowance: 'free',
  transport,
  holdMs: 40,
  cancelHoldMs: 400,
});
assert.equal(passed.status, 'passed', JSON.stringify(passed));
assert.equal(passed.runtimeScenariosVerified, true);
assert.equal(passed.requests.generation, 1);
assert.equal(generationCalls, 1);
assert.equal(passed.quick.running, 2);
assert.ok(passed.quickMs < 50);
assert.equal(passed.jobs.filter((j: any) => j.status === 'completed').length, 1);
assert.equal(passed.jobs.filter((j: any) => j.status === 'cancelled').length, 1);
assert.ok(!JSON.stringify(passed).includes(key));
assert.ok(!JSON.stringify(passed).includes('OK'));

let rejectedCalls = 0;
const rejected = await runGeminiRuntime({
  key,
  allowance: 'free',
  holdMs: 10,
  cancelHoldMs: 200,
  transport: (async () => {
    rejectedCalls++;
    return new Response(JSON.stringify({ error: { message: key } }), { status: 403 });
  }) as any,
});
assert.equal(rejected.status, 'failed');
assert.equal(rejected.runtimeScenariosVerified, false);
assert.equal(rejectedCalls, 1);
assert.ok(!JSON.stringify(rejected).includes(key));

const evidence = {
  kind: 'SYNTHETIC_GEMINI_NATIVE_ASYNC_RUNTIME_NO_NETWORK',
  passed: true,
  model: modelId,
  checks: [
    'missing key and allowance gate send nothing',
    'one capped generation through native AsyncJobManager',
    'quick local response while two jobs run',
    'targeted cancel before second generation',
    'no key or response-text leakage',
    'provider rejection stops without retry',
  ],
  fixtureResult: passed,
};
writeFileSync(evidencePath('gemini-runtime-synthetic.json'), JSON.stringify(evidence, null, 2) + '\n');
console.log(JSON.stringify({ passed: true, kind: evidence.kind }));
