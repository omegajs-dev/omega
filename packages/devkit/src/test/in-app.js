/**
 * in-app: the Node half of a suite whose cases run inside an app (an Electron
 * process, a page, a service worker). `createInApp(drivers)` answers the
 * `inApp(layer, [options], fn)` a framework door exports:
 *
 *   inApp('main', ({ test, omega }) => {
 *     test('reads a key', () => omega.storage.get('k'), (value) => assert.equal(value, 'v'));
 *   });
 *
 * Node lists `fn`'s cases and checks, the kit's `appCases` settles each by the
 * app's event and runs its check; `appPayload` is the text an app evaluates.
 */

const fs = require('node:fs');
const path = require('node:path');
const { getCallSites } = require('node:util');
const {
  appCases, eventLine, parseEventLine, CASE_DEADLINE,
} = require('workkit-core/test');

// The texts a payload inlines; both stand alone, with no `require` call.
const STEPS_SOURCE = fs.readFileSync(require.resolve('./steps.js'), 'utf8');
const ENGINE_SOURCE = fs.readFileSync(require.resolve('./app-engine.js'), 'utf8');
// Devkit's own source, whose frames are never the suite calling inApp.
const DEVKIT_SRC = `${path.resolve(__dirname, '..')}${path.sep}`;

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
  const eventLine = ${eventLine.toString()};
  const { steps } = (function (module) {
${STEPS_SOURCE}
    return module.exports;
  })({ exports: {} });
  const { runInApp } = (function (module) {
${ENGINE_SOURCE}
    return module.exports;
  })({ exports: {} });
  return runInApp(${source}, handed, emit);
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
 * @returns {Array<{id: string, name: string, check?: Function, timeout?: number}>} Each with its own options' timeout.
 */
function listCases(layer, fn, helpers) {
  const cases = [];
  const test = (name, ...rest) => {
    const [options, , check] = typeof rest[0] === 'function' ? [{}, ...rest] : [rest[0] || {}, ...rest.slice(1)];
    cases.push({ id: String(cases.length), name, check, timeout: options.timeout });
  };
  const handed = Object.fromEntries(helpers.map((name) => [name, standIn(name)]));
  const returned = fn({
    ...handed, test, before: () => {}, after: () => {}, steps: () => (run) => run, waitFor: standIn('waitFor'),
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
 * The `inApp` a framework door exports, over its layers' drivers. A driver is
 * `{ helpers, options, timeout?, drive }`: the helper names its app hands `fn`,
 * the option keys a call may pass, each case's limit in Node, and
 * `drive({ source, file, call, options, cases, onLine })`, which runs the app.
 * `inApp` reads its file from the first frame outside devkit's source, so a suite
 * calls it directly: a frame that is no `*.test.js` (a wrapping door) is refused.
 * Node waits on each case as long as the largest of the driver's limit and the cases' own.
 * @param {Object<string, {helpers: Array<string>, options: Array<string>, timeout?: number, drive: Function}>} drivers
 * @returns {(layer: string, options: object|Function, fn?: Function) => void}
 */
function createInApp(drivers) {
  const calls = new Map();

  return function inApp(layer, ...rest) {
    const file = getCallSites().find((site) => !site.scriptName.startsWith(DEVKIT_SRC)).scriptName;
    if (!file.endsWith('.test.js')) {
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

    const cases = listCases(layer, fn, driver.helpers);
    const timeout = Math.max(driver.timeout ?? CASE_DEADLINE, ...cases.map((item) => item.timeout ?? 0));
    appCases(cases, (onLine) => driver.drive({
      source: fn.toString(), file, call, options, cases, onLine: matchNames(cases, onLine),
    }), { timeout });
  };
}

module.exports = { createInApp, appPayload };
