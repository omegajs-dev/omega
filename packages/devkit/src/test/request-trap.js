/**
 * The one request trap over a test's browser: it answers each request a page
 * makes by the routes it is handed, records one to a tracking or error service
 * and answers it 204, refuses the rest, and answers every CORS preflight. A
 * case's page (case-page.js) and the user flows' `newPage` both stand on it.
 */

// A Sentry ingest host: `o1.ingest.sentry.io`, `o1.ingest.us.sentry.io`.
const SENTRY_INGEST_HOST = /(^|\.)ingest\.([a-z]+\.)?sentry\.io$/;

// The hosts web's analytics loads its scripts from, and where those and the client send events.
const TRACKING_HOSTS = new Set([
  'www.google-analytics.com',
  'www.googletagmanager.com',
  'connect.facebook.net',
  'www.facebook.com',
  'analytics.tiktok.com',
]);

// What one route answers with, and the two forms of its key.
const ANSWER_KEYS = ['status', 'json', 'body', 'headers', 'abort'];
const ROUTE_KEY = /^(?:([A-Z]+) )?(\/.*|https?:\/\/.+)$/;

/**
 * Whether a route key names this request: `[METHOD ]/path` on any host, or
 * `[METHOD ]https://host/path`. The query is never part of a key.
 * @param {string} key - The route key.
 * @param {{method: string, url: string}} request - The request.
 * @returns {boolean}
 */
function matches(key, { method, url }) {
  const [, wanted, address] = ROUTE_KEY.exec(key) || [];
  if (!address || address.includes('?')) {
    throw new Error(`"${key}" is no route key: it is "/path" or "https://host/path", a method and a space ahead of it when wanted, and no query`);
  }
  const { origin, pathname } = new URL(url);
  return (!wanted || wanted === method) && (address === pathname || address === origin + pathname);
}

// A request as the suite reads it, its body parsed when it is JSON.
function recordOf({ method, url, headers, body }, kind) {
  const { pathname, searchParams } = new URL(url);
  let parsed = body;
  try {
    parsed = JSON.parse(body);
  } catch {
    // No body, or one that is not JSON: it stays as it was sent.
  }
  return { method, url, path: pathname, query: Object.fromEntries(searchParams), headers, body: parsed, kind };
}

// The headers that let a page on another origin read an answer and its own headers.
function corsHeaders(request, answered) {
  return {
    'access-control-allow-origin': request.headers.origin || '*',
    'access-control-allow-credentials': 'true',
    'access-control-allow-methods': request.headers['access-control-request-method'] || request.method,
    'access-control-allow-headers': request.headers['access-control-request-headers'] || '*',
    'access-control-expose-headers': Object.keys(answered).join(', '),
  };
}

// A route's answer as the response the browser takes.
function responseOf(answer, request) {
  const unknown = Object.keys(answer).find((name) => !ANSWER_KEYS.includes(name));
  if (unknown) throw new Error(`a route's answer takes ${ANSWER_KEYS.join(', ')}, and no "${unknown}"`);
  const { status = 200, json, body = '', headers = {} } = answer;
  const text = /\.m?js$/.test(new URL(request.url).pathname) ? 'text/javascript' : 'text/html; charset=utf-8';
  const type = json === undefined ? text : 'application/json';
  const given = Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), String(value)]));
  return {
    status,
    headers: { 'content-type': type, ...corsHeaders(request, given), ...given },
    body: json === undefined ? body : JSON.stringify(json),
  };
}

/**
 * The puppeteer page request `paused`, as the trap takes one.
 * @param {object} paused - Puppeteer's HTTPRequest.
 * @returns {object} The request, with its three ends: `respond`, `refuse`, `pass`.
 */
const pageRequest = (paused) => ({
  method: paused.method(),
  url: paused.url(),
  headers: paused.headers(),
  // Asked only when there is one: the ask on a navigation with no body never settles.
  body: async () => (paused.hasPostData() ? paused.postData() ?? paused.fetchPostData() : undefined),
  respond: (response) => paused.respond(response),
  // An aborted navigation leaves the page where it is; a failed one takes it to Chrome's error page.
  refuse: () => paused.abort(paused.isNavigationRequest() ? 'aborted' : 'failed'),
  pass: () => paused.continue(),
});

// What Chrome, or puppeteer for it, says of a request, a page or a session that is gone.
const GONE = /Invalid InterceptionId|No target with given id|Target closed|Session closed/;

/**
 * The answer to a command on something that may be gone, a page closing under it.
 * @param {Promise<*>} sent - The command.
 * @returns {Promise<*>} Its answer, undefined when its subject is gone; any other error passes on.
 */
