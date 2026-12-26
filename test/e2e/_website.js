/**
 * The ONE boot of the playground website the root end-to-end suites share: its real
 * `omega dev`, beside the emulator of `_emulator.js`. And the person's half of a
 * program's sign-in on it, for the suites that sign a program in: the `/signin` form,
 * then the question `/token` asks before it hands out a token.
 */
const path = require('path');
const { createSignIn } = require('@omega.js/client/modules/sign-in.js');
const { CLASSIC_PORTS, resolvePorts } = require('@omega.js/config');
const { SPAWN_TIMEOUT } = require('@omega.js/devkit/test');
const { startChild, stopChild } = require('@omega.js/devkit/test/boot-child');
const { launchBrowser, closeChrome } = require('@omega.js/devkit/test/browser');
const { DEV_READY_MARKER, DEV_READY_TIMEOUT } = require('@omega.js/devkit/test/e2e-harness');

const ROOT = path.join(__dirname, '..', '..');
const PLAYGROUND_WEBSITE = path.join(ROOT, 'brands', 'playground-omega', 'targets', 'web');
// The hoisted local bin, spawned directly (see @omega.js/devkit/test/boot-child)
const OMEGA_BIN = path.join(ROOT, 'node_modules', '.bin', 'omega');
// The ceiling of the case that boots the site: past the boot's own limit and its stop.
const WEBSITE_CASE_TIMEOUT = DEV_READY_TIMEOUT + SPAWN_TIMEOUT;

const BRAND_ID = 'playground';
// Nothing but this machine resolves, so no page of the lane reaches a live service.
const LOCAL_ONLY = '--host-resolver-rules=MAP * ~NOTFOUND,EXCLUDE localhost,EXCLUDE 127.0.0.1';

/**
 * Boot the website's `omega dev` and resolve once it serves. The emulator runs already: the site reads its ports.
 * @param {object} options
 * @param {string} options.logDir - The suite's log dir; the site tees to `dev.log` there.
 * @param {number} [options.port] - The site's port, for a suite that named it to the emulator (default: a free one).
 * @param {object} [options.env] - The child's environment (defaults to this process's).
 * @returns {Promise<{ child: object, siteUrl: string }>} The child, for `stopChild`, and the site's origin.
 */
async function startPlaygroundWebsite({ logDir, port, env }) {
  const website = port ?? (await resolvePorts({ wanted: { website: CLASSIC_PORTS.website } })).ports.website;
  const { child, ready } = startChild({
    bin: OMEGA_BIN,
    args: ['dev', `--port=${website}`],
    cwd: PLAYGROUND_WEBSITE,
    env,
    logFile: path.join(logDir, 'dev.log'),
    marker: DEV_READY_MARKER,
    timeout: DEV_READY_TIMEOUT,
    relativeTo: ROOT,
  });

  try {
    return { child, siteUrl: await ready };
  } catch (error) {
    await stopChild(child);
    throw error;
  }
}

/**
 * Press an element from inside the page: the site's exit popup answers a real pointer, and covers it.
 * @param {object} page - puppeteer page
 * @param {string} selector
 * @returns {Promise<void>}
 */
const press = (page, selector) => page.$eval(selector, ($element) => $element.click());

/**
 * Sign a persona in on the `/signin` form a program's trip came to, and wait for the question it leads to.
 * @param {object} page - puppeteer page, on its way to the form
 * @param {{ email: string, password: string }} persona
 * @returns {Promise<void>}
 */
async function signInToQuestion(page, { email, password }) {
  await page.waitForFunction(() => window.location.pathname === '/signin', { timeout: SPAWN_TIMEOUT });
  await page.waitForSelector('#auth-form[data-form-state="ready"]', { timeout: SPAWN_TIMEOUT });
  await page.type('#email', email);
  await page.type('#password', password);
  await press(page, 'button[data-provider="email"]:not(.d-none)');
  await page.waitForSelector('#token-allow', { visible: true, timeout: SPAWN_TIMEOUT });
}

/**
 * A custom token the backend mints for a signed-in person and that no app asked for.
 * @param {string} apiBase - The hosting emulator origin.
 * @param {object} user - Their Firebase user.
 * @returns {Promise<string>}
 */
async function unaskedToken(apiBase, user) {
  const response = await fetch(`${apiBase}/omega/user/token`, { method: 'POST', headers: { authorization: `Bearer ${await user.getIdToken()}` } });
  const { token } = await response.json();
  if (!token) throw new Error(`POST /omega/user/token answered ${response.status} and no token`);
  return token;
}

/**
 * The address the brand's packaged app opens, for a suite with no app of its own: started by the
 * library every app starts a sign-in with, on a store that ends with the call.
 * @param {string} siteUrl - The site's origin.
 * @returns {Promise<string>}
 */
function appAddress(siteUrl) {
  const kept = new Map();
  return createSignIn({
    site: () => siteUrl,
    open: async () => {},
    returnUrl: () => `${BRAND_ID}://auth/token`,
    store: { get: (key) => kept.get(key), set: (key, value) => { kept.set(key, value); } },
    signIn: async () => {},
    waits: () => {},
  }).start();
}

/**
 * A sign-in an app started, taken to its answer by a person: the form, then "Allow". The browser
 * delivers the answer nowhere: the suite brings it to the app itself.
 * @param {string} opened - The address the app opened.
 * @param {{ email: string, password: string }} persona
 * @param {string} [picked] - The localpart of another account, picked in the site's DEV tab before "Allow".
 * @returns {Promise<string>} The address the site sends them back to, which it offers as a link too.
 */
async function allowApp(opened, persona, picked) {
  const [comesTo] = new URL(new URL(opened).searchParams.get('returnUrl')).searchParams.get('returnUrl').split('?');
  const browser = await launchBrowser({ from: ROOT, args: [LOCAL_ONLY] });
  try {
    const page = await browser.newPage();
    // An app in development listens on this machine: dropped as aborted, the site's page stays
    await page.setRequestInterception(true);
    page.on('request', (request) => (request.url().startsWith(`${comesTo}?`) ? request.abort('aborted') : request.continue()));

    await page.goto(opened);
    await signInToQuestion(page, persona);
    if (picked) {
      // The question's page loads again as the picked account, and asks for that one
      await page.waitForSelector(`option[value="${picked}"]`, { timeout: SPAWN_TIMEOUT });
      await Promise.all([page.waitForNavigation({ timeout: SPAWN_TIMEOUT }), page.select('[aria-label="Switch account"]', picked)]);
      await page.waitForSelector('#token-allow', { visible: true, timeout: SPAWN_TIMEOUT });
    }
    await press(page, '#token-allow');

    const $link = await page.waitForSelector(`a[href^="${comesTo}?"]`, { timeout: SPAWN_TIMEOUT });
    return await $link.evaluate(({ href }) => href);
  } finally {
    await closeChrome(browser);
  }
}

module.exports = { startPlaygroundWebsite, signInToQuestion, unaskedToken, appAddress, allowApp, press, WEBSITE_CASE_TIMEOUT };
