/**
 * `targetOfType(brandRoot, type)`: the test lanes' one answer to which dir boots
 * for a target type. It runs inside the lane process, which keeps the real machine
 * home, so reading the brand's config must record no line in the machine registry.
 *
 * Run: npm test -- test/runner/target-of-type.test.js
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

// The machine home this file reads the registry in is a temp one, set once for the whole file.
require('@omega.js/devkit/test/temp-home');
const { targetOfType } = require('@omega.js/devkit/test/target-of-type');

// A brand whose one web target is named `site`, with its dir on disk.
function brandWithSiteTarget() {
  const root = mkTmp('devkit-target-of-type-');
  fs.mkdirSync(path.join(root, 'config'), { recursive: true });
  fs.writeFileSync(path.join(root, 'config', 'omega.json5'), `{
  brand: { id: 'target-of-type-fixture', name: 'Fixture Brand', url: 'https://fixture.test' },
  targets: { site: { type: 'web' } },
}
`);
  fs.mkdirSync(path.join(root, 'targets', 'site'), { recursive: true });
  return root;
}

describe('targetOfType', () => {
  test('answers the named target of a type and records no line in the machine registry', () => {
    const root = brandWithSiteTarget();

    assert.deepStrictEqual(targetOfType(root, 'web'), { name: 'site', dir: path.join(root, 'targets', 'site') });
    assert.strictEqual(fs.existsSync(path.join(process.env.OMEGA_HOME, 'brands.json')), false);
  });
});
