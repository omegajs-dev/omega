/**
 * case-page: the `casePage` a framework door exports, a fresh Chrome page of the
 * running case's own, bound to the framework by `createCasePage({ bundle })`.
 * Chrome opens at the first call in the file's process and closes at its end. A
 * page lives in a browser context of its own, closed when its case ends, so no
 * case sees another's storage or cookies. Its hooks hang as the door loads, so a
 * suite requires the door at the top of its file. The check stays in Node.
 */
const { beforeEach, afterEach, after } = require('workkit-core/test');
const { launchBrowser, closeChrome, chromeMissing } = require('./browser.js');
const { callPage } = require('./page-call.js');
const { jsonFault } = require('./app-engine.js');
const { missingApp } = require('./missing-app.js');
const { requestTrap, pageRequest, browserRequest, unlessGone } = require('./request-trap.js');
const { LOADED, SCRIPT } = require('./page-bundle.js');
const { settlesWithin } = require('../settles-within.js');

const CLOSES_OVER_NOTHING = 'a page function closes over nothing in Node: pass the value as an argument, or put the helper in the suite\'s page module';

// What an error thrown in the page is sent back as, whatever was thrown.
const THROWN = `(error) => ({ thrown: error instanceof Error
  ? { name: error.name, message: error.message, stack: error.stack || '' }
  : { name: 'Error', message: 'the page threw ' + String(error), stack: '' } })`;

// The page function `call` sends, taking the case's own as text: run over the loaded
// modules, its answer checked there for what JSON cannot hold, its error caught whole.
// Evaluated in the page's global scope, it sees no name of this function or of callPage.
const IN_PAGE = new Function(`return async (source, ...args) => {
  try {
    const value = await (0, eval)('(' + source + ')')(globalThis.${LOADED} ?? {}, ...args);
    const fault = (${jsonFault})(value, 'value', []);
    if (fault) throw new Error('the page answered what is not plain JSON: ' + fault);
    return { value };
  } catch (error) {
    return (${THROWN})(error);
  }
};`)();

// The text the page runs to load a bundle, its error caught there whole.
const loading = (code) => `(() => { 'use strict'; try { ${code}
return {}; } catch (error) { return (${THROWN})(error); } })()
//# sourceURL=${SCRIPT}`;

// The stack of the suite's own line, for an error that happens in the page after it.
function callerOf(called) {
  const holder = {};
  Error.captureStackTrace(holder, called);
  return holder.stack.slice(holder.stack.indexOf('\n'));
}

/**
 * The error a suite sees: the page's name and message at the suite's own line,
 * the page's stack on its `cause`, read back to real files.
 * @param {{name: string, message: string, stack: string}} thrown - The page's.
 * @param {string} frames - The suite's (`callerOf`).
 * @param {(stack: string) => string} sourced - The bundle's.
 * @returns {Error}
 */
function pageError({ name, message, stack }, frames, sourced) {
  const cause = new Error(message);
  cause.stack = sourced(stack);
  const error = new Error(name === 'ReferenceError' ? `${message} (${CLOSES_OVER_NOTHING})` : message, { cause });
  error.name = name;
  error.stack = `${name}: ${error.message}${frames}`;
  return error;
}

/**
 * The page's own clock, stepped by hand: its timers and its `Date`, never its
 * animation frames, which need the real one.
 * @param {object} page - The puppeteer page.
 * @returns {{pause: Function, advance: Function}}
 */
function pageClock(page) {
  let session = null;
  const policy = (params) => session.send('Emulation.setVirtualTimePolicy', params);
  return {
    async pause() {
      session ??= await page.createCDPSession();
      await policy({ policy: 'pause' });
    },
    async advance(ms) {
      if (!session) throw new Error('clock.advance() moves a paused clock: await clock.pause() first');
      const spent = new Promise((resolve) => { session.once('Emulation.virtualTimeBudgetExpired', resolve); });
      await policy({ policy: 'advance', budget: ms });
      await spent;
    },
  };
}

