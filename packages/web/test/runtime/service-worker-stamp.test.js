/**
 * The service worker's `/build.js` import carries the build stamp: the same
 * `?cb=` value the page's head tag carries, baked into the worker bundle at
 * build time as `__OMEGA_BUILD_STAMP__`. That shared stamp is what lets the
 * edge cache `/build.js` for a year: no loader can ever ask for a stale copy.
 *
 * One real build (the `omega build` orchestration, not a fixture of half of
 * it) writes both the pages and `/service-worker.js`, so the two stamps come
 * out of the same process the way they do on a deploy. The built worker then
 * runs in a real page of the site, over the `/build.js` the same build wrote.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, before, mkTmp, ownEnv } = require('@omega.js/web/test');

const { buildSite } = require('../../dist/build.js');
const { workerPage } = require('../lib/service-worker.js');
const { CLIENT_ENTRY } = require('../lib/web-target.js');

const SITE = path.join(__dirname, '..', 'fixtures', 'contract-site');
const OUT = mkTmp('omega-worker-stamp-');

let pageStamp;
let source;
let buildJs;

/** The stamps on every `/build.js` the worker imports, once registered under `mount`. */
async function importedStamps(t, mount) {
  const { requests } = await workerPage(t, { source, buildJs, mount });

  return requests(`${mount}/build.js`).map(({ query }) => query);
}

describe('service-worker-stamp', () => {
  before(async () => {
    await buildSite({
      env: ownEnv({ OMEGA_ENVIRONMENT: 'development' }),
      consumerDir: SITE,
      siteData: JSON.parse(fs.readFileSync(path.join(SITE, 'site-data.json'), 'utf8')),
      outDir: OUT,
      clientEntry: CLIENT_ENTRY,
      skipPurge: true,
    });

    const html = fs.readFileSync(path.join(OUT, 'index.html'), 'utf8');
    const tag = html.match(/<script src="\/build\.js\?cb=([^"&]*)"><\/script>/);
    assert.ok(tag, 'the rendered page loads /build.js with a ?cb= stamp');
    pageStamp = tag[1];

    source = fs.readFileSync(path.join(OUT, 'service-worker.js'), 'utf8');
    buildJs = fs.readFileSync(path.join(OUT, 'build.js'), 'utf8');
  });

  test('the page and the worker carry the same non-empty build stamp', async (t) => {
    assert.match(pageStamp, /^\d+$/, 'the head stamp is the build timestamp');
    assert.deepStrictEqual(await importedStamps(t, ''), [{ cb: pageStamp }]);
  });

  test('under a mount, the stamped import still carries the prefix', async (t) => {
    assert.deepStrictEqual(await importedStamps(t, '/workkit'), [{ cb: pageStamp }]);
  });
});
