// Build-layer tests for the license stamp the bundle bake carries: the artifact's record
// of the verdict it was packaged under, changing no behavior. What must hold: the stamp
// rides OMEGA_BUILD_JSON itself, never the `config` blob the renderer hands
// @omega.js/client, and a non-production build is keyless with no network call.

const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/desktop/test');

const FRAMEWORK_ROOT = path.join(__dirname, '..', '..', '..');
const { resolveLicenseStamp } = require('../../../dist/vendor/devkit/license.js');

describe('license stamp: the verdict OMEGA_BUILD_JSON records', () => {
  const step = steps();

  test('the stamp rides the build blob, never the client config', step(() => {
    const { composeBuildJson, buildFacts } = require(path.join(FRAMEWORK_ROOT, 'dist', 'gulp', 'tasks', 'bundle.js'));

    const pkg = { version: '3.1.4' };
    const mode = { environment: 'production', build: true, publish: false };
    const buildJson = composeBuildJson({
      config: { brand: { id: 'paperloom' } },
      facts: buildFacts({ pkg, mode, dev: null }),
      pkg,
      mode,
      license: { status: 'licensed', payments: 'live', attribution: 'removed' },
    });

    assert.strictEqual(buildJson.license.status, 'licensed');
    assert.strictEqual(buildJson.license.attribution, 'removed');
    // The renderer merges `config` into what @omega.js/client sees: the
    // build's own facts (package, mode, license) stay outside it.
    assert.strictEqual(buildJson.config.license, undefined);
    assert.strictEqual(buildJson.config.brand.id, 'paperloom');
  }));

  test('a non-production build stamps keyless and asks the network nothing', step(async () => {
    let called = false;
    const transport = async () => { called = true; };

    const stamp = await resolveLicenseStamp({
      config: { brand: { id: 'paperloom' }, cloud: { config: { projectId: 'paperloom-prod' } } },
      production: false,
      env: { OMEGA_LICENSE_KEY: 'a-real-looking-key' },
      transport,
    });

    assert.strictEqual(called, false);
    assert.strictEqual(stamp.status, 'keyless');
    assert.strictEqual(stamp.payments, 'gated');
    assert.strictEqual(stamp.attribution, 'shown');
  }));
});
