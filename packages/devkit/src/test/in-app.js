/**
 * in-app: the Node half of a suite whose cases run inside an app (an Electron
 * process, a page, a service worker). `createInApp(drivers)` answers the
 * `inApp(layer, [options], fn)` a framework door exports:
 *
 *   inApp('main', ({ test, omega }) => {
 *     test('reads a key', () => omega.storage.get('k'), (value) => assert.equal(value, 'v'));
 *   });
 *
 * Node lists `fn`'s cases, `appCases` settles each by the app's event and runs
 * its check; `appPayload` and `appEngine` are the texts an app evaluates.
 */

const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { getCallSites } = require('node:util');
const {
  appCases, eventLine, parseEventLine, CASE_TIMEOUT,
} = require('workkit-core/test');
const { FAILED: STEP_FAILED } = require('./steps.js');
const { caseLimit } = require('./app-engine.js');
const { isInside } = require('../typed-path.js');

// The texts a payload inlines; both stand alone, with no `require` call.
const STEPS_SOURCE = fs.readFileSync(require.resolve('./steps.js'), 'utf8');
const ENGINE_SOURCE = fs.readFileSync(require.resolve('./app-engine.js'), 'utf8');
// Devkit's own source, whose frames are never the suite calling inApp.
const DEVKIT_SRC = path.resolve(__dirname, '..');
// The names the kit runs as a suite.
const SUITE_FILE = /\.test\.[cm]?js$/;

/**
 * The text of an expression answering app-engine's `runInApp(fn, handed, emit)`,
 * with the kit's `eventLine` and devkit's `steps` in its scope: what an app that
 * holds the real `fn` evaluates (a desktop `main` file, loaded whole in the app).
 * @returns {string} The engine.
 */
function appEngine() {
  return `(function () {
  'use strict';
  const eventLine = ${eventLine.toString()};
  const { steps } = (function (module) {
${STEPS_SOURCE}
    return module.exports;
  })({ exports: {} });
  const { runInApp } = (function (module) {
${ENGINE_SOURCE}
    return module.exports;
  })({ exports: {} });
  return runInApp;
})()`;
}

/**
 * The text an app evaluates to run one `inApp` function: a function expression
 * taking `(handed, emit)`, the layer's helpers and the writer of one event line,
 * and resolving once every case has reported and the `after` hooks have run.
 * @param {string} source - The `fn` an `inApp` call took, as `fn.toString()`.
 * @returns {string} The payload.
 */
function appPayload(source) {
  return `(function (handed, emit) {
  'use strict';
  return ${appEngine()}(${source}, handed, emit);
})`;
}

// A helper as the listing pass hands it: every operation on it throws, so code
// at the top of `fn` that reaches the app fails in Node. The handler is a Proxy
// too, so it answers the refusal for every trap there is.
const standIn = (name) => {
  const refuse = () => { throw new Error(`${name} is reachable only inside a case`); };
  return new Proxy(function () {}, new Proxy({}, { get: () => refuse }));
};

/**
 * Call <fn> once in Node with recorders, answering its cases in order.
 * @param {string} layer - For the refusal.
 * @param {Function} fn - The suite's function.
 * @param {Array<string>} helpers - The layer's helper names.
 * @returns {Array<{id: string, name: string, check?: Function, timeout?: number, flow?: object}>} Each with its own
 *   options' timeout, and a step with the flow its steps() call made.
 */
function listCases(layer, fn, helpers) {
  const cases = [];
  const flows = new WeakMap();
  const test = (name, ...rest) => {
    const [options, run, check] = typeof rest[0] === 'function' ? [{}, ...rest] : [rest[0] || {}, ...rest.slice(1)];
    cases.push({ id: String(cases.length), name, check, timeout: options.timeout, flow: flows.get(run) });
  };
  const steps = () => {
    const flow = {};
    return (run) => {
      flows.set(run, flow);
      return run;
    };
  };
  const handed = Object.fromEntries(helpers.map((name) => [name, standIn(name)]));
  const returned = fn({
    ...handed, test, before: () => {}, after: () => {}, steps, waitFor: standIn('waitFor'), thrownBy: standIn('thrownBy'),
  });
  if (typeof returned?.then === 'function') {
    throw new Error(`inApp('${layer}') takes a function that lists its cases and returns, and this one returned a promise: await inside a case, never at the top`);
  }
  return cases;
}

/**
 * <onLine> with each event's name checked against the name its id was listed
 * under: a mismatch reaches the kit as that case failing, naming both.
 * @param {Array<{id: string, name: string}>} cases - The listed cases.
 * @param {(line: string) => void} onLine - The kit's.
 * @returns {(line: string) => void}
 */
function matchNames(cases, onLine) {
  return (line) => {
    let event = null;
    try {
      event = parseEventLine(line);
    } catch {
      // A malformed line goes on as it is, for the kit to name.
    }
    const listed = event && cases.find((item) => item.id === event.id);
    if (!listed || listed.name === event.name) {
      onLine(line);
      return;
    }
    onLine(eventLine({
      id: listed.id,
      name: listed.name,
      status: 'failed',
      durationMs: event.durationMs,
      error: { message: `the app ran case ${listed.id} as "${event.name}", and Node listed it as "${listed.name}"` },
    }));
  };
}

