/**
 * The framework's own contexts in a real Chrome: a scratch target with a consumer's
 * one-line entry per context, bundled by the real `bundle` task and loaded unpacked
 * behind the run's offline switch. Each entry leaves its instance and class on
 * `globalThis`, so a suite runs code against the real worker and the real pages, and
 * devkit's `stagedSession` beside them, for a case that stages a Firebase session there.
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const { ownEnv, callPage, evaluateInWorker, SPAWN_TIMEOUT } = require('@omega.js/extension/test');
const { closeChrome } = require('../../dist/vendor/devkit/test/browser.js');
const { setMedia } = require('../../dist/vendor/devkit/test/case-page.js');
const { inProject } = require('../../dist/test/utils/package-project.js');
const { loadPuppeteer } = require('../../dist/test/runners/helpers.js');
const { OFFLINE_ARGS } = require('../../dist/vendor/devkit/test/offline-args.js');
const { stagedSession } = require('../../dist/vendor/devkit/test/staged-session.js');
const { launchBuilt } = require('../../dist/test/runners/boot-app.js');
const { attachLiveWorker, consoleText, SW_LIVE_TIMEOUT_MS } = require('../../dist/test/runners/service-worker.js');
const { extensionTarget } = require('./_extension-target.js');

// The contexts that run in a document, each on a page `<name>.html` of the extension.
const PAGES = ['popup', 'options', 'sidepanel', 'page', 'content', 'offscreen'];

// Runs on an object the worker or a page printed: all it holds, whatever it holds twice written once.
const WRITTEN_OUT = `function () {
  const seen = new WeakSet();
  const once = (key, value) => {
    if (typeof value !== 'object' || value === null) return value;
    if (seen.has(value)) return undefined;
    seen.add(value);
    return value;
  };
  try { return JSON.stringify(this, once); } catch { return ''; }
}`;

// `origin` is the local website every context is told of, in a production build too, which
// has no `dev` of its own: whether it reads it is what a suite asks.
const entry = (name, origin) => `import omega, { Omega } from '@omega.js/extension/${name}';

${stagedSession}

Object.assign(globalThis, { omega, Omega, stagedSession });
${origin ? `globalThis.OMEGA_BUILD_JSON.config.dev = { ...globalThis.OMEGA_BUILD_JSON.config.dev, origin: ${JSON.stringify(origin)} };\n` : ''}`;

// A `brand.url`, a `cloud` and a `payment` only when asked for: with no `cloud` no session is restored.
// Background starts itself, or runs `top`, what a brand's own file does in its place, and listens
// for a reload on the suite's own port, never to a watcher the developer has running. A page never
// initializes itself: its boot pings the local API, which the suite names first.
const scratchFiles = ({ url, origin, cloud, payment, ports, manifest = {}, top = 'omega.initialize();' }) => ({
  'config/omega.json5': JSON.stringify({
    brand: { id: 'scratch', name: 'Scratch', url },
    cloud,
    payment,
    targets: { extension: { type: 'extension' }, api: { type: 'backend' } },
  }),
  'src/assets/js/components/background/index.js': `${entry('background', origin)}
globalThis.unhandled = [];
self.addEventListener('unhandledrejection', (event) => { globalThis.unhandled.push(String(event.reason?.message || event.reason)); });
${ports ? `omega.config.dev = { ...omega.config.dev, ...${JSON.stringify({ ports, liveReloadPort: ports.hosting })} };\n` : ''}
${top}
`,
  'dist/manifest.json': JSON.stringify({
    manifest_version: 3,
    name: 'Scratch',
    version: '1.2.3',
    background: { service_worker: 'assets/js/components/background.bundle.js' },
    action: { default_popup: 'popup.html' },
    permissions: ['storage', 'tabs'],
    host_permissions: ['http://127.0.0.1/*'],
    ...manifest,
  }),
  ...Object.fromEntries(PAGES.flatMap((name) => [
    [`src/assets/js/components/${name}/index.js`, entry(name, origin)],
    [`dist/${name}.html`, `<!doctype html>\n<title>${name}</title>\n<body></body>\n<script src="/build.js"></script>\n<script src="/assets/js/components/${name}.bundle.js"></script>\n`],
  ])),
});

/**
 * A scratch target whose strict-JSON `dist/` holds the extension the real `bundle` task built, and,
 * when `files` holds a view, the pages the real `html` task made of its views.
 * @param {{url?: string, origin?: string, cloud?: object, payment?: object, ports?: object, top?: string, manifest?: object, environment?: string, isShipped?: boolean, files?: object}} [options] -
 *   The brand's `brand.url`, `cloud` and `payment`, the local website's address, the `dev.ports` its background talks to, what that
 *   background runs in place of `omega.initialize()`, manifest keys laid over the scratch ones, the environment the build
 *   bakes (`testing` by default), whether its bundles are what a person is sent, each `@dev-only` block cut out (a
 *   production build's always are), and more `{ relativePath: content }` files of the target
 * @returns {Promise<string>} The target's folder
 */
async function bundledTarget({ environment = 'testing', isShipped = false, files = {}, ...scratch } = {}) {
  const dir = extensionTarget({ ...scratchFiles(scratch), ...files });
  // No license key, so a production build asks no license server.
  const env = ownEnv({
    OMEGA_ENVIRONMENT: environment,
    // The first bakes production whatever the environment above, the second only bundles as it does
    OMEGA_BUILD_MODE: environment === 'production' ? 'true' : undefined,
    OMEGA_AUDIT_FORCE: isShipped ? 'true' : undefined,
    OMEGA_LICENSE_KEY: undefined,
  });
  const tasks = [['bundle.js', 'bundleTask']];
  if (Object.keys(files).some((file) => file.startsWith('src/views/'))) tasks.push(['html.js', 'html']);
  for (const [file, name] of tasks) {
    const failure = await inProject(dir, (task) => new Promise((resolve) => task[name](resolve)), `gulp/tasks/${file}`, { env });
    if (failure) throw failure;
  }
  return dir;
}

