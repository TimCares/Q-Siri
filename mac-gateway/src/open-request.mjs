import { runOpenRequest } from '../../site-worker/run.mjs';

function httpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function assertArgs(args, allowed) {
  if (args == null) return {};
  if (typeof args !== 'object' || Array.isArray(args)) throw httpError(400, 'args must be an object');
  for (const key of Object.keys(args)) {
    if (!allowed.includes(key)) throw httpError(400, 'Unexpected arguments');
  }
  return args;
}

export function prepareOpenArgs(args) {
  const body = assertArgs(args, ['text']);
  if (typeof body.text !== 'string') throw httpError(400, 'text must be 1 to 4000 characters');
  const text = body.text.trim();
  if (text.length < 1 || text.length > 4000 || /[\u0000-\u001f]/.test(text)) {
    throw httpError(400, 'text must be 1 to 4000 characters');
  }
  return { text };
}

export function createOpenRequest({ repoRoot, ompRoot, run = runOpenRequest } = {}) {
  if (typeof repoRoot !== 'string' || repoRoot.length === 0) {
    throw new Error('Open requests require a repository root');
  }
  return {
    prepare: prepareOpenArgs,
    run(args, signal, progress, meta) {
      return run({
        repoRoot,
        ompRoot,
        jobId: meta?.jobId,
        text: args.text,
        signal,
        onProgress: progress,
      });
    },
  };
}
