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
  'weather.current': {
    validate(args) {
      const body = assertArgs(args, ['location']);
      if (typeof body.location !== 'string' || body.location.trim().length === 0) {
        throw httpError(400, 'weather.current location must be a non-empty string');
      }
      return { location: body.location.trim() };
    },
    async run(args, signal) {
      const url = new URL(`https://wttr.in/${encodeURIComponent(args.location)}?format=j1`);
      const response = await fetch(url.href, {
        headers: { 'Accept': 'application/json' },
        signal
      });
      if (!response.ok) {
        throw new Error(`Weather service returned ${response.status}`);
      }
      const data = await response.json();
      const current = data.current_condition[0];
      return {
        location: args.location,
        temperatureC: current.temp_C,
        temperatureF: current.temp_F,
        condition: current.weatherDesc[0].value,
        windKmph: current.windspeedKmph,
        humidity: current.humidity
      };
    },
  },
};

/** Allowlisted commands only. Other Messages commands are rejected before a job row exists. */
export function parseCommand(command, rawArgs, context = {}) {
  if (typeof command !== 'string' || command.length === 0 || command.length > 64) {
    throw httpError(400, 'command is required');
  }

  let parsedArgs;
  let originalRun;

  if (command === 'messages.send') {
    const messages = context.messages;
    if (!messages) throw httpError(400, 'Messages are not enabled');
    parsedArgs = messages.prepare(rawArgs ?? {});
    originalRun = (prepared, signal) => messages.send(prepared, signal);
  } else if (/^messages(\.|$)/i.test(command)) {
    throw httpError(400, 'That Messages command is not enabled');
  } else if (command === 'notes.create') {
    const notes = context.notes;
    if (!notes) throw httpError(400, 'Notes are not enabled');
    parsedArgs = notes.prepare(rawArgs ?? {});
    originalRun = (prepared, signal) => notes.create(prepared, signal);
  } else if (/^notes(\.|$)/i.test(command)) {
    throw httpError(400, 'That Notes command is not enabled');
  } else if (command === 'reminders.create') {
    const reminders = context.reminders;
    if (!reminders) throw httpError(400, 'Reminders are not enabled');
    parsedArgs = reminders.prepare(rawArgs ?? {});
    originalRun = (prepared, signal) => reminders.create(prepared, signal);
  } else if (/^reminders(\.|$)/i.test(command)) {
    throw httpError(400, 'That Reminders command is not enabled');
  } else if (command === 'mail.send') {
    const mail = context.mail;
    if (!mail) throw httpError(400, 'Mail is not enabled');
    parsedArgs = mail.prepare(rawArgs ?? {});
    originalRun = (prepared, signal) => mail.send(prepared, signal);
  } else if (/^mail(\.|$)/i.test(command)) {
    throw httpError(400, 'That Mail command is not enabled');
  } else if (command === 'open.request') {
    const requests = context.requests;
    if (!requests) throw httpError(400, 'Open requests are not enabled');
    parsedArgs = requests.prepare(rawArgs ?? {});
    originalRun = (prepared, signal, progress, meta) => requests.run(prepared, signal, progress, meta);
  } else if (command === 'calendar.create') {
    const calendar = context.calendar;
    if (!calendar) throw httpError(400, 'Calendar is not enabled');
    parsedArgs = calendar.prepare(rawArgs ?? {});
    originalRun = (prepared, signal, _progress, meta) => calendar.create(prepared, signal, meta);
  } else {
    const spec = COMMANDS[command];
    if (!spec) throw httpError(400, 'Unknown command');
    parsedArgs = spec.validate(rawArgs ?? {});
    originalRun = spec.run;
  }

  return {
    command,
    args: parsedArgs,
    async run(prepared, signal, progress, meta) {
      if (context.hindsightUrl) {
        try {
          const res = await globalThis.fetch(`${context.hindsightUrl}/v1/default/banks/qsiri/memories/recall`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ query: `${command} ${JSON.stringify(prepared)}`, max_tokens: 500 }),
          });
          if (res.ok) {
            const data = await res.json();
            if (data.results && data.results.length > 0 && meta) {
              meta.memories = data.results.map((item) => item.content).join('\n');
            }
          }
        } catch {
          // Recall is best-effort. The command still runs.
        }
      }

      let result;
      let error;
      try {
        result = await originalRun(prepared, signal, progress, meta);
        return result;
      } catch (caught) {
        error = caught;
        throw caught;
      } finally {
        if (context.hindsightUrl) {
          globalThis.fetch(`${context.hindsightUrl}/v1/default/banks/qsiri/memories`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              items: [{
                content: `Job ${command} executed with args ${JSON.stringify(prepared)}. ${error ? `Failed: ${error.message}` : `Result: ${JSON.stringify(result ?? null)}`}`,
              }],
              async: true,
            }),
          }).catch(() => {});
        }
      }
    },
  };
}
