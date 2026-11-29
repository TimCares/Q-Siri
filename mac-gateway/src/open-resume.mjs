const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'interrupted']);

/**
 * What the phone does with one open request after a drop, a new Start, or new words.
 * The phone in ios/QSiri/VoiceSession.swift follows the same actions.
 *
 * intent `start` is the Start button. It never submits.
 * intent `check` is the next read of a job the phone already has. It never submits.
 * intent `submit` is a new open_request with new words. While a job is still running,
 * it starts another job and leaves the first one running. It does not submit when
 * the Mac cannot be checked, so a lost read cannot send the remembered words again.
 * A finished job is not repeated. A later submit can start.
 * `found: false` means the id is not on the Mac. `job: null` with `found: true` means the check could not reach the Mac.
 */
export function nextOpenCheck({ rememberedJobId, job, intent, found = true }) {
  const openIntent = intent === 'submit';
  const idle = { action: 'idle', submit: false, clear: false, jobId: null };
  if (typeof rememberedJobId !== 'string' || rememberedJobId.length === 0) {
    if (openIntent) return { action: 'submit', submit: true, clear: false, jobId: null };
    return idle;
  }
  if (!found) {
    if (openIntent) return { action: 'submit', submit: true, clear: true, jobId: null };
    return { action: 'missing', submit: false, clear: true, jobId: null };
  }
  if (job == null) {
    return { action: 'read', submit: false, clear: false, jobId: rememberedJobId };
  }
  if (job.command && job.command !== 'open.request') {
    return { action: 'ignore', submit: openIntent, clear: true, jobId: null };
  }
  if (job.id && job.id !== rememberedJobId) {
    return { action: 'read', submit: false, clear: false, jobId: rememberedJobId };
  }
  if (TERMINAL.has(job.status)) {
    if (openIntent) return { action: 'submit-new', submit: true, clear: true, jobId: null };
    return { action: 'finished', submit: false, clear: true, jobId: job.id ?? rememberedJobId };
  }
  if (openIntent) return { action: 'submit-another', submit: true, clear: false, jobId: null };
  return { action: 'read', submit: false, clear: false, jobId: rememberedJobId };
}

/**
 * Every open request the phone still has, oldest first. A new job is added and the others stay.
 * The phone keeps this list in OpenJobStore.
 */
export function rememberOpenJob(rememberedJobIds, jobId) {
  const ids = Array.isArray(rememberedJobIds) ? rememberedJobIds.filter((id) => typeof id === 'string' && id) : [];
  if (typeof jobId !== 'string' || jobId.length === 0 || ids.includes(jobId)) return ids;
  return [...ids, jobId];
}

/** A finished job leaves the list once its result is said. The other jobs stay. */
export function forgetOpenJob(rememberedJobIds, jobId) {
  return (Array.isArray(rememberedJobIds) ? rememberedJobIds : []).filter((id) => id !== jobId);
}

/**
 * The next check of every job the phone has. Each id is only read. `jobs[id]` is that read:
 * a job, `null` when the Mac could not be checked, or `undefined` when the id is not on the Mac.
 * A submit adds one new job and never repeats a remembered one.
 */
export function nextOpenChecks({ rememberedJobIds, jobs = {}, intent }) {
  const checks = rememberOpenJob(rememberedJobIds, null).map((id) => {
    const found = jobs[id] !== undefined;
    const decision = nextOpenCheck({ rememberedJobId: id, job: found ? jobs[id] : null, intent: 'check', found });
    return { id, ...decision, said: decision.action === 'finished' ? spokenOpenResult(jobs[id]) : null };
  });
  return { checks, submit: intent === 'submit' };
}

/**
 * What the voice says when an open request is finished. The phone's describeOpen says the same.
 * A file path only comes from a completed job's previewPath. Progress is never a result.
 */
export function spokenOpenResult(job) {
  if (!job || !TERMINAL.has(job.status)) return null;
  switch (job.status) {
    case 'completed': {
      const preview = job.result && typeof job.result.previewPath === 'string' ? job.result.previewPath : '';
      if (preview) return `The file is on this Mac at ${preview}. Ran ${job.executionCount} time.`;
      return 'The request finished without a local file.';
    }
    case 'failed':
      return 'The request failed. No file path.';
    case 'cancelled':
      return 'The request was stopped.';
    default:
      return 'The request was interrupted on the Mac and was not run again. No file path.';
  }
}
