const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'interrupted']);

/**
 * What the phone does with one open request after a drop or a new Start.
 * The phone in ios/QSiri/VoiceSession.swift follows the same actions.
 *
 * intent `start` is the Start button. It never submits.
 * intent `check` is the next read of a job the phone already has.
 * intent `submit` is a new open_request. It submits only when nothing is open.
 * A remembered job is not submitted again. A finished job is cleared and left finished.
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
  return { action: 'read', submit: false, clear: false, jobId: rememberedJobId };
}
