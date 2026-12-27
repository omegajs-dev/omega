/**
 * A page of the brand whose modules are what a visitor is sent: each `@dev-only` block cut out, as a
 * production build cuts it. A case about what the console holds asks here, since a dev build prints
 * each change of a form and each binding for the developer.
 */
const path = require('node:path');
const { consumerAliasPlugin } = require('../../dist/consumer-aliases.js');
const { stripDevBlocksPlugin } = require('../../dist/vendor/devkit/strip-dev-blocks-plugin.js');
const { createBootedPage, createCasePage } = require('../../dist/vendor/devkit/test/case-page.js');
const { pageBundle } = require('../../dist/vendor/devkit/test/page-bundle.js');
const { WEB, CORE_DIR, THEMES_DIR, CLIENT_ENTRY } = require('./web-target.js');

/** Bundles a page's modules so. It takes and answers what `pageBundle` does, `always` its one option. */
const shippedBundle = (always) => pageBundle({
  frameworkRoot: WEB,
  first: [path.join(CORE_DIR, 'js', 'first-paint.js')],
  plugins: [stripDevBlocksPlugin, consumerAliasPlugin({ coreDir: CORE_DIR, themesDir: THEMES_DIR, clientEntry: CLIENT_ENTRY })],
  always,
});

/**
 * The door's `casePage` and this folder's `brandPage` over such modules. Called at the top of a suite, as the
 * door is required there: its hooks close what a case opened.
 * @returns {{casePage: Function, brandPage: Function}}
 */
function shippedPages() {
  const casePage = createCasePage({ bundle: shippedBundle({ omega: '@omega.js/web/runtime' }) });
  return { casePage, brandPage: createBootedPage(casePage) };
}

module.exports = { shippedBundle, shippedPages };
