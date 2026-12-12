/**
 * @omega.js/desktop/test: desktop's test door. In Node it passes on devkit's
 * door and adds `inApp(layer, [options], fn)` (the layers `main`, `renderer` and
 * `boot`, src/test/drivers.js), `secondLaunch({ afterLine, env })` and `fixtureOnly()`;
 * `test`, `it`, `before`, `beforeEach` skip a case when `secondLaunch()` finds no app (devkit's missing-app).
 * Inside the harness app, where a `main` file loads whole, it is the app door (app-door.js), which loads no kit.
 */

const { IN_APP_GLOBAL, appDoor } = require('./app-door.js');

if (global[IN_APP_GLOBAL]) {
  module.exports = appDoor();
} else {
  // inApp finds its suite by the frame that calls it, so it is exported as devkit made it, never wrapped.
  const devkit = require('@omega.js/devkit/test');
  const { createInApp } = require('@omega.js/devkit/test/in-app');
  const { skipMissingApp } = require('@omega.js/devkit/test/missing-app');
  const { secondLaunch } = require('./second-launch.js');
  const { fixtureOnly } = require('./fixture-only.js');
  module.exports = {
    ...devkit,
    ...skipMissingApp(devkit),
    inApp: createInApp(require('./drivers.js')),
    secondLaunch,
    fixtureOnly,
  };
}
