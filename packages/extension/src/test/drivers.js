/**
 * The extension's in-app layers, one driver each, as devkit's `createInApp`
 * takes them: `{ helpers, viewHelpers?, options, drive }`. `helpers` is the one list
 * of what a layer hands `fn` beside `{ test, before, after, steps, waitFor, thrownBy }`, and
 * `boot`, which always names a view, hands its `viewHelpers`; devkit's `handedText` says what
 * each helper is inside the app. Each `drive` launches its own Chrome
 * and evaluates the call's payload once: `background` in the harness's live
 * service worker, `view` on a harness page (`context`, popup when left off),
 * `boot` in the project's built `views/<view>/index.html`.
 */

const path = require('path');
const fs = require('fs');
const { readRunFacts } = require('@omega.js/devkit/test/run-facts');
const { handedText } = require('@omega.js/devkit/test/handed');
const { appRun, consoleTo, inChrome, launchHarness, inWorker, inPage } = require('./runners/chromium.js');
const { launchBuilt } = require('./runners/boot-app.js');

const background = {
  helpers: [],
  options: [],
  drive({ source, helpers, cases, onLine }) {
    return inChrome({
      cases,
      onLine,
      launch: (puppeteer) => launchHarness(puppeteer, readRunFacts().harness),
      run: ({ browser, extId }) => inWorker(browser, extId, appRun(source, handedText(helpers)), consoleTo(onLine)),
    });
  },
};

const view = {
  helpers: ['page'],
  options: ['context'],
  drive({ source, options, helpers, cases, onLine }) {
    return inChrome({
      cases,
      onLine,
      launch: (puppeteer) => launchHarness(puppeteer, readRunFacts().harness),
      run: ({ browser, extId }) => inPage(browser, `chrome-extension://${extId}/${options.context || 'popup'}.html`, appRun(source, handedText(helpers)), consoleTo(onLine)),
    });
  },
};

const boot = {
  helpers: [],
  viewHelpers: ['page'],
  options: ['view'],
  drive({ source, options, helpers, cases, onLine }) {
    if (typeof options.view !== 'string') {
      throw new Error('inApp(\'boot\') runs inside a built view and takes { view: \'<name>\' }: a boot file with no view runs in Node through extension()');
    }
    const facts = readRunFacts().boot;
    if (facts.error) throw new Error(facts.error);
    const built = facts.skip ? null : path.join(facts.dir, 'views', options.view, 'index.html');
    if (built && !fs.existsSync(built)) throw new Error(`the view "${options.view}" is not built (no ${built})`);
    return inChrome({
      cases,
      onLine,
      skip: facts.skip,
      launch: (puppeteer) => launchBuilt(puppeteer, facts),
      run: ({ browser, loaded }) => inPage(browser, `chrome-extension://${loaded.id}/views/${options.view}/index.html`, appRun(source, handedText(helpers)), consoleTo(onLine)),
    });
  },
};

module.exports = { background, view, boot };
