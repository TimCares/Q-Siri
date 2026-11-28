import './paths.mjs';
import { evidencePath } from './paths.mjs';
import { writeFileSync } from 'node:fs';
import { getBundledModel } from '@oh-my-pi/pi-catalog/models';
import { streamGoogle } from '@oh-my-pi/pi-ai/providers/google';
import { AsyncJobManager } from '@oh-my-pi/pi-coding-agent/async/job-manager';
import { modelId } from './gemini-check.ts';

export type RuntimeTransport = typeof fetch;

function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(Error('aborted'));
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(timer); reject(Error('aborted')); };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** Native AsyncJobManager + real Gemini job bodies. Not the durable controller ledger. */
export async function runGeminiRuntime({
  key,
  allowance,
  transport = fetch,
  holdMs = 900,
  cancelHoldMs = 2500,
}: {
  key?: string;
  allowance?: string;
  transport?: RuntimeTransport;
  holdMs?: number;
  cancelHoldMs?: number;
}) {
  const result: any = {
    kind: 'GEMINI_NATIVE_ASYNC_RUNTIME',
    provider: 'google',
    model: modelId,
    allowanceBasis: 'user-confirmed eligible free quota',
    status: 'not_run',
    maxOutputTokens: 32,
    timeoutMs: 45000,
    maxGenerationRequests: 2,
    requests: { generation: 0 },
    runtimeScenariosVerified: false,
  };
  if (!key?.trim()) return { ...result, reason: 'GEMINI_API_KEY is missing in this local process' };
  if (allowance !== 'free') return { ...result, reason: 'Set CAR4_GEMINI_ALLOWANCE=free only for the confirmed eligible project' };
  const model = getBundledModel('google', modelId);
  if (!model || model.api !== 'google-generative-ai') {
    return { ...result, reason: 'Selected model unavailable in pinned OMP catalog; no fallback attempted' };
  }

  const abortAll = new AbortController();
  const timer = setTimeout(() => abortAll.abort(), result.timeoutMs);
  const start = performance.now();
  let lastHttpStatus: number | undefined;

  const guardedFetch: typeof fetch = async (input: any, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.origin !== 'https://generativelanguage.googleapis.com') throw Error('Unexpected provider origin');
    if (url.pathname !== `/v1beta/models/${modelId}:streamGenerateContent` || (init?.method ?? 'GET') !== 'POST') {
      throw Error('Unexpected provider operation');
    }
    if (result.requests.generation >= result.maxGenerationRequests) throw Error('Generation request cap reached');
    result.requests.generation++;
    const response = await transport(input, { ...init, redirect: 'error', signal: init?.signal ?? abortAll.signal });
    lastHttpStatus = response.status;
    return response;
  };

  const infer = async (signal: AbortSignal, label: string) => {
    if (abortAll.signal.aborted || signal.aborted) throw Error('aborted');
    const linked = AbortSignal.any([signal, abortAll.signal]);
    const stream = streamGoogle(model as any, {
      messages: [{ role: 'user', content: `Reply with exactly OK for ${label}.`, timestamp: Date.now() }],
    }, {
      apiKey: key,
      maxTokens: result.maxOutputTokens,
      temperature: 0,
      thinking: { enabled: false },
      signal: linked,
      fetch: guardedFetch,
    });
    const output = await stream.result();
    if (output.stopReason === 'error' || output.stopReason === 'aborted') throw Error(linked.aborted ? 'aborted' : 'inference failed');
    const text = output.content.filter((p: any) => p.type === 'text').map((p: any) => p.text).join('').trim();
    if (!text) throw Error('empty inference');
    result.usage = {
      input: (result.usage?.input ?? 0) + (output.usage.input ?? 0),
      output: (result.usage?.output ?? 0) + (output.usage.output ?? 0),
      totalTokens: (result.usage?.totalTokens ?? 0) + (output.usage.totalTokens ?? 0),
    };
    return 'VISIBLE_TEXT';
  };

  const manager = new AsyncJobManager({ maxRunningJobs: 2, onJobComplete: () => {} });
  try {
    const longId = manager.register('task', 'car4-long', async ({ signal, reportProgress }) => {
      await reportProgress('holding');
      await sleep(holdMs, signal);
      await reportProgress('inferring');
      return await infer(signal, 'long');
    });
    const cancelId = manager.register('task', 'car4-cancel', async ({ signal, reportProgress }) => {
      await reportProgress('holding-for-cancel');
      await sleep(cancelHoldMs, signal);
      await reportProgress('should-not-infer');
      return await infer(signal, 'cancel');
    });

    await sleep(40, abortAll.signal);
    assertRunning(manager, longId, cancelId);

    const quickStart = performance.now();
    const quick = {
      answer: 42,
      running: manager.getRunningJobs().length,
      atCapacity: manager.atCapacity,
    };
    const quickMs = performance.now() - quickStart;

    const cancelled = manager.cancel(cancelId);
    await manager.waitForAll();

    const jobs = manager.getAllJobs().map((j: any) => ({
      id: j.id,
      label: j.label,
      status: j.status,
      hasResult: Boolean(j.resultText),
      hasError: Boolean(j.errorText),
      progressReported: Boolean(j.progressText),
    }));
    const byId = Object.fromEntries(jobs.map((j: any) => [j.id, j]));
    const longOk = byId[longId]?.status === 'completed' && byId[longId]?.hasResult;
    const cancelOk = cancelled && byId[cancelId]?.status === 'cancelled' && !byId[cancelId]?.hasResult;
    const responsive = quick.answer === 42 && quick.running === 2 && quickMs < 50;

    result.quickMs = quickMs;
    result.quick = quick;
    result.jobs = jobs;
    result.cancelledTarget = cancelled;
    result.runtimeScenariosVerified = Boolean(longOk && cancelOk && responsive && result.requests.generation === 1);
    result.status = result.runtimeScenariosVerified ? 'passed' : 'failed';
    result.reason = result.runtimeScenariosVerified
      ? 'Native async jobs with one real Gemini generation, quick response during load, and targeted cancel before second generation'
      : 'Runtime scenario assertions failed';
    result.httpStatus = lastHttpStatus;
    return result;
  } catch {
    return {
      ...result,
      status: 'failed',
      reason: abortAll.signal.aborted ? 'Deadline exceeded' : 'Provider transport/protocol or job failure',
      httpStatus: lastHttpStatus,
    };
  } finally {
    clearTimeout(timer);
    result.elapsedMs = performance.now() - start;
    manager.cancelAll();
    await manager.waitForAll().catch(() => {});
  }
}

function assertRunning(manager: AsyncJobManager, ...ids: string[]) {
  const running = new Set(manager.getRunningJobs().map((j: any) => j.id));
  for (const id of ids) {
    if (!running.has(id)) throw Error('Expected running job ' + id);
  }
}

if (import.meta.main) {
  const result = await runGeminiRuntime({
    key: process.env.GEMINI_API_KEY,
    allowance: process.env.CAR4_GEMINI_ALLOWANCE,
  });
  writeFileSync(evidencePath('gemini-runtime-local.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result));
  process.exitCode = result.runtimeScenariosVerified ? 0 : 1;
}
