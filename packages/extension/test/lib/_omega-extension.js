/**
 * The framework's own contexts in a real Chrome: a scratch target with a consumer's
 * one-line entry per context, bundled by the real `bundle` task as a testing build
 * and loaded unpacked. Each entry leaves its instance and class on `globalThis`, so
 * a suite runs code against the real worker and the real pages.
 */
require('../../dist/vendor/devkit/test/temp-home.js');
const path = require('node:path');
const { ownEnv, callPage, evaluateInWorker } = require('@omega.js/extension/test');
const { closeChrome } = require('../../dist/vendor/devkit/test/browser.js');
const { inProject } = require('../../dist/test/utils/package-project.js');
const { loadPuppeteer } = require('../../dist/test/runners/helpers.js');
const { launchBuilt } = require('../../dist/test/runners/boot-app.js');
const { attachLiveWorker, SW_LIVE_TIMEOUT_MS } = require('../../dist/test/runners/service-worker.js');
const { extensionTarget } = require('./_extension-target.js');

// No host but this machine answers, whatever a context asks for.
const OFFLINE = ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'];

// The contexts that run in a document, each on a page `<name>.html` of the extension.
const PAGES = ['popup', 'options', 'sidepanel', 'page', 'content', 'offscreen'];

const entry = (name) => `import omega, { Omega } from '@omega.js/extension/${name}';

Object.assign(globalThis, { omega, Omega });
`;

// No `brand.url`, so a fresh install opens no tab, and no `cloud`, so no session is restored.
// A page never initializes itself: its boot pings the local API, which the suite names first.
const FILES = {
  'config/omega.json5': `{
    brand: { id: 'scratch', name: 'Scratch' },
    targets: { extension: { type: 'extension' } },
  }`,
  'src/assets/js/components/background/index.js': `${entry('background')}
globalThis.unhandled = [];
self.addEventListener('unhandledrejection', (event) => { globalThis.unhandled.push(String(event.reason?.message || event.reason)); });

omega.initialize();
`,
  'dist/manifest.json': JSON.stringify({
    manifest_version: 3,
    name: 'Scratch',
    version: '1.2.3',
    background: { service_worker: 'assets/js/components/background.bundle.js' },
    action: { default_popup: 'popup.html' },
    permissions: ['storage', 'tabs'],
    host_permissions: ['http://127.0.0.1/*'],
  }),
  ...Object.fromEntries(PAGES.flatMap((name) => [
    [`src/assets/js/components/${name}/index.js`, entry(name)],
    [`dist/${name}.html`, `<!doctype html>\n<title>${name}</title>\n<body></body>\n<script src="/build.js"></script>\n<script src="/assets/js/components/${name}.bundle.js"></script>\n`],
  ])),
};

/**
 * Bundle and load the scratch extension, for one suite file's `before`.
 * @returns {Promise<{inWorker: Function, openPage: Function, close: Function}>} `inWorker(fn, ...args)` answers
 *   what `fn` answers in the live worker; `openPage(t, context)` opens a page of case `t`'s own on one of
 *   PAGES, whose `run(fn, ...args)` does the same there; `close()` ends Chrome.
 */
async function omegaExtension() {
  const dir = extensionTarget(FILES);
  const env = ownEnv({ OMEGA_ENVIRONMENT: 'testing', OMEGA_BUILD_MODE: undefined });
  const failure = await inProject(dir, (task) => new Promise((resolve) => task.bundleTask(resolve)), 'gulp/tasks/bundle.js', { env });
  if (failure) throw failure;

  const root = path.join(dir, 'dist');
  const { browser, loaded } = await launchBuilt(loadPuppeteer(), { dir: root, manifestPath: path.join(root, 'manifest.json'), args: OFFLINE });
  // The suite holds no `close` until this answers, so a failed attach closes its Chrome here.
  const session = await attachLiveWorker(browser, loaded.id, SW_LIVE_TIMEOUT_MS).catch(async (error) => {
    await closeChrome(browser);
    throw error;
  });

  return {
    inWorker: (fn, ...args) => evaluateInWorker(session, loaded.id, `(${fn})(...${JSON.stringify(args)})`),
    async openPage(t, context) {
      const page = await browser.newPage();
      t.after(() => page.close());
      await page.goto(`chrome-extension://${loaded.id}/${context}.html`, { waitUntil: 'load' });
      return { run: (fn, ...args) => callPage(page, fn, ...args) };
    },
    close: () => closeChrome(browser),
  };
}

module.exports = { omegaExtension, PAGES };
