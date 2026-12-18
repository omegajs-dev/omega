/**
 * request: the one API-fetch layer behind every surface's `omega.request()`. A
 * context builds its own with `createRequest(deps)`:
 *   getApiUrl()          -> base API url (required for route-relative paths)
 *   getIdToken(force)    -> fresh Firebase ID token, or null when signed out
 *   onProperties(props)  -> optional; the response's parsed omega-properties header
 *   onUnauthorized()     -> optional, never awaited; an authenticated request got a 401
 *
 * `wakeup: true` changes the SHAPE of the call: it warms a cold backend and
 * returns nothing (see the branch below).
 */

import { createLogger } from './logger.js';

const logger = createLogger('request');


const PROPERTIES_HEADER = 'omega-properties';

// The route every wakeup aims at, on every surface. A wakeup never runs a route
// (the backend's middleware answers first), so the path is only a label. The
// public liveness probe, because it stays harmless if that answer ever fails to
// come first.
const WAKEUP_ROUTE = '/omega/health';

// Delay between retry attempts (options.tries)
const RETRY_DELAY = 500;

function createRequest(deps) {
  if (typeof deps?.getApiUrl !== 'function' || typeof deps?.getIdToken !== 'function') {
    throw new Error('createRequest requires getApiUrl and getIdToken deps');
  }

  return async function request(url, options = {}) {
    // Route-relative paths resolve through the host's getApiUrl(); absolute urls pass through
    const target = url.startsWith('/')
      ? `${deps.getApiUrl()}${url}`
      : url;

    // A wakeup is a fire-and-forget ping that warms a cold backend: its
    // middleware answers BEFORE it loads a route or authenticates. Nothing is
    // read back, no token is minted, and a dead network resolves like a live one.
    if (options.wakeup) {
      fetch(withWakeupParam(target), { method: 'GET' }).catch(() => {});
      return;
    }

    const headers = { ...(options.headers || {}) };

    // Attach a fresh Bearer ID token unless the caller opted out (public routes)
    if (options.auth !== false) {
      const idToken = await Promise.resolve(deps.getIdToken(true)).catch(() => null);

      if (idToken) {
        headers['Authorization'] = `Bearer ${idToken}`;
      } else {
        logger.warn('No authenticated user — sending without Authorization. Did auth settle yet?');
      }
    }

    // JSON-encode object bodies (strings/FormData/URLSearchParams pass through)
    let body = options.body;
    if (body && typeof body === 'object' && !isRawBody(body)) {
      body = JSON.stringify(body);
      if (!hasHeader(headers, 'content-type')) {
        headers['Content-Type'] = 'application/json';
      }
    }

    // Fetch with bounded retries (network errors + 5xx) and an optional
    // per-attempt timeout — the wonderful-fetch semantics the legacy
    // authorizedFetch callers relied on (tries, timeout).
    const tries = Math.max(1, options.tries || 1);
    let response;
    let properties;
    let data;
    // The last attempt's signal stays armed through the body read, as the
    // native timeout signal does, and is dropped once the request settles.
    let timeout = null;

    try {
      for (let attempt = 1; ; attempt++) {
        timeout = options.timeout ? timeoutSignal(options.timeout) : null;
        try {
          response = await fetch(target, {
            ...options,
            // A body with no explicit method infers POST: fetch throws a
            // TypeError on GET/HEAD carrying a body, so the GET default is
            // never right there.
            method: options.method || (options.body ? 'POST' : 'GET'),
            headers,
            body,
            ...(timeout ? { signal: timeout.signal } : {}),
          });

          if (response.status < 500 || attempt >= tries) {
            break;
          }
        } catch (e) {
          if (attempt >= tries) {
            throw e;
          }
        }

        timeout?.clear();
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY));
      }

      // omega-properties rides EVERY assistant response (success and error)
      properties = parseProperties(response.headers.get(PROPERTIES_HEADER));
      if (properties && deps.onProperties) {
        deps.onProperties(properties);
      }

      data = await parseBody(response);
    } catch (e) {
      throw toTimeoutError(e, timeout);
    } finally {
      timeout?.clear();
    }

    if (!response.ok) {
      // The backend refused this token, so ask the Auth server whether the session
      // still exists at all. Never awaited and never fatal: the caller's error
      // must not wait on a token refresh, and a probe that fails is not this
      // request's failure.
      if (options.auth !== false && response.status === 401) {
        Promise.resolve(deps.onUnauthorized?.()).catch(() => {});
      }

      const message = (data && typeof data === 'object' && data.message)
        || (typeof data === 'string' && data)
        || `Request failed with status ${response.status}`;
      const error = new Error(message);
      error.code = response.status;
      error.properties = properties;
      error.data = data;
      throw error;
    }

    if (options.output === 'complete') {
      return { status: response.status, ok: response.ok, headers: response.headers, data, properties };
    }

    return data;
  };
}

