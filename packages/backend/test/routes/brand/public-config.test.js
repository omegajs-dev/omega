/**
 * Test: the public `/brand` payload carries the repo block as the brand
 * declares it, `{ provider, owner }`, read off a real brand config on disk
 * through the real loader. No request is made: the payload builder is the
 * route's own export, called directly.
 */
const path = require('path');
const jetpack = require('fs-jetpack');

const { buildPublicConfig } = require('../../../dist/omega/routes/brand/public-config.js');
const { loadConfig } = require('../../helpers/_shared-config.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/backend/test');

function brandConfig() {
  const root = mkTmp('brand-public-config-');

  jetpack.write(path.join(root, 'config', 'omega.json5'), `{
    brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' },
    repo: { provider: 'github', owner: 'Acme' },
    targets: { backend: { type: 'backend' } },
  }`);

  try {
    return loadConfig(root, 'backend', { record: false }).config;
  } finally {
    jetpack.remove(root);
  }
}

describe('GET /brand: the public payload', () => {
  test('the-payload-repo-is-provider-and-owner', async () => {
    assert.deepStrictEqual(buildPublicConfig(brandConfig()).repo, { provider: 'github', owner: 'Acme' });
  });
});
