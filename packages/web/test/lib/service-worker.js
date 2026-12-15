/**
 * A case's own service worker: web's real bundle of it, registered in a real
 * Chrome page, its requests answered by the case's routes and Firebase's scripts
 * by the installed package. Two ends are stood in for, since each is the desktop
 * of whoever runs the suite: a notification is noted instead of shown, with the
 * window its click opens, and the click itself is an event the case dispatches.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { casePage, mkTmp, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { buildServiceWorker, resolveFirebaseVersion } = require('../../dist/service-worker.js');

const { CLIENT_DIR, CLIENT_ENTRY } = require('./web-target.js');

const ORIGIN = 'https://brand.test';

const FIREBASE_DIR = path.dirname(require.resolve('firebase/package.json', { paths: [CLIENT_DIR] }));
const FIREBASE_ROUTES = Object.fromEntries(['firebase-app-compat.js', 'firebase-messaging-compat.js'].map((file) => [
  `https://www.gstatic.com/firebasejs/${resolveFirebaseVersion(CLIENT_ENTRY)}/${file}`,
  () => ({ body: fs.readFileSync(path.join(FIREBASE_DIR, file), 'utf8') }),
]));

// A site's `/build.js` that turns push messaging on.
const PUSH_BUILD_JS = `self.OMEGA_BUILD_JSON = ${JSON.stringify({
  config: {
    brand: { id: 'test' },
    environment: 'testing',
    buildTime: 1,
    cloud: { config: { projectId: 'test', apiKey: 'test', appId: '1:1:web:1', messagingSenderId: '1' } },
  },
  package: { name: 'test', version: '1.0.0' },
})};`;

// The title of the push the helper itself sends last.
const LAST = 'the helper\'s last push';

// Ahead of the worker's own code, in the worker.
const DESKTOP = `self.shown = []; self.opened = [];
ServiceWorkerRegistration.prototype.showNotification = async (title, options) => { self.shown.push({ title, options }); };
Clients.prototype.openWindow = async (url) => { self.opened.push(url); };
`;

/**
 * The worker bundle `omega build` writes for a site.
 * @param {string} [entry] - the source of the site's own `service-worker.js`; the packaged default without one
 * @returns {Promise<string>} the bundle
 */
async function workerSource(entry) {
  const consumerDir = mkTmp('omega-worker-site-');
  const outDir = mkTmp('omega-worker-out-');
  if (entry) fs.writeFileSync(path.join(consumerDir, 'service-worker.js'), entry);
  await buildServiceWorker({ consumerDir, outDir, clientEntry: CLIENT_ENTRY, dev: true });
  return fs.readFileSync(path.join(outDir, 'service-worker.js'), 'utf8');
}

/**
 * Register a worker on the site's own page, and wait until it is active.
 * @param {object} t - the case
 * @param {object} options
 * @param {string} options.source - the worker's script
 * @param {string} [options.mount] - the base path the site is mounted under, handed over as the client does
 * @param {string} [options.buildJs] - the site's `/build.js`; one with push messaging on by default
 * @param {Object<string, object>} [options.routes] - more answers, as `casePage` takes them
 * @returns {Promise<object>} what `casePage` hands back, with `inWorker(fn, ...args)`, `push(message)`, once,
 *   which answers every notification it drew, and `click()`, on the first of them, which answers the window opened
 */
async function workerPage(t, { source, mount = '', buildJs = PUSH_BUILD_JS, routes = {} }) {
  const opened = await casePage({
    url: `${ORIGIN}${mount}/`,
    permissions: ['notifications'],
    routes: {
      [`${mount}/service-worker.js`]: { body: DESKTOP + source },
      [`${mount}/build.js`]: { body: buildJs },
      ...FIREBASE_ROUTES,
      ...routes,
    },
  });
  const { call, page } = opened;
  await call(async (_, script) => {
    await navigator.serviceWorker.register(script);
    await navigator.serviceWorker.ready;
  }, `${mount}/service-worker.js${mount ? `?omega-path-prefix=${encodeURIComponent(mount)}` : ''}`);

  const target = await page.browserContext().waitForTarget((found) => found.type() === 'service_worker');
  const worker = await target.worker();
  const inWorker = (fn, ...args) => worker.evaluate(fn, ...args);

  async function push(message) {
    // A visible page of the site is handed the message instead of the worker.
    await (await page.browserContext().newPage()).bringToFront();
    const session = await page.createCDPSession();
    const registered = new Promise((resolve) => {
      session.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => {
        const live = registrations.find(({ isDeleted }) => !isDeleted);
        if (live) resolve(live.registrationId);
      });
    });
    await session.send('ServiceWorker.enable');
    const registrationId = await registered;
    const deliver = (sent) => session.send('ServiceWorker.deliverPushMessage', {
      origin: ORIGIN, registrationId, data: JSON.stringify({ from: '1', fcmMessageId: 'a-push', ...sent }),
    });
    const drawnAs = (wanted) => t.waitFor(async () => {
      const drawn = (await inWorker(() => self.shown)).filter(({ title }) => (title === LAST) === wanted);
      assert.notStrictEqual(drawn.length, 0, 'the push drew a notification');
      return drawn;
    }, { timeout: SPAWN_TIMEOUT });

    await deliver(message);
    await drawnAs(false);
    // One more goes last: once it is drawn, the first has drawn all it ever will.
    await deliver({ notification: { title: LAST } });
    await drawnAs(true);
    return drawnAs(false);
  }

  const click = () => inWorker(() => {
    const event = new Event('notificationclick');
    self.dispatchEvent(Object.assign(event, { notification: { data: self.shown[0].options.data, close: () => {} }, waitUntil: () => {} }));
    return self.opened[0];
  });

  return { ...opened, inWorker, push, click };
}

module.exports = { workerSource, workerPage };
