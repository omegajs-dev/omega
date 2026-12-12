/**
 * `site.target`: WHICH target this build IS. A brand's websites share ONE backend,
 * so the CMS routes take a `target` naming a post's site and a page must know its
 * own target name (`site.targets` is the MAP of every declared target instead).
 *
 * The chain this pins, end to end: the resolved target name from the config
 * loader, the `site.target` build fact the engine publishes from it, and the
 * `OMEGA_BUILD_JSON.config.target` the build snapshot hands the client runtime
 * (which the admin post editor sends to the backend).
 *
 * Run: npm test -- test/site-target.test.js (from packages/web)
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/web/test');

const { loadSiteData } = require('../dist/consumer.js');
const { SITE_FACT_KEYS } = require('../dist/config-sections.js');
const { buildWith, readBuildJson, miniData } = require('./lib/build.js');

/** A brand monorepo on disk whose ONE web target is named `community`. */
function brandWithCommunityTarget() {
  const root = mkTmp('site-target-');

  fs.mkdirSync(path.join(root, 'config'), { recursive: true });
  fs.writeFileSync(path.join(root, 'config', 'omega.json5'), `{
    brand: { id: 'acme', name: 'Acme', url: 'https://acme.com' },
    targets: { community: { type: 'web' } },
  }`);
  fs.mkdirSync(path.join(root, 'targets', 'community'), { recursive: true });

  return path.join(root, 'targets', 'community');
}

/** The client config a built page hands the client runtime. */
async function configurationOf(siteData, name) {
  const pages = await buildWith(siteData, {}, name);
  const buildJson = readBuildJson(pages);
  assert.ok(buildJson, 'the build wrote the OMEGA_BUILD_JSON snapshot');

  return buildJson.config;
}

describe('site-target', () => {
  test('#887: the site data carries the RESOLVED target name, not a guess', () => {
    const siteData = loadSiteData(brandWithCommunityTarget());

    assert.deepStrictEqual(siteData.target, { name: 'community', type: 'web' }, 'the target folder names the target, so a second website is addressable');
  });

  test('#887: site.target is a build fact, beside the targets map', async () => {
    assert.ok(SITE_FACT_KEYS.includes('target'), 'the read census has to know the key, or a template read of it is refused');

    const config = await configurationOf({ ...miniData, target: { name: 'community', type: 'web' } }, 'site-target-bake');

    assert.strictEqual(config.target, 'community', 'the page hands the client its own target name, which is what the admin editor sends to the CMS routes');
  });

  test('#887: a build with no resolved target bakes null, never a guessed name', async () => {
    const config = await configurationOf({ ...miniData }, 'site-target-absent');

    assert.strictEqual(config.target, null, 'an unknown target is stated as unknown; the backend default rule then applies');
  });
});
