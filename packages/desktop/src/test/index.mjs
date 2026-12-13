/**
 * @omega.js/desktop/test: desktop's test door. It passes on devkit's door and
 * adds `inApp(layer, [options], fn)` (the layers `main`, `renderer` and `boot`,
 * src/test/drivers.js), `secondLaunch({ afterLine, env })` and `fixtureOnly()`;
 * `test`, `it`, `before`, `beforeEach` skip a case when `secondLaunch()` finds no app (devkit's missing-app).
 * Inside the harness app, where a `main` file loads whole, this file is never
 * read: harness/main-entry.js answers the app door (app-door.js) in its place, which loads no kit.
 */

import * as devkit from '@omega.js/devkit/test';
import { createInApp } from '@omega.js/devkit/test/in-app';
import { skipMissingApp } from '@omega.js/devkit/test/missing-app';
import drivers from './drivers.js';

export * from '@omega.js/devkit/test';
export const { test, it, before, beforeEach } = skipMissingApp(devkit);
// inApp finds its suite by the frame that calls it, so it is exported as devkit made it, never wrapped.
export const inApp = createInApp(drivers);
export { secondLaunch } from './second-launch.js';
export { fixtureOnly } from './fixture-only.js';
