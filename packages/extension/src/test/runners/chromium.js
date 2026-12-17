/**
 * The Chrome half of an extension `inApp` call: one headless Chrome per call
 * (`inChrome`), the harness extension for the `background` and `view` layers,
 * and the two places a payload runs, the live service worker (`inWorker`) and
 * a page (`inPage`). The payload is devkit's `appPayload` text, evaluated once
 * by CDP (an MV3 worker and an extension page refuse every runtime compile);
 * each case event comes back as one console line, handed to the kit.
 */

const fs = require('fs');
const path = require('path');
const chalk = require('chalk').default;
const { EVENT_PREFIX } = require('workkit-core/test');
const { appPayload, skipEvery } = require('@omega.js/devkit/test/in-app');
const { evaluateHeld } = require('@omega.js/devkit/test/page-call');
const { closeChrome } = require('@omega.js/devkit/test/browser');
const { attachLiveWorker, whileWorkerLive, consoleText, SW_LIVE_TIMEOUT_MS } = require('./service-worker.js');
const { loadPuppeteer, launchChrome, waitForTarget, evaluationError } = require('./helpers.js');

// The harness extension's folder, the one `launchHarness` loads: the verb names it in the run's facts.
const HARNESS_DIR = path.join(__dirname, '..', 'harness', 'extension');

/**
 * The expression that runs one `inApp` function where it is evaluated: the
 * payload called with the layer's helpers and a writer of one console line per event.
 * @param {string} source - The `fn` the call took, as text.
 * @param {string} handed - The helpers' object, as an expression of the app's realm.
 * @returns {string} An expression resolving once every case has reported.
 */
function appRun(source, handed) {
  return `${appPayload(source)}(${handed}, (line) => console.log(line))`;
}

/**
 * A console line from the app: an event goes to the kit, any other line to
 * stdout as it comes, tagged with where it came from.
 * @param {(line: string) => void} onLine - The kit's.
 * @returns {(text: string, source: string) => void}
 */
function consoleTo(onLine) {
  return (text, source) => {
    if (text.startsWith(EVENT_PREFIX)) onLine(text);
    else process.stdout.write(chalk.gray(`      [${source}] ${text}\n`));
  };
}

/**
 * Run <run> on a Chrome of its own, closed once it settles. With no puppeteer
 * installed every case reports skipped, as it does with a `skip` reason.
 * @param {{cases: Array<{id: string, name: string}>, onLine: Function, skip?: string, launch: (puppeteer: object) => Promise<{browser: object}>, run: (launched: object) => Promise<void>}} options
 * @returns {Promise<void>}
 */
async function inChrome({ cases, onLine, skip, launch, run }) {
  const puppeteer = skip ? null : loadPuppeteer();
  const reason = skip || (puppeteer ? null : 'puppeteer is not installed: the layer runs in Chrome');
  if (reason) {
    skipEvery(cases, onLine, reason);
    return;
  }
  const launched = await launch(puppeteer);
  try {
    await run(launched);
  } finally {
    await closeChrome(launched.browser);
  }
}

/**
 * Launch Chrome with the harness extension loaded, once its worker is up.
 * @param {object} puppeteer - The puppeteer module.
 * @param {{dir: string, args: string[]}} harness - The harness extension's folder and the Chrome switches its launch adds (the run's facts).
 * @returns {Promise<{browser: object, extId: string}>}
 */
async function launchHarness(puppeteer, harness) {
  if (!fs.existsSync(path.join(harness.dir, 'manifest.json'))) {
    throw new Error(`the harness extension is not built at ${harness.dir}: run \`npm run prepare\` in @omega.js/extension`);
  }
  const browser = await launchChrome(puppeteer, harness.dir, harness.args);
  const swTarget = await waitForTarget(browser, (t) => t.type() === 'service_worker' && t.url().includes('background.js'), 5000);
  if (!swTarget) {
    await closeChrome(browser);
    throw new Error('the harness service worker never came up');
  }
  return { browser, extId: swTarget.url().split('/')[2] };
}

/**
 * Evaluate <expression> on the extension's live service worker, each console line to <onLine>.
 * @param {object} browser - Puppeteer Browser.
 * @param {string} extId - The extension id.
 * @param {string} expression - What to evaluate.
 * @param {(text: string, source: string) => void} onLine - Takes each console line.
 * @returns {Promise<void>}
 */
async function inWorker(browser, extId, expression, onLine) {
  const session = await attachLiveWorker(browser, extId, SW_LIVE_TIMEOUT_MS);
  const onConsole = (evt) => onLine(consoleText(evt.args), `sw:${evt.type}`);
  session.on('Runtime.consoleAPICalled', onConsole);
  // One crash race for the run, raced by every command: a crashed worker answers
  // nothing more, so a command sent after the crash (the handle's release) fails at once.
  let runDone;
  const crashed = whileWorkerLive(session, extId, new Promise((resolve) => { runDone = resolve; }));
  const send = (method, params) => Promise.race([session.send(method, params), crashed]);
  try {
    // Enabling replays the worker's stored console lines, its start-up line included.
    await send('Runtime.discardConsoleEntries');
    await send('Runtime.enable');
    const { exceptionDetails } = await evaluateHeld(send, { expression });
    if (exceptionDetails) throw evaluationError(exceptionDetails);
  } finally {
    runDone();
    session.off('Runtime.consoleAPICalled', onConsole);
    // A worker that died mid-run takes its session with it.
    await session.detach().catch(() => {});
  }
}

/**
 * Evaluate <expression> on a fresh page at <url>, closed once it settles, each console line to <onLine>.
 * @param {object} browser - Puppeteer Browser.
 * @param {string} url - The page to open.
 * @param {string} expression - What to evaluate.
 * @param {(text: string, source: string) => void} onLine - Takes each console line.
 * @returns {Promise<void>}
 */
async function inPage(browser, url, expression, onLine) {
  const page = await browser.newPage();
  const onConsole = (msg) => onLine(msg.text(), `page:${msg.type()}`);
  page.on('console', onConsole);
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    // A session with no context named evaluates in the top frame's main world, as page.evaluate does.
    const session = await page.createCDPSession();
    try {
      const { exceptionDetails } = await evaluateHeld((method, params) => session.send(method, params), { expression, userGesture: true });
      if (exceptionDetails) throw evaluationError(exceptionDetails);
    } finally {
      // A page the browser already lost took its session with it.
      await session.detach().catch(() => {});
    }
  } finally {
    page.off('console', onConsole);
    // A page the browser already lost has nothing left to close.
    await page.close().catch(() => {});
  }
}

module.exports = { HARNESS_DIR, appRun, consoleTo, inChrome, launchHarness, inWorker, inPage };
