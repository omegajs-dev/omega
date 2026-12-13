/**
 * Web's own suites run on a machine home of their own. A branded site's config
 * load records its brand in the machine registry, so a web suite that builds a
 * temp brand must land that line in its own home, never in the developer's
 * `~/.omega/brands.json`.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');
const { readRegistry } = require('../../dist/vendor/config/index.js');

const { loadSiteData } = require('../../dist/consumer.js');
const { webTarget } = require('../lib/web-target.js');

// The developer's registry: where the config package records with no OMEGA_HOME set.
const REAL_REGISTRY = path.join(os.homedir(), '.omega', 'brands.json');

/** The real registry's bytes, or null when there is none: read only, never written. */
function realRegistry() {
  return fs.existsSync(REAL_REGISTRY) ? fs.readFileSync(REAL_REGISTRY, 'utf8') : null;
}

describe('own home', () => {
  test('a branded site load records its brand in the run\'s own registry, never the real one', () => {
    const before = realRegistry();
    const target = webTarget({}, 'omega-web-own-home-', { brand: {} });
    const brandRoot = fs.realpathSync(path.join(target, '..', '..'));

    loadSiteData(target);

    assert.strictEqual(fs.realpathSync(readRegistry().fixture.root), brandRoot, 'the load recorded the brand');
    assert.strictEqual(realRegistry(), before, 'the developer\'s ~/.omega/brands.json is untouched');
  });
});
