/**
 * Boot-layer test: background's notes commands (src/assets/js/components/background/notes.js)
 * in the packaged extension, asked from an extension page over the real messenger.
 *
 * The worker, its auth lane, omega.request, the toolbar badge and the offscreen parser
 * are the built ones. Only the worker's `fetch` is answered here, since past it are
 * Google's sign-in and the brand's API, both a cloud: it records each call to /notes,
 * and refuses what it has no answer for. Run `npx omega build` first.
 */
const assert = require('node:assert/strict');
const { describe, test, extension, callPage, evaluateInWorker } = require('@omega.js/extension/test');

const NOTES = '/notes';

// An unsigned token: the SDK reads its claims and never its signature.
const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const TOKEN = `${part({ alg: 'none' })}.${part({ sub: 'uid-1', iat: 0, exp: 4102444800 })}.x`;

// Runs in the worker: what its fetch answers until the next case, by the end of the path, which is
// the same at Google and at the emulator of a testing build.
function answerFetch({ token, notes }) {
  const calls = globalThis.notesCalls = [];
  const answers = {
    'accounts:signInWithCustomToken': () => ({ idToken: token, refreshToken: token, expiresIn: '3600' }),
    'accounts:lookup': () => ({ users: [{ localId: 'uid-1', email: 'ada@brand.test' }] }),
    '/v1/token': () => ({ access_token: token, refresh_token: token, expires_in: '3600', user_id: 'uid-1' }),
    '/omega/user': () => ({ user: {} }),
    '/notes': ({ method, body }) => {
      if (method === 'POST') return { note: { id: 'new', text: body.text } };
      return method === 'DELETE' ? { id: body.id } : { notes };
    },
  };

  globalThis.fetch = async (address, { method = 'GET', headers = {}, body } = {}) => {
    const { pathname, search } = new URL(address);
    const key = Object.keys(answers).find((end) => pathname.endsWith(end));
    if (!key) throw new TypeError(`no answer for ${pathname}`);
    const asked = { method, body: key === '/notes' && body ? JSON.parse(body) : undefined };
    if (key === '/notes') calls.push({ url: `${pathname}${search}`, ...asked, signed: headers.Authorization === `Bearer ${token}` });
    return Response.json(answers[key](asked));
  };
}

/**
 * Background as a case finds it: signed out, its badge clear, its fetch answered with `notes`.
 * @param {{notes?: object[]}} [options]
 * @returns {Promise<{send: Function, signIn: Function, calls: Function, badge: Function}>} `send(message)` is a
 *   message from an extension page and its answer, `calls()` what reached the API so far.
 */
async function background({ notes = [] } = {}) {
  const { id, page, worker } = await extension();
  const session = await worker();
  const inWorker = (fn, ...args) => evaluateInWorker(session, id, `(${fn})(...${JSON.stringify(args)})`);

  // The manifest opened as a page: an extension page that runs no code of its own
  const sender = await page();
  await sender.goto(`chrome-extension://${id}/manifest.json`);
  const send = (message) => callPage(sender, async (sent) => (await chrome.runtime.sendMessage(sent)) ?? null, { destination: 'background', ...message });

  // One worker serves the whole file, so the last case's account leaves first
  assert.deepStrictEqual(await send({ command: 'omega:signOut' }), { success: true });
  await inWorker(answerFetch, { token: TOKEN, notes });

  return {
    send,
    calls: () => inWorker(() => globalThis.notesCalls),
    badge: () => inWorker(() => chrome.action.getBadgeText({})),
    signIn: () => signInOnSite({ page, send, inWorker }),
  };
}

// Runs in the worker: the address of the website's sign-in page that opened in a tab, which closes again.
async function takeSignInTab() {
  const tabs = await chrome.tabs.query({});
  const { id, url, pendingUrl } = tabs.find((tab) => (tab.pendingUrl || tab.url || '').includes('/signin?'));
  await chrome.tabs.remove(id);
  return pendingUrl || url;
}

/**
 * Sign background in the way a user does: "Sign in" opens the brand's site, whose answer comes on
 * its /token page, served by request interception; background closes that tab once the account is its own.
 */
async function signInOnSite({ page, send, inWorker }) {
  await send({ command: 'omega:signIn' });
  const answer = new URL(new URL(await inWorker(takeSignInTab)).searchParams.get('returnUrl'));
  answer.searchParams.set('authToken', 'a-custom-token');

  const tab = await page();
  const closed = new Promise((resolve) => { tab.once('close', resolve); });
  await tab.setBypassServiceWorker(true);
  await tab.setRequestInterception(true);
  tab.on('request', (request) => (request.isNavigationRequest()
    ? request.respond({ status: 200, contentType: 'text/html', body: '<!doctype html>' })
    : request.abort()));

  // The tab may close before its load is told, which rejects the goto
  await tab.goto(answer.href).catch((error) => { if (!tab.isClosed()) throw error; });
  await closed;
}