// Merge server usage (current counters + plan limits) from an omega-properties
// payload into the top-level `usage` bindings key — the same key auth settle
// seeds, so `data-omega-bind` elements refresh automatically after every request.
// Shape per feature: { monthly, daily, ..., limit }.
function mergeUsageIntoBindings(bindings, properties) {
  const current = properties?.usage?.current;
  if (!current || !Object.keys(current).length) {
    return;
  }

  const limits = properties.usage.limits || {};
  const existing = bindings.getContext().usage || {};
  const usage = { ...existing };

  for (const key of Object.keys(current)) {
    usage[key] = {
      ...existing[key],
      ...current[key],
      // A key the server reports usage for but omits from limits must not
      // clobber the catalog-seeded limit from auth settle
      limit: limits[key] ?? existing[key]?.limit ?? 0,
    };
  }

  bindings.update({ usage });
}

function parseProperties(raw) {
  if (!raw) {
    return null;
  }

  try {
    return JSON.parse(raw);
  } catch (e) {
    logger.warn('Failed to parse omega-properties header:', e.message);
    return null;
  }
}

async function parseBody(response) {
  const contentType = response.headers.get('content-type') || '';

  if (contentType.includes('application/json')) {
    return response.json().catch(() => null);
  }

  return response.text();
}

// The param rides the URL because a wakeup is a GET, and the middleware reads
// it from the request data it merges the query string into.
function withWakeupParam(url) {
  return `${url}${url.includes('?') ? '&' : '?'}wakeup=true`;
}

// A request that ran out its own timeout fails with omega's plain words, not
// the browser's "signal timed out"; `name` and `code` stay testable.
const TIMEOUT_MESSAGE = 'The server took too long to answer. Try again.';

function timeoutError() {
  const error = new Error(TIMEOUT_MESSAGE);
  error.name = 'TimeoutError';
  error.code = 'TIMEOUT';
  return error;
}

function toTimeoutError(error, timeout) {
  if (!timeout?.signal.aborted) {
    return error;
  }
  const reason = timeout.signal.reason;
  if (reason?.name === 'TimeoutError' || error?.name === 'TimeoutError') {
    return timeoutError();
  }
  return error;
}

// One attempt's abort signal. The native timeout signal is newer than the
// es2020 floor, so a browser without it gets a controller a timer aborts with
// the same TimeoutError; `clear` drops that timer once the attempt settles.
function timeoutSignal(ms) {
  if (typeof AbortSignal.timeout === 'function') {
    return { signal: AbortSignal.timeout(ms), clear: () => {} };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException('signal timed out', 'TimeoutError')), ms);
  return { signal: controller.signal, clear: () => clearTimeout(timer) };
}

function hasHeader(headers, name) {
  return Object.keys(headers).some((key) => key.toLowerCase() === name);
}

function isRawBody(body) {
  return (typeof FormData !== 'undefined' && body instanceof FormData)
    || (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams)
    || (typeof Blob !== 'undefined' && body instanceof Blob)
    || (typeof ArrayBuffer !== 'undefined' && body instanceof ArrayBuffer);
}

export { createRequest, mergeUsageIntoBindings, WAKEUP_ROUTE };
export default createRequest;