const unlessGone = (sent) => sent.catch((error) => {
  if (!GONE.test(error.message)) throw error;
});

/**
 * The same over the browser target's own `Fetch.requestPaused`, where a request
 * no page makes is paused: a service worker's script, its fetches, a popup's.
 * @param {object} browserSession - The browser target's CDP session.
 * @param {object} paused - The event.
 * @returns {object}
 */
function browserRequest(browserSession, { requestId, request, resourceType }) {
  const session = { send: (method, params) => unlessGone(browserSession.send(method, params)) };
  return {
    method: request.method,
    url: request.url,
    headers: Object.fromEntries(Object.entries(request.headers).map(([name, value]) => [name.toLowerCase(), value])),
    body: async () => request.postData,
    respond: ({ status, headers, body }) => session.send('Fetch.fulfillRequest', {
      requestId,
      responseCode: status,
      responseHeaders: Object.entries(headers).map(([name, value]) => ({ name, value })),
      body: Buffer.from(body).toString('base64'),
    }),
    refuse: () => session.send('Fetch.failRequest', { requestId, errorReason: resourceType === 'Document' ? 'Aborted' : 'Failed' }),
    pass: () => session.send('Fetch.continueRequest', { requestId }),
  };
}

/**
 * A trap over one page's requests.
 * @param {object} [options]
 * @param {Object<string, object|Function>} [options.routes] - Key to answer, the first match winning: `{ status, json | body,
 *   headers }`, `{ abort: true }`, or a function in Node that is handed the request and answers one.
 * @param {{url: string, html: string}} [options.home] - The page's own address, its first load answered `html` unrecorded.
 * @param {(host: string) => boolean} [options.passes] - The hosts let through to the network, unrecorded.
 * @returns {{answer: Function, requests: Function, faults: Function}} `answer(request)` ends one paused request,
 *   `requests(key?)` is the record in order, `faults()` the lines of what no route answered or a route got wrong.
 */
function requestTrap({ routes = {}, home = null, passes = () => false } = {}) {
  // A bad key throws here, at the caller, rather than at the first request.
  Object.keys(routes).forEach((key) => matches(key, { method: 'GET', url: 'https://brand.test/' }));
  const record = [];
  const broken = [];
  const unhashed = (url) => new URL(url).href.split('#')[0];
  let landed = false;

  async function end(request) {
    const url = new URL(request.url);
    if (!url.hostname || passes(url.hostname)) return request.pass();
    const key = Object.keys(routes).find((name) => matches(name, request));
    const own = home !== null && request.method === 'GET' && unhashed(request.url) === unhashed(home.url);
    if (key === undefined && own && !landed) {
      landed = true;
      return request.respond(responseOf({ body: home.html }, request));
    }
    if (key === undefined && request.method === 'OPTIONS') return request.respond(responseOf({ status: 204 }, request));
    // Chrome asks for the icon of any page by itself.
    if (key === undefined && url.pathname === '/favicon.ico') return request.refuse();

    const beacon = TRACKING_HOSTS.has(url.hostname) || SENTRY_INGEST_HOST.test(url.hostname);
    const kind = key !== undefined || own ? 'route' : (beacon ? 'beacon' : 'unrouted');
    const asked = recordOf({ ...request, body: await request.body() }, kind);
    record.push(asked);
    if (kind === 'unrouted') return request.refuse();
    if (kind === 'beacon') return request.respond(responseOf({ status: 204 }, request));
    if (key === undefined) return request.respond(responseOf({ body: home.html }, request));

    const route = routes[key];
    let answer;
    try {
      answer = typeof route === 'function' ? await route(asked) : route;
      if (!answer.abort) answer = responseOf(answer, request);
    } catch (error) {
      broken.push(`the route "${key}": ${error.message}`);
      return request.refuse();
    }
    return answer.abort ? request.refuse() : request.respond(answer);
  }

  return {
    answer: (request) => end(request).catch((error) => {
      broken.push(`the answer to ${request.method} ${request.url}: ${error.message}`);
    }),
    requests: (key) => record.filter((asked) => key === undefined || matches(key, asked)),
    faults: () => [
      ...record.filter(({ kind }) => kind === 'unrouted').map(({ method, url }) => `no route answers ${method} ${url}`),
      ...broken,
    ],
  };
}

module.exports = { requestTrap, pageRequest, browserRequest, unlessGone, SENTRY_INGEST_HOST, TRACKING_HOSTS };