describe('background notes commands (packaged)', () => {
  test('signed out: notes:count answers 0 without calling the API, and notes:list refuses', async () => {
    const { send, calls } = await background();

    assert.deepStrictEqual(await send({ command: 'notes:count' }), { ok: true, count: 0 });
    assert.deepStrictEqual(await send({ command: 'notes:list' }), { ok: false, error: 'Sign in to use notes.' });
    assert.deepStrictEqual(await calls(), []);
  });

  test('signed in: the first notes:count lists once, the next answers from the cache, and the badge follows', async () => {
    const { send, signIn, calls, badge } = await background({ notes: [{ id: 'a' }, { id: 'b' }] });
    await signIn();

    assert.deepStrictEqual(await send({ command: 'notes:count' }), { ok: true, count: 2 });
    assert.deepStrictEqual(await send({ command: 'notes:count' }), { ok: true, count: 2 });

    assert.deepStrictEqual(await calls(), [{ url: `${NOTES}?limit=100`, method: 'GET', signed: true }]);
    assert.strictEqual(await badge(), '2');
  });

  test('notes:create posts the offscreen-parsed text and moves the count up; notes:delete moves it down', async () => {
    const { send, signIn, calls, badge } = await background({ notes: [{ id: 'a' }] });
    await signIn();
    await send({ command: 'notes:count' });

    const created = await send({ command: 'notes:create', payload: { text: '<b>hi</b> there' } });
    assert.deepStrictEqual(created, { ok: true, note: { id: 'new', text: 'hi there' } });
    assert.deepStrictEqual((await calls())[1], { url: NOTES, method: 'POST', body: { text: 'hi there' }, signed: true });
    assert.deepStrictEqual(await send({ command: 'notes:count' }), { ok: true, count: 2 });
    assert.strictEqual(await badge(), '2');

    assert.deepStrictEqual(await send({ command: 'notes:delete', payload: { id: 'a' } }), { ok: true, id: 'a' });
    assert.deepStrictEqual((await calls())[2], { url: NOTES, method: 'DELETE', body: { id: 'a' }, signed: true });
    assert.deepStrictEqual(await send({ command: 'notes:count' }), { ok: true, count: 1 });
    assert.strictEqual(await badge(), '1');

    // No list beyond the first: create and delete moved the cache
    assert.strictEqual((await calls()).filter((call) => call.method === 'GET').length, 1);
  });

  test('a payload that is not a non-empty string is refused before any call', async () => {
    const { send, signIn, calls } = await background();
    await signIn();

    assert.deepStrictEqual(
      await send({ command: 'notes:create', payload: { text: 42 } }),
      { ok: false, error: 'notes: "text" must be a non-empty string.' },
    );
    assert.deepStrictEqual(
      await send({ command: 'notes:delete', payload: { id: '  ' } }),
      { ok: false, error: 'notes: "id" must be a non-empty string.' },
    );
    assert.deepStrictEqual(await calls(), []);
  });

  // The side panel and the notes page name their person: background can be somebody else's by the time they ask
  test('a change that names the person background is signed in as goes out, and one that names another is refused before any call', async () => {
    const { send, signIn, calls } = await background();
    await signIn();
    const refused = { ok: false, error: 'Somebody else is signed in now, so nothing was sent. Check who is signed in and try again.' };

    assert.deepStrictEqual(await send({ command: 'notes:create', payload: { text: 'hi', uid: 'uid-2' } }), refused);
    assert.deepStrictEqual(await send({ command: 'notes:delete', payload: { id: 'a', uid: 'uid-2' } }), refused);
    assert.deepStrictEqual(await calls(), []);

    assert.deepStrictEqual(await send({ command: 'notes:delete', payload: { id: 'a', uid: 'uid-1' } }), { ok: true, id: 'a' });
    assert.deepStrictEqual(await calls(), [{ url: NOTES, method: 'DELETE', body: { id: 'a' }, signed: true }]);
  });

  test('a sign-out drops the cached count and clears the badge', async () => {
    const { send, signIn, badge } = await background({ notes: [{ id: 'a' }] });
    await signIn();
    await send({ command: 'notes:count' });
    assert.strictEqual(await badge(), '1');

    await send({ command: 'omega:signOut' });

    assert.strictEqual(await badge(), '');
    assert.deepStrictEqual(await send({ command: 'notes:count' }), { ok: true, count: 0 });
  });

  test('commands it does not own, and messages addressed elsewhere, are left alone', async () => {
    const { send } = await background();

    assert.strictEqual((await send({ command: 'omega:syncAuth' })).needsSync, false, 'the auth lane answers its own');
    assert.strictEqual(await send({ command: 'toString' }), null, 'nobody answers');
    assert.strictEqual(await send({ command: 'notes:count', destination: 'popup' }), null);
  });
});