/**
 * Node's half of steps(): the app stops a flow only at a step that fails in it, so
 * a step's Node check runs as its line arrives, and once one fails, each later step
 * of its flow the app ran reaches the kit skipped with steps()'s reason.
 * @param {Array<{id: string, name: string, check?: Function, flow?: object}>} cases - The listed cases.
 * @returns {{cases: Array<object>, settle: Function}} The cases for the kit, each step's check
 *   answering the outcome already found; `settle(onLine)` answers `{ onLine, drained }`, the line
 *   writer for the app and the promise of the last line handed on.
 */
function stepChecks(cases) {
  const failures = new Map();
  const stopped = new Set();
  const handle = async (line, onLine) => {
    let event = null;
    try {
      event = parseEventLine(line);
    } catch {
      // A malformed line goes on as it is, for the kit to name.
    }
    const item = event && cases.find((listed) => listed.id === event.id);
    if (!item?.flow) return onLine(line);
    if (stopped.has(item.flow) && event.status !== 'skipped') {
      return onLine(eventLine({ id: item.id, name: item.name, status: 'skipped', reason: STEP_FAILED, durationMs: event.durationMs }));
    }
    if (event.status === 'passed' && item.check && Object.hasOwn(event, 'value')) {
      try {
        await item.check(event.value);
      } catch (error) {
        failures.set(item.id, { error });
        stopped.add(item.flow);
      }
    }
    return onLine(line);
  };

  return {
    cases: cases.map((item) => (item.flow && item.check ? {
      ...item,
      check: () => {
        if (failures.has(item.id)) throw failures.get(item.id).error;
      },
    } : item)),
    settle(onLine) {
      let queue = Promise.resolve();
      return { onLine: (line) => { queue = queue.then(() => handle(line, onLine)); }, drained: () => queue };
    },
  };
}

/**
 * Report every case of a call skipped for <reason>, as its app would: a drive
 * whose app cannot start here (no Electron, no puppeteer, no build).
 * @param {Array<{id: string, name: string}>} cases - The call's cases.
 * @param {(line: string) => void} onLine - The kit's.
 * @param {string} reason - Why.
 * @returns {void}
 */
function skipEvery(cases, onLine, reason) {
  cases.forEach(({ id, name }) => onLine(eventLine({ id, name, status: 'skipped', reason, durationMs: 0 })));
}

/**
 * The `inApp` a framework door exports, over its layers' drivers. A driver is
 * `{ helpers, viewHelpers?, options, launch?, drive }`: the helper names its app
 * hands `fn` (`viewHelpers` in their place on a call passing `view`), the option
 * keys a call may pass, how long its launch may run, and the drive, which runs the app.
 * `inApp` reads its file from the first frame outside devkit's source, so a suite
 * calls it directly: a frame that is no suite file (a wrapping door) is refused.
 * The app holds each case to its own limit; Node only catches an app that stopped
 * answering, so the launch and CASE_TIMEOUT come on top of the longest case limit.
 * @param {Object<string, {helpers: Array<string>, options: Array<string>, launch?: number, drive: Function}>} drivers
 * @returns {(layer: string, options: object|Function, fn?: Function) => void}
 */
function createInApp(drivers) {
  const calls = new Map();

  return function inApp(layer, ...rest) {
    const frame = getCallSites().find((site) => !isInside(DEVKIT_SRC, site.scriptName)).scriptName;
    // An ES suite's frame names its file as a URL.
    const file = frame.startsWith('file:') ? fileURLToPath(frame) : frame;
    if (!SUITE_FILE.test(file)) {
      throw new Error(`inApp() reads its suite file from the frame that calls it, and that frame is ${file}, no *.test.js: call inApp from the suite file itself, never through a wrapper`);
    }
    const call = calls.get(file) ?? 0;
    calls.set(file, call + 1);

    const [options, fn] = rest.length === 1 ? [{}, rest[0]] : rest;
    const driver = drivers[layer];
    if (!driver) throw new Error(`inApp() has no layer "${layer}": the layers are ${Object.keys(drivers).join(', ')}`);
    const unknown = Object.keys(options).find((key) => !driver.options.includes(key));
    if (unknown) {
      throw new Error(`inApp('${layer}') takes no option "${unknown}": its options are ${driver.options.join(', ') || 'none'}`);
    }

    const helpers = options.view !== undefined && driver.viewHelpers ? driver.viewHelpers : driver.helpers;
    const cases = listCases(layer, fn, helpers);
    const timeout = CASE_TIMEOUT + (driver.launch ?? 0) + Math.max(0, ...cases.map(caseLimit));
    const checks = stepChecks(cases);
    appCases(checks.cases, async (onLine) => {
      const { onLine: settled, drained } = checks.settle(onLine);
      try {
        await driver.drive({
          source: fn.toString(), file, call, options, helpers, cases, onLine: matchNames(cases, settled),
        });
      } finally {
        // The kit fails each case still unreported once the drive settles, so every line goes on first.
        await drained();
      }
    }, { timeout });
  };
}

module.exports = { createInApp, appPayload, appEngine, skipEvery };
