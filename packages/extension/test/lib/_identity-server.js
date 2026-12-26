/**
 * A scratch brand whose background signs in for real, with a local server in the place of
 * the auth emulator and the brand's API: `omegaExtension({ ...BRAND, ports: server.ports })`,
 * then `signIn(t, extension)` as a person does: "Sign in", and the answer on a page of the
 * website a testing build opens, the local one. Any custom token is one person, `UID`, whose
 * stored account is empty, but REFUSED_TOKEN, which the server turns away as Google does.
 */
const http = require('node:http');
const assert = require('node:assert/strict');
const { SPAWN_TIMEOUT } = require('@omega.js/extension/test');
const { answerOf, REFUSED_TOKEN } = require('../../dist/vendor/devkit/test/sign-in-trips.js');

// The local website, with a port as a running one has: no machine resolves the name, so a tab that
// opens there never lands on the developer's own.
const SITE = 'https://local.test:4000';
// Its live site, which no local run may open or hear of, and a Firebase that names a host of its
// own, which no page of a sign-in may open on
const BRAND = { url: 'https://brand.test', origin: SITE, cloud: { provider: 'firebase', config: { apiKey: 'fake-api-key', authDomain: 'auth.test', projectId: 'demo-scratch' } } };
// A token on the website's own page that no sign-in asked for.
const UNASKED = `${SITE}/token?authToken=a-custom-token`;

const UID = 'uid-1';
const FRESH_TOKEN = 'a-fresh-custom-token';
// The reason the SDK gives for a token the server turned away.
const REFUSAL = 'auth/invalid-custom-token';

// An unsigned token, as the emulator gives: the SDK reads its claims and never its signature.
const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const ID_TOKEN = `${part({ alg: 'none' })}.${part({ sub: UID, iat: 0, exp: 4102444800 })}.x`;

const SIGN_IN_CALL = 'accounts:signInWithCustomToken';
// Google's answer about a saved session, which a worker's restore waits for.
const RESTORE_CALL = 'accounts:lookup';
// Background's read of its stored account, and where it asks for a token to hand a page.
const ACCOUNT_READ = '/omega/user';
const TOKEN_ROUTE = '/omega/user/token';

// What each address answers, by the end of its path.
const ANSWERS = {
  [SIGN_IN_CALL]: { idToken: ID_TOKEN, refreshToken: 'a-refresh-token', expiresIn: '3600' },
  [RESTORE_CALL]: { users: [{ localId: UID, email: 'ada@brand.test' }] },
  '/securetoken.googleapis.com/v1/token': { access_token: ID_TOKEN, refresh_token: 'a-refresh-token', expires_in: '3600', user_id: UID },
  [ACCOUNT_READ]: { user: {} },
  [TOKEN_ROUTE]: { token: FRESH_TOKEN },
};

// A request's body, as JSON.
async function bodyOf(request) {
  let text = '';
  for await (const chunk of request) text += chunk;
  return JSON.parse(text);
}

/**
 * Start the server.
 * @returns {Promise<{ports: {hosting: number, auth: number}, tokens: Function, asked: Function, accountReads: Function, answers: Function, hold: Function, close: Function}>}
 *   `ports` is the `dev.ports` of a background that talks to it; `tokens()` is each custom token it signed
 *   somebody in with, `asked(end)` the `Authorization` of each call so far to the address that ends so, null for none,
 *   and `accountReads()` counts the reads of the stored account; `answers(end, body)` is what an address answers from
 *   now on. `hold(end)` keeps the calls to one waiting, the stored account's unless named, and a worker that restores
 *   its session in its start with them, until the function it answers is called.
 */
async function identityServer() {
  const tokens = [];
  const calls = [];
  const bodies = { ...ANSWERS };
  let held = { end: null, until: null };

  const asked = (end) => calls.filter((call) => call.end === end).map(({ authorization }) => authorization);

  const server = http.createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    const end = Object.keys(bodies).find((ending) => pathname.endsWith(ending));
    const answer = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };

    if (!end) return answer(404, { message: `no answer for ${pathname}` });
    if (end === SIGN_IN_CALL) {
      const { token } = await bodyOf(req);
      if (token === REFUSED_TOKEN) return answer(400, { error: { code: 400, message: 'INVALID_CUSTOM_TOKEN' } });
      tokens.push(token);
    }
    calls.push({ end, authorization: req.headers.authorization ?? null });
    if (end === held.end) await held.until;
    return answer(200, bodies[end]);
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const { port } = server.address();

  return {
    ports: { hosting: port, auth: port },
    tokens: () => tokens.slice(),
    asked,
    accountReads: () => asked(ACCOUNT_READ).length,
    answers(end, body) { bodies[end] = body; },
    hold(end = ACCOUNT_READ) {
      const { promise, resolve } = Promise.withResolvers();
      held = { end, until: promise };
      return resolve;
    },
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}

/**
 * The page of the website a sign-in has opened in a tab. Nothing serves it here, so the tab is
 * closed again, as a person may do, and the case brings the answer in itself.
 * @param {object} t - The case.
 * @param {object} extension - What `omegaExtension` answered.
 * @returns {Promise<string>} Its address, once it is there.
 */
async function openedPage(t, extension) {
  let opened = null;
  await t.waitFor(async () => {
    opened = await extension.inWorker(async () => {
      const tabs = await chrome.tabs.query({});
      return tabs.map(({ id, url, pendingUrl }) => ({ id, url: pendingUrl || url })).find(({ url }) => url.startsWith('https:') && url.includes('returnUrl=')) ?? null;
    });
    assert.ok(opened, 'no page of the website opened');
  }, { timeout: SPAWN_TIMEOUT });

  await extension.inWorker((id) => chrome.tabs.remove(id), opened.id);
  return opened.url;
}

/**
 * Start a sign-in where the session lives.
 * @param {object} t - The case.
 * @param {object} extension - What `omegaExtension` answered.
 * @returns {Promise<string>} The address of the page that opened.
 */
async function startSignIn(t, extension) {
  await extension.inWorker(async () => { await omega.auth.signIn(); });
  return openedPage(t, extension);
}

/**
 * Sign background in on the brand's site: background closes the tab, and the browser keeps the session.
 * @param {object} t - The case.
 * @param {object} extension - What `omegaExtension` answered.
 * @param {{page?: string, token?: string, uid?: string}} [options] - The page the answer comes on, in place of the one the
 *   sign-in names, the token it brings, and whose that is.
 * @returns {Promise<void>} Settles once background's account is the person's.
 */
async function signIn(t, extension, { page = null, token = 'a-custom-token', uid = UID } = {}) {
  const answer = answerOf(await startSignIn(t, extension), { token });
  const tab = await extension.visit(t, page ? `${page}${new URL(answer).search}` : answer);
  await t.waitFor(async () => {
    assert.ok(tab.isClosed(), 'background never closed the sign-in tab');
    assert.strictEqual(await extension.inWorker(() => omega.auth.user.uid ?? null), uid);
  }, { timeout: SPAWN_TIMEOUT });
}

module.exports = {
  identityServer, startSignIn, openedPage, signIn, SITE, BRAND, UNASKED, UID, ID_TOKEN, FRESH_TOKEN, REFUSAL, RESTORE_CALL, TOKEN_ROUTE,
};