/**
 * Bundle and load the scratch extension as a testing build, for one suite file's `before`.
 * @param {{url?: string, origin?: string, cloud?: object, payment?: object, ports?: object, top?: string, built?: string}} [options] - What bundledTarget takes,
 *   none by default, or `built`, a folder it answered, for a Chrome of a case's own on a build its suite shares
 * @returns {Promise<object>} `inWorker(fn, ...args)` answers what `fn` answers in the live worker, and
 *   `workerLines()` what that worker printed since it started, as `{ type, text }`, `workerConsole()` the same lines with
 *   every object written out, asked for while that worker is up; `openPage(t, context, { media })` opens
 *   a page of case `t`'s own on one of PAGES or a built view (`views/<name>/index`), `media` as `casePage` takes it, whose
 *   `run(fn, ...args)` and `console()` do the same there and whose `page` is puppeteer's own; `visit(t, address)`
 *   loads a website's page in a tab, served here; `stopWorker(t)` stops the worker as Chrome does an idle one,
 *   and `attachWorker()` attaches the next, once something woke it; `close()` ends Chrome.
 */
async function omegaExtension({ built = null, ...options } = {}) {
  const root = path.join(built ?? await bundledTarget(options), 'dist');
  const { browser, loaded } = await launchBuilt(loadPuppeteer(), { dir: root, manifestPath: path.join(root, 'manifest.json'), args: OFFLINE_ARGS });
  let session = null;
  let lines = [];
  let control = null;

  // Enabling tells every line the worker or the page printed since it started, then each new one.
  async function linesOf(target) {
    const printed = [];
    target.on('Runtime.consoleAPICalled', ({ type, args }) => printed.push({ type, text: consoleText(args), args }));
    await target.send('Runtime.enable');
    return printed;
  }

  async function attachWorker() {
    session = await attachLiveWorker(browser, loaded.id, SW_LIVE_TIMEOUT_MS);
    lines = await linesOf(session);
  }

  // One argument of a line as a person reads it in the console: an object with all that is in it
  async function readArgument(target, { objectId, value, description }) {
    if (!objectId) return String(value ?? description);
    const { result } = await target.send('Runtime.callFunctionOn', { objectId, functionDeclaration: WRITTEN_OUT, returnByValue: true });
    return `${description} ${result.value}`;
  }

  const readLines = (target, printed) => Promise.all(printed.map(async ({ args }) => (await Promise.all(args.map((argument) => readArgument(target, argument)))).join(' ')));

  // A page of the extension that runs no code of its own, kept open: a page that opens wakes the worker.
  async function controlSession() {
    const page = await browser.newPage();
    await page.goto(`chrome-extension://${loaded.id}/manifest.json`);
    return page.createCDPSession();
  }

  // Background or the case may have closed the page itself, and a Chrome of the case's own takes it along
  const closeAfter = (t, page) => t.after(() => page.close().catch(() => {}));

  // The suite holds no `close` until this answers, so a failed attach closes its Chrome here.
  await attachWorker().catch(async (error) => {
    await closeChrome(browser);
    throw error;
  });

  return {
    inWorker: (fn, ...args) => evaluateInWorker(session, loaded.id, `(${fn})(...${JSON.stringify(args)})`),
    workerLines: () => lines.map(({ type, text }) => ({ type, text })),
    workerConsole: () => readLines(session, lines),
    async openPage(t, context, { media } = {}) {
      const page = await browser.newPage();
      closeAfter(t, page);
      if (media) await setMedia(page, media);
      await page.goto(`chrome-extension://${loaded.id}/${context}.html`, { waitUntil: 'load' });
      return {
        page,
        run: (fn, ...args) => callPage(page, fn, ...args),
        async console() {
          const own = await page.createCDPSession();
          return readLines(own, await linesOf(own));
        },
      };
    },
    async visit(t, address) {
      const page = await browser.newPage();
      const gone = () => page.isClosed();
      closeAfter(t, page);
      await page.setBypassServiceWorker(true);
      await page.setRequestInterception(true);
      page.on('request', (request) => (request.isNavigationRequest()
        ? request.respond({ status: 200, contentType: 'text/html', body: '<!doctype html>' })
        : request.abort()));
      // Background may close the tab before its load is told, which rejects the goto
      await page.goto(address).catch((error) => { if (!gone()) throw error; });
      return page;
    },
    async stopWorker(t) {
      control ??= await controlSession();
      // A worker that starts again pauses while an old session stays on it
      await session.detach();
      let stopped = false;
      const hear = ({ versions }) => {
        if (versions.some(({ scriptURL, runningStatus }) => scriptURL.startsWith(`chrome-extension://${loaded.id}/`) && runningStatus === 'stopped')) stopped = true;
      };
      control.on('ServiceWorker.workerVersionUpdated', hear);
      await control.send('ServiceWorker.enable');
      await control.send('ServiceWorker.stopAllWorkers');
      await t.waitFor(() => assert.ok(stopped, 'the worker never reported stopped'), { timeout: SPAWN_TIMEOUT });
      control.off('ServiceWorker.workerVersionUpdated', hear);
      await control.send('ServiceWorker.disable');
    },
    attachWorker,
    close: () => closeChrome(browser),
  };
}

module.exports = { omegaExtension, bundledTarget, PAGES };
