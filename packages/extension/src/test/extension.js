/**
 * `extension()`: what a boot suite with no view reaches the project's built
 * extension through, in Node. Chrome opens with the extension loaded at the
 * first call in the file process, and the call answers
 * `{ id, manifest, popupUrl, optionsUrl, worker, page }`.
 * `page()` opens a page and `worker()` attaches the live service worker, each
 * closed when the running case ends (one a `before` opened, when the first case
 * ends). The newest open page stays in front of any tab the extension opens
 * itself; Chrome closes at the file's end, pass or fail. Both hooks hang as the
 * door loads, so a suite requires the door at the top of its file. On a run with
 * no built extension the call throws `missingApp()`, which the door's words turn into a skip.
 */
const { after, afterEach } = require('@omega.js/devkit/test');
const { readRunFacts } = require('@omega.js/devkit/test/run-facts');
const { closeChrome } = require('@omega.js/devkit/test/browser');
const { missingApp } = require('@omega.js/devkit/test/missing-app');
const { loadPuppeteer } = require('./runners/helpers.js');
const { launchBuilt } = require('./runners/boot-app.js');
const { attachLiveWorker, SW_LIVE_TIMEOUT_MS } = require('./runners/service-worker.js');

// The pages and worker sessions the running case opened, and how many cases have ended.
const opened = { pages: [], sessions: [], ends: 0 };
let launched = null;
// Settles once the page being opened is in `opened.pages`.
let opening = Promise.resolve();

// A page the browser lost, or a worker that stopped, took its handle with it.
async function closeOpened() {
  opened.ends += 1;
  await Promise.all([
    ...opened.pages.splice(0).map((page) => page.close().catch(() => {})),
    ...opened.sessions.splice(0).map((session) => session.detach().catch(() => {})),
  ]);
}

afterEach(closeOpened);
after(async () => {
  await closeOpened();
  // A launch that failed has no Chrome left to close.
  const chrome = launched && await launched.catch(() => null);
  if (chrome) await closeChrome(chrome.browser);
});

/**
 * The loaded extension, launched on the first call in this process.
 * @returns {Promise<{id: string, manifest: object, popupUrl: string|null, optionsUrl: string|null, worker: () => Promise<object>, page: () => Promise<object>}>}
 */
async function extension() {
  launched ??= launch();
  const { browser, loaded } = await launched;
  return { ...loaded, page: () => openPage(browser), worker: () => attachWorker(browser, loaded.id) };
}

async function launch() {
  const boot = readRunFacts().boot;
  if (boot.error) throw new Error(boot.error);
  if (boot.skip) throw missingApp(boot.skip);
  const puppeteer = loadPuppeteer();
  if (!puppeteer) throw missingApp('puppeteer is not installed: extension() opens Chrome');
  const chrome = await launchBuilt(puppeteer, boot);
  keepInFront(chrome.browser);
  return chrome;
}

function openPage(browser) {
  const page = browser.newPage().then((tab) => {
    opened.pages.push(tab);
    return tab;
  });
  opening = page.catch(() => {});
  return page;
}

// A tab the extension opens itself, like the install page a build not made for
// testing opens, takes the front, and a hidden tab runs no `waitForSelector`: the
// newest page handed out goes back in front.
function keepInFront(browser) {
  browser.on('targetcreated', async (target) => {
    if (target.type() !== 'page') return;
    await opening;
    const front = opened.pages.filter((page) => !page.isClosed()).pop();
    if (front && front.target() !== target) await front.bringToFront().catch(() => {});
  });
}

// Attached afresh at each call; one still attaching when its case ends detaches itself and rejects.
async function attachWorker(browser, id) {
  const ends = opened.ends;
  const session = await attachLiveWorker(browser, id, SW_LIVE_TIMEOUT_MS);
  if (opened.ends !== ends) {
    await session.detach().catch(() => {});
    throw new Error(`the worker for ${id} attached after its case ended, so it was detached`);
  }
  opened.sessions.push(session);
  return session;
}

module.exports = { extension };
