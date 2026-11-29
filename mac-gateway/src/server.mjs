import http from 'node:http';
import { bearerOk } from './auth.mjs';

const JOB_ID = /^\/v1\/jobs\/([0-9a-fA-F-]{36})$/;
const CANCEL_ID = /^\/v1\/jobs\/([0-9a-fA-F-]{36})\/cancel$/;
const OPEN_CANCEL_ID = /^\/v1\/open-requests\/([0-9a-fA-F-]{36})\/cancel$/;

function send(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
  return status;
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 4096) {
        fail(Object.assign(new Error('Body too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      if (size === 0) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(parsed);
      } catch {
        reject(Object.assign(new Error('Invalid JSON'), { statusCode: 400 }));
      }
    });
    req.on('error', (error) => fail(error.statusCode ? error : Object.assign(error, { statusCode: 400 })));
  });
}

function parseAfter(url) {
  const raw = url.searchParams.get('after');
  if (raw == null || raw === '') return 0;
  if (!/^\d+$/.test(raw)) {
    throw Object.assign(new Error('after must be a non-negative integer'), { statusCode: 400 });
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) {
    throw Object.assign(new Error('after must be a non-negative integer'), { statusCode: 400 });
  }
  return value;
}

export function startServer({ host, port, token, runtime, mintLiveToken = null }) {
  const server = http.createServer(async (req, res) => {
    const started = performance.now();
    let statusCode = 500;
    const pathOnly = (req.url || '/').split('?')[0];
    try {
      if (!bearerOk(req.headers.authorization, token)) {
        statusCode = send(res, 401, { error: 'unauthorized' });
        return;
      }
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (req.method === 'GET' && url.pathname === '/v1/health') {
        statusCode = send(res, 200, runtime.health());
        return;
      }
      if (url.pathname === '/v1/live-token') {
        if (req.method !== 'POST') {
          statusCode = send(res, 405, { error: 'method not allowed' });
          return;
        }
        if (typeof mintLiveToken !== 'function') {
          statusCode = send(res, 503, { error: 'Gemini API key is not configured on the Mac' });
          return;
        }
        const body = await readJson(req);
        const minted = await mintLiveToken(body);
        statusCode = send(res, 201, minted);
        return;
      }
      if (url.pathname === '/v1/commands') {
        if (req.method !== 'POST') {
          statusCode = send(res, 405, { error: 'method not allowed' });
          return;
        }
        const body = await readJson(req);
        const outcome = runtime.submit(body);
        statusCode = send(res, outcome.created ? 201 : 200, { job: outcome.job });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/v1/events') {
        const jobId = url.searchParams.get('jobId');
        statusCode = send(res, 200, runtime.events(parseAfter(url), jobId));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/v1/open-requests') {
        statusCode = send(res, 200, { requests: runtime.listOpenRequests() });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/v1/jobs') {
        const requestKey = url.searchParams.get('requestKey');
        if (!requestKey) {
          statusCode = send(res, 400, { error: 'requestKey is required' });
          return;
        }
        const job = runtime.getJobByKey(requestKey);
        if (!job) {
          statusCode = send(res, 404, { error: 'job not found' });
          return;
        }
        statusCode = send(res, 200, { job });
        return;
      }
      const openCancelMatch = url.pathname.match(OPEN_CANCEL_ID);
      if (openCancelMatch) {
        if (req.method !== 'POST') {
          statusCode = send(res, 405, { error: 'method not allowed' });
          return;
        }
        const body = await readJson(req);
        if (body == null || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length > 0) {
          statusCode = send(res, 400, { error: 'Unexpected fields' });
          return;
        }
        const result = runtime.cancelOpenRequest(openCancelMatch[1].toLowerCase());
        if (!result) {
          statusCode = send(res, 404, { error: 'job not found' });
          return;
        }
        statusCode = send(res, 200, result);
        return;
      }
      const cancelMatch = url.pathname.match(CANCEL_ID);
      if (cancelMatch) {
        if (req.method !== 'POST') {
          statusCode = send(res, 405, { error: 'method not allowed' });
          return;
        }
        const result = runtime.cancel(cancelMatch[1].toLowerCase());
        if (!result) {
          statusCode = send(res, 404, { error: 'job not found' });
          return;
        }
        statusCode = send(res, 200, result);
        return;
      }
      const jobMatch = url.pathname.match(JOB_ID);
      if (jobMatch) {
        if (req.method !== 'GET') {
          statusCode = send(res, 405, { error: 'method not allowed' });
          return;
        }
        const job = runtime.getJob(jobMatch[1].toLowerCase());
        if (!job) {
          statusCode = send(res, 404, { error: 'job not found' });
          return;
        }
        statusCode = send(res, 200, { job });
        return;
      }
      statusCode = send(res, 404, { error: 'not found' });
    } catch (error) {
      statusCode = Number.isInteger(error.statusCode) ? error.statusCode : 500;
      if (statusCode === 500) console.error(error);
      if (!res.headersSent) send(res, statusCode, { error: statusCode === 500 ? 'internal error' : error.message });
    } finally {
      if (process.env.QSIRI_GATEWAY_DEBUG === '1') {
        const elapsed = (performance.now() - started).toFixed(1);
        console.error(`${req.method || 'UNKNOWN'} ${pathOnly} ${statusCode} ${elapsed}ms`);
      }
    }
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 5_000;
  server.listen(port, host);
  return server;
}
