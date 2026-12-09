/**
 * The smoke cases every web target runs over its production build, through
 * `smokeCases()` on the test door, and the built-output checks two of them run:
 * the internal link check and the four audit checks (page meta, anchor
 * fragments, image alt, sitemap orphans), each as one failure line per offender.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { describe, test } = require('@omega.js/devkit/test');
const { checkDistLinks, loadExceptions, loadLinkExceptions, EXCEPTIONS_FILE } = require('../link-resolver.js');
const { auditDist } = require('../dist-audit.js');

/**
 * The built-output link check as smoke-check lines.
 *
 * Both halves are failures: a link that resolves to nothing, and a declared
 * exception that has started resolving (an exception standing over a fixed link
 * masks the next regression at that URL, so the declared list has to shrink).
 *
 * @param {object} options
 * @param {string} options.distDir - the build output
 * @param {string} options.targetRoot - the consumer root (holds the exception list)
 * @returns {string[]} one line per failure (empty = the check passed)
 */
function linkCheckFailures(options) {
  const { offenders, stale } = checkDistLinks({
    distDir: options.distDir,
    exceptions: loadLinkExceptions(options.targetRoot),
  });

  return [
    ...offenders.map((entry) => `dead internal link: ${entry}; add the page or fix the link`),
    ...stale.map((entry) => `stale link exception in ${EXCEPTIONS_FILE}: ${entry} resolves now; drop it`),
  ];
}

/**
 * The built-output audit checks as smoke-check lines, over ONE walk of the dist
 * the link check reads. Same two halves as the link check: a page that fails a
 * check, and a declared exception that has started passing.
 * @param {object} options
 * @param {string} options.distDir - the build output
 * @param {string} options.targetRoot - the consumer root (holds the exception list)
 * @returns {string[]} one line per failure (empty = the checks passed)
 */
function auditCheckFailures(options) {
  const audit = auditDist({
    distDir: options.distDir,
    exceptions: loadExceptions(options.targetRoot),
  });

  return [
    ...audit.meta.offenders.map((entry) => `missing page meta: ${entry}; set it in the page's meta: frontmatter`),
    ...audit.fragments.offenders.map((entry) => `dead anchor fragment: ${entry}; add the id to the page or fix the link`),
    ...audit.alt.offenders.map((entry) => `image without alt: ${entry}; add alt (alt="" for a decorative image)`),
    ...audit.sitemap.offenders.map((entry) => `page missing from sitemap.xml: ${entry}; a page kept out of the sitemap must also be noindex (meta.index: false, one decision per #564), or declare 'sitemap: true' for it in config/link-exceptions.json5`),
    ...['meta', 'fragments', 'alt', 'sitemap'].flatMap((check) => audit[check].stale
      .map((entry) => `stale ${check} exception in ${EXCEPTIONS_FILE}: ${entry} passes now; drop it`)),
  ];
}

// A failing check names every offender in one message.
function failOn(heading, failures) {
  if (failures.length > 0) assert.fail(`${heading}:\n  - ${failures.join('\n  - ')}`);
}

/**
 * Register the five smoke cases, one `describe('smoke')`, over the target in
 * the cwd when each case runs: they read only what its build wrote there,
 * `dist/` and `.omega/asset-manifest.json`. A failed case stops no other.
 * @returns {void}
 */
function smokeCases() {
  const target = () => process.cwd();
  const dist = () => path.join(target(), 'dist');

  describe('smoke', () => {
    test('the build wrote pages', () => {
      const pages = jetpack.find(dist(), { matching: '*.html' });
      assert.ok(pages.length > 0, 'build produced no HTML pages in dist/');
    });

    test('404.html renders through the theme root layout', () => {
      const page = jetpack.read(path.join(dist(), '404.html'));
      assert.ok(page !== undefined, 'dist/404.html is missing (default pages did not render)');
      assert.ok(page.includes('data-theme-id'), 'dist/404.html did not render through the theme root layout');
    });

    test("the manifest's js.main bundle exists", () => {
      const manifest = jetpack.read(path.join(target(), '.omega', 'asset-manifest.json'), 'json');
      assert.ok(manifest !== undefined, '.omega/asset-manifest.json is missing');
      const main = manifest.js && manifest.js.main;
      assert.ok(main, 'the manifest names no js.main bundle');
      assert.equal(jetpack.exists(path.join(dist(), main.slice(1))), 'file', `manifest js.main bundle ${main} is missing from dist/`);
    });

    test('every internal link resolves', () => {
      failOn('The internal link check failed', linkCheckFailures({ distDir: dist(), targetRoot: target() }));
    });

    test('the built output audits clean', () => {
      failOn('The built-output audit failed', auditCheckFailures({ distDir: dist(), targetRoot: target() }));
    });
  });
}

module.exports = { linkCheckFailures, auditCheckFailures, smokeCases };
