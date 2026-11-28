function httpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function isInt(value) {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

function assertArgs(args, allowed) {
  if (args == null) return {};
  if (typeof args !== 'object' || Array.isArray(args)) throw httpError(400, 'args must be an object');
  for (const key of Object.keys(args)) {
    if (!allowed.includes(key)) throw httpError(400, 'Unexpected arguments');
  }
  return args;
}

function abortError() {
  const error = new Error('aborted');
  error.code = 'ABORT';
  return error;
}

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(abortError());
    }
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

const COMMANDS = {
  'test.ping': {
    validate(args) {
      assertArgs(args, []);
      return {};
    },
    async run() {
      return { pong: true };
    },
  },
  'test.sleep': {
    validate(args) {
      const body = assertArgs(args, ['ms', 'steps']);
      const steps = body.steps ?? 4;
      if (!isInt(body.ms) || body.ms < 50 || body.ms > 10000) {
        throw httpError(400, 'test.sleep ms must be an integer from 50 to 10000');
      }
      if (!isInt(steps) || steps < 1 || steps > 20) {
        throw httpError(400, 'test.sleep steps must be an integer from 1 to 20');
      }
      return { ms: body.ms, steps };
    },
    async run(args, signal, progress) {
      const slice = Math.max(1, Math.floor(args.ms / args.steps));
      for (let step = 1; step <= args.steps; step += 1) {
        await wait(slice, signal);
        progress(`${step}/${args.steps}`);
      }
      return { sleptMs: slice * args.steps, steps: args.steps };
    },
  },
  'test.fail': {
    validate(args) {
      const body = assertArgs(args, ['ms']);
      const ms = body.ms ?? 0;
      if (!isInt(ms) || ms < 0 || ms > 1000) {
        throw httpError(400, 'test.fail ms must be an integer from 0 to 1000');
      }
      return { ms };
    },
    async run(args, signal) {
      if (args.ms > 0) await wait(args.ms, signal);
      throw new Error('Deliberate fixture failure');
    },
  },
};

/** Allowlisted commands only. Other Messages commands are rejected before a job row exists. */
export function parseCommand(command, rawArgs, context = {}) {
  if (typeof command !== 'string' || command.length === 0 || command.length > 64) {
    throw httpError(400, 'command is required');
  }
  if (command === 'messages.send') {
    const messages = context.messages;
    if (!messages) throw httpError(400, 'The test contact is not named');
    const args = messages.prepare(rawArgs ?? {});
    return {
      command,
      args,
      run(prepared, signal) {
        return messages.send(prepared, signal);
      },
    };
  }
  if (/^messages(\.|$)/i.test(command)) {
    throw httpError(400, 'That Messages command is not enabled');
  }
  if (command === 'open.request') {
    const requests = context.requests;
    if (!requests) throw httpError(400, 'Open requests are not enabled');
    const args = requests.prepare(rawArgs ?? {});
    return {
      command,
      args,
      run(prepared, signal, progress, meta) {
        return requests.run(prepared, signal, progress, meta);
      },
    };
  }
  if (command === 'calendar.create') {
    const calendar = context.calendar;
    if (!calendar) throw httpError(400, 'Calendar is not enabled');
    const args = calendar.prepare(rawArgs ?? {});
    return {
      command,
      args,
      run(prepared, signal, _progress, meta) {
        return calendar.create(prepared, signal, meta);
      },
    };
  }
  const spec = COMMANDS[command];
  if (!spec) throw httpError(400, 'Unknown command');
  return { command, args: spec.validate(rawArgs ?? {}), run: spec.run };
}
