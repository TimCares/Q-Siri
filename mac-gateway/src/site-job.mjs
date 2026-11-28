import { buildSite } from '../../site-worker/run.mjs';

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

export function prepareSiteArgs(args) {
  const body = assertArgs(args, ['title']);
  if (typeof body.title !== 'string') throw httpError(400, 'title must be 1 to 80 characters');
  const title = body.title.trim();
  if (title.length < 1 || title.length > 80 || /[\u0000-\u001f]/.test(title)) {
    throw httpError(400, 'title must be 1 to 80 characters');
  }
  return { title };
}

export function createSiteBuilder({ repoRoot, build = buildSite } = {}) {
  if (typeof repoRoot !== 'string' || repoRoot.length === 0) {
    throw new Error('Site worker requires a repository root');
  }
  return {
    prepare: prepareSiteArgs,
    run(args, signal, progress, meta) {
      return build({
        repoRoot,
        jobId: meta?.jobId,
        title: args.title,
        signal,
        onProgress: progress,
      });
    },
  };
}
