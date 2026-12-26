/**
 * The tools a handler-loading case reads: the outcome a promise settled with,
 * real requests served by a handler on a local server, and the one Google sends as
 * an account signs in.
 * (Underscore-prefixed: the runner skips _ files in discovery.)
 */

/**
 * What a promise settled with, flattened for assertion.
 * @param {Promise<*>} promise - The call under test.
 * @returns {Promise<{ resolved: * } | { rejected: * }>} Its value, or its rejection.
 */
async function settle(promise) {
  try {
    return { resolved: await promise };
  } catch (e) {
    return { rejected: e };
  }
}

/**
 * Requests served by `handle` on one local express app (the body handed over as Cloud Functions
 * does: JSON parsed, anything else as its raw bytes), answered and closed. None is handed over
 * before the last has arrived, so the handler holds them all at once.
 * @param {Function} handle - `(req, res) => ...`, the app's one handler.
 * @param {Array<string|{ path: string, method?: string, body?: *, headers?: object }>} requests - Each a path, or the request; a FormData body is sent as multipart, a Buffer as it stands, any other as JSON.
 * @param {{ signal?: AbortSignal }} [options] - `signal` gives up on an answer that never comes, the case's own `t.signal`
 * @returns {Promise<Array<{ status: number, text: string }>>} The answers, in the requests' order.
 */
async function serveTogether(handle, requests, { signal } = {}) {
  const express = require('express');
  const app = express();
  const allHere = Promise.withResolvers();
  let arrived = 0;

  app.use(express.json());
  app.use(express.raw({ type: () => true, verify: (req, res, bytes) => { req.rawBody = bytes; } }));
  app.use((req, res, next) => {
    arrived += 1;
    if (arrived === requests.length) allHere.resolve();
    allHere.promise.then(() => next());
  });
  app.use((req, res) => handle(req, res));

  const server = await new Promise((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });

  /** One request sent, and its answer read. */
  const send = async (request) => {
    const { path: urlPath, method = 'GET', body, headers = {} } = typeof request === 'string' ? { path: request } : request;
    const response = await fetch(`http://127.0.0.1:${server.address().port}${urlPath}`, body === undefined || body instanceof FormData || Buffer.isBuffer(body)
      ? { signal, method, headers, body }
      : { signal, method, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

    return { status: response.status, text: await response.text() };
  };

  try {
    return await Promise.all(requests.map(send));
  } finally {
    server.close();
  }
}

/**
 * One request served by `handle`, as serveTogether serves several.
 * @param {Function} handle - `(req, res) => ...`, the app's one handler.
 * @param {string|{ path: string, method?: string, body?: *, headers?: object }} request - A path, or the request.
 * @returns {Promise<{ status: number, text: string }>} The answer.
 */
async function serveOnce(handle, request) {
  const [answer] = await serveTogether(handle, [request]);

  return answer;
}

/**
 * The request Google sends a blocking function as an account signs in: one signed token,
 * which only a process with the emulator's own switch (`skipTokenVerification`) takes unchecked.
 * @param {object} account
 * @param {string} account.uid
 * @param {string} account.email
 * @param {string} [account.time] - When Google sent it (default now)
 * @returns {{ path: string, method: string, body: object }} The request, as `serveOnce` takes it.
 */
function signInRequest({ uid, email, time = new Date().toISOString() }) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const seconds = Math.floor(Date.parse(time) / 1000);
  const claims = {
    iss: 'https://securetoken.google.com/demo-functions',
    aud: 'https://omega-authbeforesignin-demo.run.app',
    iat: seconds,
    exp: seconds + 60,
    sub: uid,
    event_id: 'signin-event',
    event_type: 'beforeSignIn',
    ip_address: '203.0.113.9',
    user_agent: 'Mozilla/5.0 (Functions Suite)',
    locale: 'de-DE',
    sign_in_method: 'password',
    user_record: {
      uid,
      email,
      email_verified: false,
      provider_data: [{ provider_id: 'password', uid: email, email }],
      metadata: { creation_time: seconds * 1000, last_sign_in_time: seconds * 1000 },
    },
  };
  const jwt = [part({ alg: 'RS256', typ: 'JWT' }), part(claims), Buffer.from('signature').toString('base64url')].join('.');

  return { path: '/', method: 'POST', body: { data: { jwt } } };
}

module.exports = { settle, serveOnce, serveTogether, signInRequest };
