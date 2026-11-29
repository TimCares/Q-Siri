const ENDPOINT = 'https://generativelanguage.googleapis.com/v1alpha/auth_tokens';
const MODEL = /^[a-zA-Z0-9._-]+$/;

function httpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function iso(date) {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

const HINTS = {
  400: 'Google rejected the token request. Check the API key and request configuration.',
  401: 'Google did not authenticate the API key on the Mac.',
  403: "Google denied token creation. Check this key's API restrictions and existing project access.",
  404: 'Google did not find the token endpoint.',
  429: 'Existing quota or rate limit reached. Do not purchase access or increase quota.',
};

/** Safe for clients and logs. Never includes response bodies, keys, or tokens. */
export function safeTokenFailure(status) {
  if (!Number.isInteger(status) || status < 100 || status > 599) {
    return 'Token request failed: unrecognized HTTP status.';
  }
  return `Token request failed: HTTP ${status}. ${HINTS[status] || 'Google service error; retry later if temporary.'}`;
}

export function liveTokenBody(model, now = new Date(), systemInstruction = undefined) {
  if (typeof model !== 'string' || !MODEL.test(model)) throw httpError(400, 'Invalid model name');
  return {
    uses: 1,
    expireTime: iso(new Date(now.getTime() + 10 * 60 * 1000)),
    newSessionExpireTime: iso(new Date(now.getTime() + 60 * 1000)),
    bidiGenerateContentSetup: {
      model: `models/${model}`,
      generationConfig: { responseModalities: ['AUDIO'] },
      ...(systemInstruction ? { systemInstruction: { parts: [{ text: systemInstruction }] } } : {}),
    },
    // Lock model and audio modality only, so the phone can add mac_ping at setup.
    fieldMask: systemInstruction
      ? 'model,generationConfig.responseModalities,systemInstruction'
      : 'model,generationConfig.responseModalities',
  };
}

/**
 * Mints one single-use Live credential. The long-lived key stays in this process.
 * Each call is a new credential. Command idempotency is a separate ledger path.
 */
export function createLiveMinter({ apiKey = '', defaultModel = 'gemini-3.8-live', fetchImpl = globalThis.fetch, now = () => new Date(), hindsightUrl = null } = {}) {
  const key = typeof apiKey === 'string' ? apiKey.trim() : '';
  return {
    configured: key.length > 0,
    async mint(requestBody) {
      if (!key) throw httpError(503, 'Gemini API key is not configured on the Mac');
      if (requestBody == null) requestBody = {};
      if (typeof requestBody !== 'object' || Array.isArray(requestBody)) {
        throw httpError(400, 'JSON object required');
      }
      const extra = Object.keys(requestBody).filter((name) => name !== 'model');
      if (extra.length > 0) throw httpError(400, 'Unexpected fields');
      const model = requestBody.model ?? defaultModel;

      let systemInstruction;
      if (hindsightUrl) {
        try {
          const res = await fetchImpl(`${hindsightUrl}/v1/default/banks/qsiri/reflect`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ query: 'User profile and preferences', budget: 'low' }),
            signal: AbortSignal.timeout(3000),
          });
          if (res.ok) {
            const data = await res.json();
            if (data.content) {
              systemInstruction = `<mental_models>\n${data.content}\n</mental_models>`;
            }
          }
        } catch {
          // A missing memory service must not block a Live session.
        }
      }

      const body = liveTokenBody(model, now(), systemInstruction);
      let response;
      try {
        response = await fetchImpl(ENDPOINT, {
          method: 'POST',
          headers: {
            'x-goog-api-key': key,
            'content-type': 'application/json',
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(8_000),
        });
      } catch (error) {
        if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
          throw httpError(504, 'Token request failed: network timeout.');
        }
        throw httpError(502, 'Token request failed: network/DNS/TLS connection.');
      }
      const raw = await response.text();
      if (!response.ok) throw httpError(502, safeTokenFailure(response.status));
      if (raw.length > 65_536) throw httpError(502, 'Token request failed: unexpected token response.');
      let payload;
      try {
        payload = JSON.parse(raw);
      } catch {
        throw httpError(502, 'Token request failed: unexpected token response.');
      }
      const name = payload?.name;
      if (typeof name !== 'string' || !name.startsWith('auth_tokens/')) {
        throw httpError(502, 'Token request failed: unexpected token response.');
      }
      return {
        token: name,
        model,
        uses: 1,
        newSessionExpireTime: body.newSessionExpireTime,
        expireTime: body.expireTime,
      };
    },
  };
}
