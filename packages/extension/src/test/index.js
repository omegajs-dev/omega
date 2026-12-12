// Public test API: what a brand's extension suites require. It passes on everything
// devkit's door exports (describe, test and the helpers) and adds `inApp(layer,
// [options], fn)`, cases run inside Chrome (`background`, `view`, `boot` with a
// `view`), `extension()`, the built extension in Node, `callPage(tab, fn)`, `fixtureOnly()`:
// const { describe, test, inApp, extension, callPage } = require('@omega.js/extension/test');
// `inApp` is devkit's own, unwrapped: it reads its suite file from the frame that calls it.
// `test`, `it`, `before`, `beforeEach` skip a case when `extension()` finds no build (devkit's missing-app);
// `evaluateInWorker` reads a `worker()` session.

const devkit = require('@omega.js/devkit/test');
const { createInApp } = require('@omega.js/devkit/test/in-app');
const { skipMissingApp } = require('@omega.js/devkit/test/missing-app');

module.exports = {
  ...devkit,
  ...skipMissingApp(devkit),
  inApp: createInApp(require('./drivers.js')),
  extension: require('./extension.js').extension,
  fixtureOnly: require('./fixture-only.js').fixtureOnly,
  callPage: require('@omega.js/devkit/test/page-call').callPage,
  evaluateInWorker: require('./runners/service-worker.js').evaluateInWorker,
};
