/**
 * A case whose app is missing reports skipped, never failed. A framework helper
 * that opens the run's app (extension's `extension()`, desktop's `secondLaunch()`)
 * throws `missingApp(reason)` when the run has none to open; the framework door's
 * `test`, `it` (with their `only`, `skip` and `todo`), `before` and `beforeEach`
 * (`test.before` and the rest the same two) are devkit's own, each body wrapped by
 * `skipMissingApp` so that error becomes the case's skip, and every case after it
 * in the file skips with the same reason.
 */

// The reason this file process found no app to open, once it has.
let reason = null;

const MISSING_APP = Symbol('missing-app');

/**
 * The error a helper throws on a run whose app it cannot open.
 * @param {string} why - The skip reason, saying what to do.
 * @returns {Error}
 */
function missingApp(why) {
  reason = why;
  return Object.assign(new Error(why), { [MISSING_APP]: true });
}

const isMissingApp = (error) => error !== null && typeof error === 'object' && error[MISSING_APP] === true;

// A case body: skipped once the file found no app, or when its own call finds none.
const caseBody = (fn) => async function (t) {
  if (reason !== null) return t.skip(reason);
  try {
    return await fn.call(this, t);
  } catch (error) {
    if (!isMissingApp(error)) throw error;
    return t.skip(error.message);
  }
};

// A hook body: its missing-app error is dropped, so the cases it serves skip instead of failing.
const hookBody = (fn) => async function (ctx) {
  try {
    return await fn.call(this, ctx);
  } catch (error) {
    if (!isMissingApp(error)) throw error;
  }
};

// A case word's own forms, each taking a body as the word does.
const CASE_FORMS = ['only', 'skip', 'todo'];

// <word> with each function argument wrapped by <body>, Node's callback form (two parameters) left as
// written; each property <own> names holds its value there, every other one kept as Node's own.
const wrapped = (word, body, own = {}) => Object.defineProperties(
  (...args) => word(...args.map((arg) => (typeof arg === 'function' && arg.length < 2 ? body(arg) : arg))),
  {
    ...Object.getOwnPropertyDescriptors(word),
    ...Object.fromEntries(Object.entries(own).map(([name, value]) => [name, { ...Object.getOwnPropertyDescriptor(word, name), value }])),
  },
);

/**
 * The door's case and hook words over <door>'s, a missing-app error turned into a skip.
 * @param {{test: Function, it: Function, before: Function, beforeEach: Function}} door - The devkit door.
 * @returns {{test: Function, it: Function, before: Function, beforeEach: Function}}
 */
function skipMissingApp(door) {
  const hooks = { before: wrapped(door.before, hookBody), beforeEach: wrapped(door.beforeEach, hookBody) };
  // `test.before` is `before` itself, as on the kit's door.
  const caseWord = (word) => wrapped(word, caseBody, {
    ...Object.fromEntries(CASE_FORMS.map((form) => [form, wrapped(word[form], caseBody)])),
    ...hooks,
  });
  return { test: caseWord(door.test), it: caseWord(door.it), ...hooks };
}

module.exports = { missingApp, skipMissingApp };