/**
 * Set the media features of a page, before it loads or while it is open, with no wait for it to hear them.
 * @param {object} page - The puppeteer page.
 * @param {Object<string, string>} media - A feature to its value: `{ 'prefers-color-scheme': 'dark' }`. One it does not name is the machine's own.
 * @returns {Promise<void>}
 */
const setMedia = (page, media) => page.emulateMediaFeatures(Object.entries(media).map(([name, value]) => ({ name, value })));

/**
 * Change the media features of an open page, as its visitor changes a setting of the computer.
 * Settles once the page has heard it, so what the page did about it is there to read.
 * @param {object} page - The puppeteer page.
 * @param {Object<string, string>} media - As `setMedia` takes it.
 * @returns {Promise<void>}
 */
async function changeMedia(page, media) {
  // Chrome tells its listeners in the order they were set, so these hear a change after the page's own
  await callPage(page, (queries) => {
    globalThis.__omegaMediaHeard = Promise.all(queries.map((query) => new Promise((resolve) => {
      const asked = matchMedia(query);
      if (asked.matches) resolve();
      else asked.addEventListener('change', () => resolve(), { once: true });
    })));
  }, Object.entries(media).map(([name, value]) => `(${name}: ${value})`));
  await setMedia(page, media);
  await callPage(page, async () => { await globalThis.__omegaMediaHeard; });
}

// What was thrown, as Chrome tells it: an Error's own stack, any other value's text, or its words for one it holds no value of.
function thrownText({ exception, text, stackTrace }) {
  if (exception) return exception.description ?? String(exception.value);
  const frames = (stackTrace?.callFrames ?? []).map(({ functionName, url, lineNumber, columnNumber }) => (
    `    at ${functionName || '<anonymous>'} (${url}:${lineNumber + 1}:${columnNumber + 1})`));
  return [text, ...frames].join('\n');
}

/**
 * Hear the errors of one thing a case's context opened: its page, a popup, a frame of another
 * site, a worker. A new session is told what was thrown before it, so no error comes too early.
 * A worker is heard on the session its `worker()` holds, the one a suite asks it on: of two
 * asked for at once, puppeteer closes one.
 * @param {object} target - The puppeteer Target.
 * @param {(thrown: string) => void} onThrown - Handed each error's own stack.
 * @returns {Promise<void>}
 */
async function hearErrors(target, onThrown) {
  const worker = await target.worker();
  const session = worker ? worker.client : await target.createCDPSession();
  session.on('Runtime.exceptionThrown', ({ exceptionDetails }) => onThrown(thrownText(exceptionDetails)));
  await session.send('Runtime.enable');
}

/**
 * Hear a popup's questions. It may ask as its document starts, before puppeteer tells of it and a
 * suite could listen, so each is dismissed. Called as Chrome asks for that document, ahead of its answer.
 * @param {object} browserSession - The browser target's CDP session.
 * @param {string} targetId - The popup's.
 * @param {(type: string, message: string) => void} onAsked - Handed each question.
 * @returns {Promise<void>}
 */
async function hearPopup(browserSession, targetId, onAsked) {
  const { sessionId } = await browserSession.send('Target.attachToTarget', { targetId, flatten: true });
  const popup = browserSession.connection().session(sessionId);
  popup.on('Page.javascriptDialogOpening', ({ type, message }) => {
    onAsked(type, message);
    popup.send('Page.handleJavaScriptDialog', { accept: false }).catch(() => {});
  });
  // Never awaited: Chrome settles it once the document came, and the document waits for this function.
  unlessGone(popup.send('Page.enable'));
}

// How long a context gets to close before its pages are told again, and how many times they are.
const CLOSE_AGAIN_MS = 1000;
const CLOSE_TRIES = 10;

