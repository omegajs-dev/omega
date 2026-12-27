/**
 * A page that can push, for the suites about notifications: a brand that has them on, its
 * Firebase app, its worker, and the stand-in for the browser's question, which each call is
 * handed as `question`. `clickBrowser` opens the same page as Firefox and Safari have it, and
 * `pushService` answers for Google's push service.
 */
const assert = require('node:assert/strict');
const { evaluateHeld } = require('@omega.js/devkit/test/page-call');
const { LOADED } = require('@omega.js/devkit/test/page-bundle');
const { casePage, clientBundle, clientPage, PAGE_CONFIG } = require('./door.js');

// The stand-in for the browser's question, a page module.
const QUESTION = require.resolve('@omega.js/devkit/test/push-question');

// A brand that has push on, its timed ask off: a case about that one arms it itself.
const PUSH_ON = { ...PAGE_CONFIG, pushNotifications: { enabled: true, config: { autoRequest: 0 } } };

// A brand whose Firebase app the boot creates; with nobody signed in it asks for nothing.
const WITH_FIREBASE = {
  ...PUSH_ON,
  cloud: { config: { apiKey: 'test-key', projectId: 'test-project', appId: '1:1234567890:web:abc', messagingSenderId: '1234567890' } },
};

// Where a click browser's page loads its modules from.
const SCRIPT = '/case.js';

/**
 * `clientPage` in a browser that shows the question within a click alone: no `navigator.userAgentData`, and a page
 * that counts as clicked by the case's own `page.click` and nothing else. Puppeteer's calls into a page count as a
 * click for some seconds, its load of the modules among them. So this page loads them from an address, and `call`
 * runs on a session of its own.
 * @param {object} [options] - What `clientPage` takes, but `stubs`.
 * @returns {Promise<object>} What `clientPage` answers, but `load`.
 */
async function clickBrowser({ config, modules = {}, html = '', routes, ...options } = {}) {
  const { code } = await clientBundle(modules, {});
  const { page, requests, clock } = await casePage({
    ...options,
    html: `${html}<script>delete Navigator.prototype.userAgentData;</script><script src="${SCRIPT}"></script>`,
    routes: { [SCRIPT]: { body: code }, ...routes },
  });
  const session = await page.createCDPSession();

  async function call(fn, ...args) {
    const given = [`globalThis.${LOADED}`, ...args.map((arg) => JSON.stringify(arg))].join(', ');
    const { result, exceptionDetails } = await evaluateHeld((method, params) => session.send(method, params), {
      expression: `(${fn})(${given})`, returnByValue: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }

  await call(async ({ omega }, given) => { await omega.initialize(given); }, config);
  return { call, page, requests, clock };
}

/**
 * Open a page that can push, its worker maybe still on its way. The person closes each question it asks.
 * @param {object} [options] - What `clientPage` takes, its `config` laid over the brand's; and:
 * @param {Function} [options.open] - What opens it, `clientPage` or `clickBrowser`.
 * @returns {Promise<object>} What `open` answers.
 */
async function openPushPage({ open = clientPage, config, modules, routes, ...options } = {}) {
  const opened = await open({
    ...options,
    modules: { question: QUESTION, ...modules },
    routes: { '/service-worker.js': { body: '' }, ...routes },
    config: { ...WITH_FIREBASE, serviceWorker: { enabled: true }, ...config },
  });
  await opened.call(({ question }) => question.standIn());
  return opened;
}

/** The same page once its worker is registered. */
async function pushPage(options) {
  const opened = await openPushPage(options);
  assert.ok(await opened.call(async ({ omega }) => await omega.serviceWorker.registered instanceof ServiceWorkerRegistration), 'the page has its worker');
  return opened;
}

/**
 * Google's push service and its token registry, a cloud: what a page takes for its browser to get this token.
 * @param {string} projectId - The page's Firebase project.
 * @param {string} token
 * @returns {{html: string, routes: object}}
 */
const pushService = (projectId, token) => ({
  html: `<script>PushManager.prototype.subscribe = async () => ({
    endpoint: 'https://push.test/subscription', getKey: () => new Uint8Array([1, 2, 3]).buffer,
  });</script>`,
  routes: {
    [`https://firebaseinstallations.googleapis.com/v1/projects/${projectId}/installations`]: {
      json: { fid: 'c1234567890123456789_A', refreshToken: 'refresh', authToken: { token: 'install-token', expiresIn: '604800s' } },
    },
    [`https://fcmregistrations.googleapis.com/v1/projects/${projectId}/registrations`]: { json: { token } },
  },
});

module.exports = { openPushPage, pushPage, clickBrowser, pushService, PUSH_ON, WITH_FIREBASE, QUESTION };
