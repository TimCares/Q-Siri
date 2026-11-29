const STEP = /^[1-9][0-9]?\/[1-9][0-9]?$/;
const COMPLETION_LINE = /^(done|complete|completed|finished|100%|100)$/i;

function oneDecimalPercent(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) return null;
  const scaled = value * 10;
  if (Math.abs(scaled - Math.round(scaled)) > 1e-6) return null;
  return Math.round(scaled) / 10;
}

function validStep(value) {
  if (typeof value !== 'string' || !STEP.test(value)) return false;
  const [current, total] = value.split('/').map(Number);
  return current <= total;
}

function stepFromPair(current, total) {
  if (!Number.isSafeInteger(current) || !Number.isSafeInteger(total)) return null;
  if (current < 1 || total < current || total > 99) return null;
  return `${current}/${total}`;
}

function readStep(source) {
  if (!source || typeof source !== 'object') return null;
  if (validStep(source.step)) return source.step;
  return stepFromPair(source.step, source.total);
}

function readPercent(source) {
  if (!source || typeof source !== 'object') return null;
  return oneDecimalPercent(source.percent) ?? oneDecimalPercent(source.percentage);
}

/** Step or percent copied from fields the worker set. Text and token counts are not a percent. */
export function workerMeasure(event) {
  if (!event || typeof event !== 'object') return {};
  const sources = [event, event.partialResult, event.partialResult?.details, event.result, event.result?.details];
  let step = null;
  let percent = null;
  for (const source of sources) {
    step ??= readStep(source);
    percent ??= readPercent(source);
  }
  step ??= stepFromPair(event.attempt, event.maxAttempts);
  const measure = {};
  if (step) measure.step = step;
  if (percent != null) measure.percent = percent;
  return measure;
}

function targetName(args) {
  if (!args || typeof args !== 'object') return '';
  const raw = args.path ?? args.file ?? args.filePath ?? args.file_path ?? args.filename;
  if (typeof raw !== 'string') return '';
  const base = raw.split(/[\\/]/).filter(Boolean).pop() || '';
  if (!/^[A-Za-z0-9._-]{1,40}$/.test(base)) return '';
  return base;
}

function toolLine(event) {
  if (typeof event.toolName !== 'string' || !/^[A-Za-z0-9._-]{1,32}$/.test(event.toolName)) return null;
  const target = targetName(event.args);
  return target ? `${event.toolName} ${target}` : event.toolName;
}

/**
 * A short status line from one worker event.
 * agent_end and agent_settled are not progress: the job is finished only when the process exits.
 * Returns null when the event does not say what it is doing.
 */
export function progressFromWorkerEvent(event) {
  if (!event || typeof event !== 'object') return null;
  let line = null;
  switch (event.type) {
    case 'agent_start':
    case 'turn_start':
      line = 'Working';
      break;
    case 'tool_execution_start':
    case 'tool_execution_update':
    case 'tool_execution_end':
      line = toolLine(event);
      break;
    case 'auto_retry_start':
      line = 'Retrying';
      break;
    case 'compaction_start':
      line = 'Compacting';
      break;
    default:
      return null;
  }
  if (!line) return null;
  return { line, ...workerMeasure(event) };
}

/** Durable progress text. Step and percent are included only when present. */
export function formatProgress(update) {
  if (!update || typeof update !== 'object' || typeof update.line !== 'string') return null;
  const line = update.line.replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (line.length < 1 || line.length > 80 || COMPLETION_LINE.test(line)) return null;
  const payload = { kind: 'progress', line };
  if (Object.hasOwn(update, 'step') && validStep(update.step)) payload.step = update.step;
  if (Object.hasOwn(update, 'percent')) {
    const percent = oneDecimalPercent(update.percent);
    if (percent != null) payload.percent = percent;
  }
  const text = JSON.stringify(payload);
  return text.length <= 200 ? text : null;
}
