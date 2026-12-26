/**
 * Where the connections callback page lands.
 *
 * A brand page can start a connect from its own surface and get the visitor back:
 * `authorize` takes a `returnUrl` path, it rides the encrypted state, and `tokenize`
 * answers it. This suite is the browser half: the page lands on what came back, and
 * only when it is a path on this site. That re-check is not redundant with the
 * backend's: the value arrives over the wire and is assigned to `location`.
 *
 * The REAL page module runs over its own markup in a page. Every landing is a dead
 * address, so the page stays put and the trap says where it went.
 */
const assert = require('node:assert/strict');
const { describe, test, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const path = require('node:path');
const { brandPage } = require('../../../lib/brand-page.js');
const { CORE_DIR } = require('../../../lib/web-target.js');
const { callbackCard } = require('../../../lib/account-markup.js');

const PAGE = path.join(CORE_DIR, 'js', 'pages', 'connections', 'callback', 'index.js');
const TOKENIZE = 'POST /omega/user/connections';
const LOGO = 'https://cdn.test/brandmark.svg';
const DEFAULT_LANDING = '/dashboard/account#connections';
const RETURN_URL = '/dashboard/channels?tab=live#connections';

// Longer than the beat the success exit waits, so the visitor sees the confirmation before the page moves.
const PAST_THE_BEAT = 2000;

/**
 * Boot the REAL callback page against one tokenize answer and report where it
 * put the visitor.
 *
 * @param {object} t - the case's context
 * @param {object} options
 * @param {object} [options.answer] - what the tokenize POST is answered with
 * @param {string} [options.search] - the query the provider came back with
 * @returns {Promise<object>} `navigations` (every address the page set off for), the
 *   error on the page, null when it shows none, where its way back points, what it
 *   `sent` the backend and the `address` it stands at
 */
async function bootCallback(t, { answer, search = '?code=auth-code-784&state=encrypted-state' } = {}) {
  const { call, page, requests, clock } = await brandPage({
    url: `https://brand.test/connections/callback${search}`,
    html: `<html data-page-path="/connections/callback"><body>${await callbackCard(LOGO)}</body></html>`,
    routes: {
      '/omega/health': { body: '' },
      ...(answer ? { [TOKENIZE]: answer } : {}),
      [LOGO]: { abort: true },
      // Every address a visitor could land on
      '/dashboard/account': { abort: true },
      '/dashboard/channels': { abort: true },
      'https://evil.test/steal': { abort: true },
    },
    modules: { callback: PAGE },
    config: PAGE_CONFIG,
  });
  await call(async ({ callback }) => { await callback.default(); });

  const shown = () => call(() => {
    const isShown = (id) => !document.getElementById(id).closest('.d-none');
    return {
      result: isShown('result-success') ? 'success' : (isShown('result-error') && 'error'),
      error: isShown('result-error') ? document.getElementById('error-message').textContent : null,
      wayBack: document.getElementById('return-button').getAttribute('href'),
    };
  });
  await t.waitFor(async () => assert.ok((await shown()).result, 'the page says how it went'), { timeout: SPAWN_TIMEOUT });

  await clock.pause();
  await clock.advance(PAST_THE_BEAT);

  const { result, error, wayBack } = await shown();
  // The header Chrome sends on a navigation alone.
  const landings = () => requests().filter(({ headers }) => headers['upgrade-insecure-requests']).map(({ url }) => url.replace('https://brand.test', ''));
  if (result === 'success') await t.waitFor(() => assert.notDeepStrictEqual(landings(), [], 'the success exit sets off'), { timeout: SPAWN_TIMEOUT });

  return { navigations: landings(), error, wayBack, sent: requests(TOKENIZE).map(({ body }) => body), address: page.url() };
}

describe('connections-return', () => {
  test('the provider\'s one-time code goes to the backend with its state, and neither stays in the address', async (t) => {
    const { sent, address } = await bootCallback(t, {
      search: '?code=auth-code-784&state=encrypted-state&scope=mail',
      answer: { json: { success: false, message: 'Token exchange failed' } },
    });

    assert.deepStrictEqual(sent, [{ action: 'tokenize', code: 'auth-code-784', encryptedState: 'encrypted-state' }]);
    assert.strictEqual(address, 'https://brand.test/connections/callback?scope=mail');
  });

  test('a returned returnUrl is where the success exit lands', async (t) => {
    const { navigations } = await bootCallback(t, { answer: { json: { success: true, returnUrl: RETURN_URL } } });

    assert.deepStrictEqual(navigations, [RETURN_URL], 'the page lands on the path the connect started from (query and hash included) and nowhere else');
  });

  test('an answer with no returnUrl keeps the default landing', async (t) => {
    const { navigations } = await bootCallback(t, { answer: { json: { success: true } } });

    assert.deepStrictEqual(navigations, [DEFAULT_LANDING], 'nothing named a destination, so the account page answers');
  });

  test('an off-site returnUrl is refused and the default answers', async (t) => {
    // Which values break the rule is the client's site-path table; this is
    // the page applying it to the wire's value before it navigates.
    const { navigations } = await bootCallback(t, { answer: { json: { success: true, returnUrl: 'https://evil.test/steal' } } });

    assert.deepStrictEqual(navigations, [DEFAULT_LANDING], 'an absolute URL never becomes a navigation: the page checks the wire\'s value itself');
  });

  test('the error exit offers the same landing the success exit would have', async (t) => {
    // The page's own guard on an answer that came back without success: the
    // destination was already read off it, so the way back is the way in.
    const { navigations, error, wayBack } = await bootCallback(t, {
      answer: { json: { success: false, message: 'Token exchange failed', returnUrl: RETURN_URL } },
    });

    assert.deepStrictEqual(navigations, [], 'a failure never navigates on its own');
    assert.strictEqual(wayBack, RETURN_URL, 'and the button back points where the connect started');
    assert.strictEqual(error, 'Token exchange failed', 'with the reason on the page');
  });

  test('an error before any answer keeps the default landing', async (t) => {
    const { navigations, error, wayBack } = await bootCallback(t, { answer: { status: 400, json: { message: 'Invalid OAuth state' } } });

    assert.deepStrictEqual(navigations, [], 'still no navigation');
    assert.strictEqual(error, 'Invalid OAuth state');
    assert.strictEqual(wayBack, DEFAULT_LANDING, 'nothing ever named a destination, so the page invents none');
  });

  test('a provider that denied the authorization keeps the default landing', async (t) => {
    const { navigations, error, wayBack } = await bootCallback(t, { search: '?error=access_denied&error_description=Denied' });

    assert.deepStrictEqual(navigations, []);
    assert.strictEqual(wayBack, DEFAULT_LANDING, 'the tokenize call never ran, so there is no path to land on');
    assert.strictEqual(error, 'Denied', 'and the provider\'s own reason is what the page says');
  });
});
