/**
 * Every internal link and picture the DEFAULT pages emit is there: a page the same
 * build wrote, or a picture the framework ships. A break here is the framework's own,
 * so no consumer could fix it. The bare fixture's only page is `/`, so every other URL
 * IS a framework default.
 *
 * The resolver is `src/link-resolver.js`, shared with the `omega test` check; this
 * file supplies its resolution table. A script, a stylesheet and a font are skipped:
 * the fixture build injects a synthetic manifest, so their addresses prove nothing.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');

const { buildSite, BARE } = require('../../lib/build.js');
const { CORE_DIR } = require('../../lib/web-target.js');
const { scanLinks, applyExceptions, normalize, HTML_OUTPUT } = require('../../../dist/link-resolver.js');

const bareData = JSON.parse(fs.readFileSync(path.join(BARE, 'site-data.json'), 'utf8'));

// The pictures every build ships, by the address it serves them at; the bare brand has none of its own.
const PICTURES = new Set(fs.readdirSync(path.join(CORE_DIR, 'images'), { recursive: true })
  .map((name) => `/assets/images/core/${name.split(path.sep).join('/')}`));

/** Whether the fixture build serves an address, given the URLs it wrote. */
function served(url, urls) {
  if (url.startsWith('/assets/images/')) return PICTURES.has(url);
  return url.startsWith('/assets/') || urls.has(url);
}

let building = null;

/** The bare fixture's default pages, scanned once. */
function scanDefaults() {
  building ||= buildSite(BARE, bareData, {}, 'default-page-links').then((pages) => {
    const urls = new Set([...pages.keys()].map(normalize));

    const unresolved = scanLinks(
      [...pages].filter(([pageUrl]) => HTML_OUTPUT.test(pageUrl)),
      { resolves: (url) => served(url, urls) },
    );

    return { pages, unresolved };
  });

  return building;
}

describe('default-page-links', () => {
  test('the default pages emit no link to a route the build never wrote, and no picture that is not shipped', async () => {
    const { pages, unresolved } = await scanDefaults();

    // The defaults really did build: an empty build would pass vacuously.
    assert.ok(pages.has('/dashboard/account'), 'the account default is in the build');
    assert.ok(pages.has('/admin'), 'the admin default is in the build');
    assert.ok(pages.has('/test/translation'), 'the translation test default is in the build');
    assert.ok(pages.get('/about').includes('@src /assets/images/core/'), 'a default page shows a late picture of the framework');

    // ZERO exceptions is the framework's acceptance state: a brand
    // inherits these pages, so a gap here would be one every brand must declare.
    const { offenders } = applyExceptions(unresolved, {});

    assert.deepStrictEqual(offenders, [], 'these links 404 in every brand build: fix the href or drop the link');
  });
});
