/**
 * Every internal link the DEFAULT pages emit lands on a page the same build
 * wrote: a break here is the framework's own, so no consumer could fix it. The bare
 * fixture's only page is `/`, so every other URL IS a framework default.
 *
 * The resolver is `src/link-resolver.js`, shared with the `omega test` check; this
 * file supplies the emitted URL set as its resolution table. Assets are skipped on
 * purpose: the fixture build injects a synthetic manifest and writes no asset tree,
 * so an asset href proves nothing here.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');

const { buildSite, BARE } = require('../../lib/build.js');
const { scanLinks, applyExceptions, normalize, HTML_OUTPUT } = require('../../../dist/link-resolver.js');

const bareData = JSON.parse(fs.readFileSync(path.join(BARE, 'site-data.json'), 'utf8'));

let building = null;

/** The bare fixture's default pages, scanned once. */
function scanDefaults() {
  building ||= buildSite(BARE, bareData, {}, 'default-page-links').then((pages) => {
    const urls = new Set([...pages.keys()].map(normalize));

    const unresolved = scanLinks(
      [...pages].filter(([pageUrl]) => HTML_OUTPUT.test(pageUrl)),
      // The emitted URL set IS the resolution table here; assets are excused
      // because no asset tree exists to check them against (see SCOPE above).
      { resolves: (url) => url.startsWith('/assets/') || urls.has(url) },
    );

    return { pages, unresolved };
  });

  return building;
}

describe('default-page-links', () => {
  test('the default pages emit no link to a route the build never wrote', async () => {
    const { pages, unresolved } = await scanDefaults();

    // The defaults really did build: an empty build would pass vacuously.
    assert.ok(pages.has('/dashboard/account'), 'the account default is in the build');
    assert.ok(pages.has('/admin'), 'the admin default is in the build');
    assert.ok(pages.has('/test/translation'), 'the translation test default is in the build');

    // ZERO exceptions is the framework's acceptance state: a brand
    // inherits these pages, so a gap here would be one every brand must declare.
    const { offenders } = applyExceptions(unresolved, {});

    assert.deepStrictEqual(offenders, [], 'these links 404 in every brand build: fix the href or drop the link');
  });
});
