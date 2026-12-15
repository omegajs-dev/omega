/**
 * casePage: a brand suite's way to run one of its page modules in a real Chrome
 * page. The modules are bundled with the aliases the asset build uses, and the
 * page runs the first-paint script ahead of them, as every web page does. Each
 * call is handed the real web runtime instance as `omega`, beside the modules.
 */
const path = require('node:path');
const { createCasePage } = require('@omega.js/devkit/test/case-page');
const { pageBundle } = require('@omega.js/devkit/test/page-bundle');
const { consumerAliasPlugin } = require('../consumer-aliases.js');
const { PATHS, resolveClientEntry } = require('../paths.js');
const { PACKAGE_ROOT } = require('../utils/package-root.js');

const casePage = createCasePage({
  bundle: pageBundle({
    frameworkRoot: PACKAGE_ROOT,
    plugins: [consumerAliasPlugin({ coreDir: PATHS.core, themesDir: PATHS.themes, clientEntry: resolveClientEntry() })],
    first: [path.join(PATHS.core, 'js', 'first-paint.js')],
    always: { omega: '@omega.js/web/runtime' },
  }),
});

module.exports = { casePage };
