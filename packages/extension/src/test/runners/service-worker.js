/**
 * Attach the extension's LIVE service worker for the background and boot lanes.
 *
 * A worker that restarts while an old client stays attached pauses on start,
 * and the old handle hangs or reads a torn-down `chrome`. So each attach opens a
 * fresh CDP session, releases any start pause, and proves `chrome.runtime.id`.
 */

const { whileLive } = require('@omega.js/devkit/cdp-live');
const { evaluateHeld } = require('@omega.js/devkit/test/page-call');
const { evaluationError } = require('./helpers.js');

// How long a lane waits for a live worker before failing by name.
const SW_LIVE_TIMEOUT_MS = 10000;
// One probe's ceiling; a stopped worker never answers, so the attempt is bounded.
const PROBE_TIMEOUT_MS = 1000;
const POLL_INTERVAL_MS = 100;

/**
 * Open a CDP session on the extension's service worker once it answers live.
 * @param {object} browser - Puppeteer Browser
 * @param {string} extId - the extension id the worker must report
 * @param {number} timeoutMs - how long to wait for a live worker
 * @returns {Promise<object>} a CDPSession on the live worker; the caller detaches it
 */
async function attachLiveWorker(browser, extId, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  const isOurs = (t) => t.type() === 'service_worker' && t.url().startsWith(`chrome-extension://${extId}/`);

  while (Date.now() < deadline) {
    const target = browser.targets().filter(isOurs).pop();
    if (target) {
      const session = await within(target.createCDPSession(), PROBE_TIMEOUT_MS).catch(() => null);
      if (session) {
        const id = await within(probeId(session, extId), PROBE_TIMEOUT_MS).catch(() => null);
        if (id === extId) return session;
        // The worker is not live, so its session may already be gone with it.
        await session.detach().catch(() => {});
      }
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }

  throw notActive(extId);
}

/**
 * Settle `work` on the attached worker, or reject naming the extension the
 * moment the worker crashes (devkit's cdp-live race).
 * @param {object} session - the CDPSession `attachLiveWorker` opened
 * @param {string} extId - the extension id the rejection names
 * @param {Promise} work - the commands in flight on `session`
 * @returns {Promise} `work`'s outcome, or a rejection naming the extension
 */
function whileWorkerLive(session, extId, work) {
  return whileLive(session, work, () => notActive(extId));
}

/**
 * Evaluate one expression on the attached worker and answer its value, a
 * promise's awaited value, held in the worker until it arrives (devkit's evaluateHeld).
 * @param {object} session - the CDPSession `attachLiveWorker` opened
 * @param {string} extId - the extension id a crash names
 * @param {string} expression - the JavaScript to evaluate in the worker
 * @returns {Promise<*>} its value, by value; rejects with the expression's own error text when it throws or rejects
 */
async function evaluateInWorker(session, extId, expression) {
  const send = (method, params) => session.send(method, params);
  const { result, exceptionDetails } = await whileWorkerLive(session, extId, evaluateHeld(send, { expression, returnByValue: true }));
  if (exceptionDetails) throw evaluationError(exceptionDetails);
  return result.value;
}

/**
 * One `Runtime.consoleAPICalled` line from the worker, as text.
 * @param {object[]} args - the event's RemoteObject arguments
 * @returns {string} each argument's value, or its description, space-joined
 */
function consoleText(args) {
  return args.map((a) => (a.value !== undefined ? String(a.value) : (a.description || ''))).join(' ');
}

function notActive(extId) {
  return new Error(`service worker for ${extId} is not active`);
}

async function probeId(session, extId) {
  await session.send('Runtime.runIfWaitingForDebugger');
  return evaluateInWorker(session, extId, `typeof chrome === 'object' && chrome && chrome.runtime ? chrome.runtime.id : null`);
}

function within(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer in ${ms}ms`)), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

module.exports = { attachLiveWorker, whileWorkerLive, evaluateInWorker, consoleText, SW_LIVE_TIMEOUT_MS };
