/**
 * app-engine: the half of an `inApp` call that runs inside the app. `runInApp`
 * calls the suite's `fn` for real, runs its `before` hooks, each case under its
 * limit, then its `after` hooks, and reports each case as one kit event line.
 *
 * This file has NO `require` call: in-app.js's payload builder inlines its text
 * beside the kit's `eventLine` and devkit's `steps`, the two names it reads from
 * the scope around it.
 */

// A case's limit when its options set none.
const IN_APP_CASE_TIMEOUT = 30000;

/**
 * How long a case may run in the app: its own `timeout`, else the default. Node
 * reads it here too, for how long it waits on a silent app.
 * @param {{timeout?: number}} options - The case's options, or any object carrying its `timeout`.
 * @returns {number} Milliseconds.
 */
const caseLimit = ({ timeout }) => timeout || IN_APP_CASE_TIMEOUT;

/**
 * Poll a condition until it returns a truthy value, in the call form of Node's
 * `t.waitFor`, which takes any return that does not throw: an app holds no
 * `assert`, so a falsy return and a throw alike count as not ready.
 * @param {Function} condition - Sync or async; its first truthy return wins.
 * @param {{timeout?: number, interval?: number}} [options] - How long to keep polling (5000ms) and the pause between polls (100ms).
 * @returns {Promise<*>} The first truthy value; rejects once the time is up.
 */
async function waitFor(condition, { timeout = 5000, interval = 100 } = {}) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      const result = await condition();
      if (result) return result;
    } catch {
      // Not ready yet: a condition that throws is polled again.
    }
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  throw new Error(`waitFor timed out after ${timeout}ms`);
}

/**
 * Where <value> stops being plain JSON, or null when it is: a function, a symbol,
 * a bigint, an instance of any class (Map, Set, Date included), a cycle, or what
 * JSON writes as null (NaN, an infinity, an undefined or missing array entry).
 * An `undefined` value or key passes, as JSON drops it.
 * @param {*} value - What a case returned, or a part of it.
 * @param {string} path - Its path from the returned value.
 * @param {Array<object>} parents - The objects holding it, to find a cycle.
 * @param {boolean} [inArray] - Whether it is an array entry.
 * @returns {string|null} The fault, naming the path.
 */
function jsonFault(value, path, parents, inArray = false) {
  if ((value === undefined && inArray) || (typeof value === 'number' && !Number.isFinite(value))) {
    return `${path} is ${value}, which JSON writes as null`;
  }
  if (value === null || value === undefined || ['string', 'number', 'boolean'].includes(typeof value)) return null;
  if (typeof value !== 'object') return `${path} is a ${typeof value}`;
  if (parents.includes(value)) return `${path} is a cycle`;
  const array = Array.isArray(value);
  const proto = Object.getPrototypeOf(value);
  if (!array && proto !== Object.prototype && proto !== null) {
    return `${path} is a ${proto.constructor?.name || 'class'} instance`;
  }
  // Array.from reads a hole as undefined, where Object.entries skips it.
  const entries = array ? Array.from(value, (item, index) => [index, item]) : Object.entries(value);
  for (const [key, item] of entries) {
    const fault = jsonFault(item, array ? `${path}[${key}]` : `${path}.${key}`, [...parents, value], array);
    if (fault) return fault;
  }
  return null;
}

// The `{ message, stack }` an event carries for <error>, whatever was thrown.
function errorOf(error) {
  if (error !== null && typeof error === 'object' && typeof error.message === 'string') {
    return { message: error.message, stack: error.stack };
  }
  return { message: String(error) };
}

/**
 * The message <fn> throws, for a case to return where Node would call `assert.throws`.
 * @param {Function} fn - Sync or async.
 * @returns {string|null|Promise<string|null>} The message, null when it returns; a promise
 *   of either when it answers one.
 */
function thrownBy(fn) {
  let answer;
  try {
    answer = fn();
  } catch (error) {
    return errorOf(error).message;
  }
  if (typeof answer?.then !== 'function') return null;
  return Promise.resolve(answer).then(() => null, (error) => errorOf(error).message);
}

/**
 * Run one case and answer its event: `t` holds `skip(reason)`, `after(fn)` and
 * `signal`, which aborts when the case runs past its limit.
 * @param {{id: string, name: string, options: object, run: Function}} item - The case.
 * @returns {Promise<object>} The event, without its line.
 */
async function runCase(item) {
  const started = Date.now();
  const event = (fields) => ({ id: item.id, name: item.name, ...fields, durationMs: Date.now() - started });
  if (item.options.skip) {
    return event({ status: 'skipped', reason: typeof item.options.skip === 'string' ? item.options.skip : undefined });
  }

  const controller = new AbortController();
  const cleanups = [];
  let skipped = null;
  const t = {
    signal: controller.signal,
    skip(reason) { skipped = { reason }; },
    after(fn) { cleanups.push(fn); },
  };

  const limit = caseLimit(item.options);
  let timer;
  const expired = new Promise((resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error(`case timed out after ${limit}ms`));
    }, limit);
  });
  let value;
  // Boxed, so a thrown falsy value still fails the case.
  let failure = null;
  try {
    value = await Promise.race([Promise.resolve().then(() => item.run(t)), expired]);
  } catch (error) {
    failure = { error };
  } finally {
    clearTimeout(timer);
  }
  for (const cleanup of cleanups) {
    try {
      await cleanup();
    } catch (error) {
      failure ??= { error };
    }
  }

  if (failure) return event({ status: 'failed', error: errorOf(failure.error) });
  if (skipped) return event({ status: 'skipped', reason: skipped.reason });
  const fault = jsonFault(value, 'value', []);
  if (fault) return event({ status: 'failed', error: { message: `the case returned a value that is not plain JSON: ${fault}` } });
  return event({ status: 'passed', value });
}

/**
 * Run an `inApp` function's cases here, in the app, reporting each by `emit`.
 * A `before` that throws fails every case with its error; an `after` that
 * throws rejects, once every hook has run. Each case's id is its index.
 * @param {Function} fn - The suite's function, handed `{ test, before, after, steps, waitFor, thrownBy }` and the layer's helpers.
 * @param {object} handed - The layer's helpers (`omega`, `page`, ...).
 * @param {(line: string) => void} emit - Takes one kit event line per case.
 * @returns {Promise<void>}
 */
async function runInApp(fn, handed, emit) {
  const cases = [];
  const befores = [];
  const afters = [];
  const test = (name, ...rest) => {
    const [options, run] = typeof rest[0] === 'function' ? [{}, rest[0]] : [rest[0] || {}, rest[1]];
    cases.push({ id: String(cases.length), name, options, run });
  };
  fn({ ...handed, test, before: (hook) => befores.push(hook), after: (hook) => afters.push(hook), steps, waitFor, thrownBy });

  let setupFailure = null;
  try {
    for (const hook of befores) await hook();
  } catch (error) {
    setupFailure = errorOf(error);
  }
  for (const item of cases) {
    const event = setupFailure
      ? { id: item.id, name: item.name, status: 'failed', durationMs: 0, error: setupFailure }
      : await runCase(item);
    emit(eventLine(event));
  }

  let cleanupFailure = null;
  for (const hook of afters) {
    try {
      await hook();
    } catch (error) {
      cleanupFailure ??= { error };
    }
  }
  if (cleanupFailure) throw cleanupFailure.error;
}

// An inliner reaches `runInApp` as a local; only a CommonJS loader has `module`.
if (typeof module !== 'undefined') {
  module.exports = { runInApp, caseLimit, jsonFault };
}