/**
 * Close a case's browser context. Chrome loses a close that lands while a page of it
 * is moving to another document, and never answers; the same page told again closes.
 * @param {object} context - The puppeteer BrowserContext.
 * @returns {Promise<void>}
 */
async function closeContext(context) {
  const closing = context.close();
  for (let told = 0; told < CLOSE_TRIES; told += 1) {
    if (await settlesWithin(closing, CLOSE_AGAIN_MS)) return;
    // Never awaited, since one may be lost as well: the context's own close says how it went.
    (await context.pages()).forEach((page) => page.close().catch(() => {}));
  }
  throw new Error(`it did not close in ${CLOSE_TRIES * CLOSE_AGAIN_MS} ms`);
}

/**
 * The `casePage` of one door.
 * @param {{bundle: Function}} options - The framework's `pageBundle(...)`.
 * @returns {(options?: object) => Promise<{load: Function, call: Function, requests: Function, clock: object, page: object}>}
 */
function createCasePage({ bundle }) {
  // The running case's pages, newest last, each `{ context, trap, broken, popups, onAsked }`.
  const opened = [];
  // A token of the running case, null between two.
  let running = null;
  let chrome = null;

  async function launch() {
    const missing = chromeMissing();
    if (missing) throw missingApp(missing);
    const browser = await launchBrowser();
    try {
      await trapBrowser(browser);
      return browser;
    } catch (error) {
      await closeChrome(browser);
      throw error;
    }
  }

  // What no page asks for itself (a service worker's script and fetches, a popup) pauses here alone.
  async function trapBrowser(browser) {
    const session = await browser.target().createCDPSession();
    session.on('Fetch.requestPaused', async (paused) => {
      const request = browserRequest(session, paused);
      const asking = await askerOf(session, paused);
      // One sent as its page closed arrives after it, and belongs to no case that still runs.
      if (!asking) return request.refuse();
      if (paused.resourceType === 'Document' && !asking.popups.has(paused.frameId)) {
        asking.popups.add(paused.frameId);
        await unlessGone(hearPopup(session, paused.frameId, asking.onAsked));
      }
      return asking.trap.answer(request);
    });
    await session.send('Fetch.enable');
  }

  // The open page whose browser context a request came from. Its frame is the target that
  // sent it, a worker as well as a popup, and Chrome knows no target that has closed.
  async function askerOf(session, { frameId }) {
    const target = await unlessGone(session.send('Target.getTargetInfo', { targetId: frameId }));
    return target && opened.find(({ context }) => context.id === target.targetInfo.browserContextId);
  }

  beforeEach(() => { running = {}; });
  afterEach(async () => {
    running = null;
    const faults = [];
    for (const { context, trap, broken } of opened) {
      await closeContext(context).catch((error) => broken.push(`the page's close: ${error.message}`));
      faults.push(...trap.faults(), ...broken);
    }
    opened.length = 0;
    if (faults.length > 0) throw new Error(`casePage:\n  ${faults.join('\n  ')}`);
  });
  after(async () => {
    // A launch that failed has no Chrome left to close.
    const browser = chrome && await chrome.catch(() => null);
    if (browser) await closeChrome(browser);
  });

  /**
   * Open a page of the running case's own, closed when it ends.
   * @param {object} [options]
   * @param {string} [options.url] - The page's address: an https one is a secure origin, an http one is not.
   * @param {string} [options.html] - What the page holds at first.
   * @param {Object<string, string>} [options.cookies] - Name to value, set before the page loads.
   * @param {Object<string, object|Function>} [options.routes] - What answers its requests (request-trap.js).
   * @param {string} [options.timeZone] - An IANA name.
   * @param {Object<string, string>} [options.media] - A media feature to its value: `{ 'prefers-color-scheme': 'dark' }`.
   * @param {string[]} [options.permissions] - The permissions the visitor granted, every other one refused.
   */
  return async function casePage(options = {}) {
    const { url = 'https://brand.test/', html = '', cookies = {}, routes = {}, timeZone, media, permissions, ...unknown } = options;
    const [name] = Object.keys(unknown);
    if (name) throw new Error(`casePage() takes no option "${name}"`);
    if (!running) throw new Error('casePage() opens a page for the running case: call it inside a test, or a beforeEach');

    const { hostname, origin } = new URL(url);
    const trap = requestTrap({ routes, home: { url, html: `<!doctype html>\n${html}` } });
    chrome ??= launch();
    const asking = running;
    const context = await (await chrome).createBrowserContext();
    if (running !== asking) {
      await closeContext(context);
      throw new Error('casePage(): its case ended while the page opened');
    }
    let script = null;
    const sourced = (stack) => (script ? script.sourced(stack) : stack);
    const broken = [];
    const onAsked = (type, message) => broken.push(`a ${type} no listener answered: ${message}`);
    opened.push({ context, trap, broken, popups: new Set(), onAsked });
    context.on('targetcreated', (target) => unlessGone(hearErrors(target, (thrown) => {
      broken.push(`the page threw outside every call: ${sourced(thrown)}`);
    })));
    await context.setCookie(...Object.entries(cookies).map(([key, value]) => ({ name: key, value, domain: hostname, path: '/' })));
    if (permissions) await context.overridePermissions(origin, permissions);

    const page = await context.newPage();
    // An open dialog holds the page, so one the suite does not answer would end the case by its limit alone.
    page.on('dialog', (dialog) => {
      if (page.listenerCount('dialog') > 1) return;
      onAsked(dialog.type(), dialog.message());
      dialog.dismiss().catch(() => {});
    });
    await page.setRequestInterception(true);
    page.on('request', (paused) => trap.answer(pageRequest(paused)));
    if (timeZone) await page.emulateTimezone(timeZone);
    if (media) await setMedia(page, media);
    await page.goto(url);

    async function load(modules = {}, { stubs = {} } = {}) {
      const frames = callerOf(load);
      // A document the page moved on to holds none yet, so it takes a load of its own.
      const holds = await page.evaluate((name) => name in globalThis, LOADED);
      if (holds) throw new Error('load() runs once per page: name every module in the one call');
      script = await bundle(modules, stubs);
      const { thrown } = await page.evaluate(loading(script.code));
      if (thrown) throw pageError(thrown, frames, sourced);
    }

    async function call(fn, ...args) {
      const frames = callerOf(call);
      const fault = args.map((arg, index) => jsonFault(arg, `argument ${index + 1}`, [])).find(Boolean);
      if (fault) throw new Error(`call() hands the page plain JSON: ${fault}`);
      const { value, thrown } = await callPage(page, IN_PAGE, fn.toString(), ...args);
      if (thrown) throw pageError(thrown, frames, sourced);
      return value;
    }

    return { load, call, requests: trap.requests, clock: pageClock(page), page };
  };
}

/**
 * A door's page opened, loaded and booted in one word: web's `brandPage`, client's
 * `clientPage`. Its framework's bundle hands each page the client as `omega`.
 * @param {Function} casePage - The door's own.
 * @returns {(options?: object) => Promise<object>} Answers what `casePage` answers.
 */
function createBootedPage(casePage) {
  /**
   * A page of the case's own with its modules loaded, and the client booted when a config is named.
   * @param {object} [options] - What `casePage` takes, beside these.
   * @param {object} [options.config] - What `omega.initialize` is called with; none leaves it to the case.
   * @param {Object<string, string>} [options.modules] - Name to file, as `load` takes them.
   * @param {Object<string, string>} [options.stubs] - Import path to source, as `load` takes them.
   */
  return async function bootedPage({ config, modules, stubs, ...options } = {}) {
    const opened = await casePage(options);
    await opened.load(modules, { stubs });
    if (config) await opened.call(async ({ omega }, given) => { await omega.initialize(given); }, config);
    return opened;
  };
}

module.exports = { createCasePage, createBootedPage, setMedia, changeMedia };
