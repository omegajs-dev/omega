/**
 * Where the manager's readers of a brand's Firebase key look for it: the brand's
 * own `.omega/secrets/`, the place the cloud service saves it at.
 *
 * Proved where it is observable: the path the migrations service reads.
 *
 * Offline by construction: both brands are temp dirs and no client is ever
 * built, since the key is unreadable on purpose.
 */
const { describe, test, mkTmp } = require('@omega.js/devkit/test');
const assert = require('node:assert/strict');
const { join } = require('node:path');
const jetpack = require('fs-jetpack');

const { OPERATIONS } = require('../../src/config.js');
const migrations = require('../../src/services/migrations/index.js');

const BRAND_KEY = join('.omega', 'secrets', 'service-account.json');

const brandConfig = {
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  targets: { backend: { type: 'backend' } },
  cloud: { shared: false },
};

function stageBrand() {
  return mkTmp('omega-secrets-paths-');
}

function runMigrations(brandRoot) {
  return migrations.run({
    brandId: 'fixture-brand',
    brandRoot,
    brandConfig,
    operations: OPERATIONS.migrations,
    options: { migration: 'notifications' },
    serviceData: {},
  });
}

describe('secrets-paths', () => {
  test('secrets paths: the migrations service names the key\'s place when none is minted', async () => {
    const result = await runMigrations(stageBrand());

    assert.strictEqual(result.status, 'skipped');
    assert.ok(result.reason.includes(BRAND_KEY), `the skip reason names ${BRAND_KEY}: ${result.reason}`);
  });

  test('secrets paths: the migrations service reads the key from that place', async () => {
    const brandRoot = stageBrand();
    // Unreadable on purpose: the service gets past the exists() check and dies
    // naming the file it opened, which is the whole assertion.
    jetpack.write(join(brandRoot, BRAND_KEY), 'not json');

    await assert.rejects(runMigrations(brandRoot), (error) => {
      assert.ok(error.message.includes(join(brandRoot, BRAND_KEY)), error.message);
      return true;
    });
  });
});
