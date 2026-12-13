// Public test API: what a brand's extension suites load. It passes on everything
// devkit's door exports (describe, test and the helpers) and adds `inApp(layer,
// [options], fn)`, cases run inside Chrome (`background`, `view`, `boot` with a
// `view`), `extension()`, the built extension in Node, `callPage(tab, fn)`, `fixtureOnly()`:
// const { describe, test, inApp, extension, callPage } = require('@omega.js/extension/test');
// `inApp` is devkit's own, unwrapped: it reads its suite file from the frame that calls it.
// `test`, `it`, `before`, `beforeEach` skip a case when `extension()` finds no build (devkit's missing-app);
// `evaluateInWorker` reads a `worker()` session.

import * as devkit from '@omega.js/devkit/test';
import { createInApp } from '@omega.js/devkit/test/in-app';
import { skipMissingApp } from '@omega.js/devkit/test/missing-app';
import drivers from './drivers.js';

export * from '@omega.js/devkit/test';
export const { test, it, before, beforeEach } = skipMissingApp(devkit);
export const inApp = createInApp(drivers);
export { extension } from './extension.js';
export { fixtureOnly } from './fixture-only.js';
export { callPage } from '@omega.js/devkit/test/page-call';
export { evaluateInWorker } from './runners/service-worker.js';
