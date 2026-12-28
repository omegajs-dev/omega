/**
 * bundle-id.js: the ONE reverse-DNS bundle-identifier policy.
 * It lived in the
 * manager, where only the certificates service could reach it, while the
 * desktop build derived its own `app.appId` from the brand URL host: one app,
 * signed under one id and registered under another. The policy is config's
 * now, so both readers compose the same identifier.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { deriveBundleIdPrefix, composeBundleId, brandBundleId } = require('../../src/index.js');

const PREFIX = { certificates: { providers: { apple: { bundleIdPrefix: 'com.acme' } } } };
const brandOf = (targets, certificates = {}) => ({ brand: { id: 'my-app' }, targets, ...certificates });

describe('bundle-id', () => {
  test('bundle-id: reverse-DNS derivation plus dash-to-dot composition', () => {
    assert.strictEqual(deriveBundleIdPrefix('https://itwcreativeworks.com'), 'com.itwcreativeworks');
    assert.strictEqual(deriveBundleIdPrefix('https://www.acme.io/some/path'), 'io.acme');
    assert.strictEqual(deriveBundleIdPrefix('https://playground.omegajs.dev'), 'dev.omegajs.playground');
    assert.strictEqual(deriveBundleIdPrefix('not a url'), null);

    assert.strictEqual(composeBundleId('com.itwcreativeworks', 'omega-playground'), 'com.itwcreativeworks.omega.playground');
    assert.strictEqual(composeBundleId('com.fixture', 'fixture-brand'), 'com.fixture.fixture.brand');
    // The id the desktop build composes for a company brand: the prefix
    // plus the brand id, every dash its own segment.
    assert.strictEqual(composeBundleId('com.itwcreativeworks', 'my-app'), 'com.itwcreativeworks.my.app');
  });

  // The type finds the desktop target, so the one named `app` counts as `desktop` does
  test('brandBundleId: a desktop app\'s declared id is the brand\'s, whatever its target is called, with a prefix and without one', () => {
    for (const name of ['desktop', 'app']) {
      const targets = { web: { type: 'web' }, [name]: { type: 'desktop', app: { appId: 'com.acme.oldapp' } } };

      assert.strictEqual(brandBundleId(brandOf(targets, PREFIX)), 'com.acme.oldapp', name);
      assert.strictEqual(brandBundleId(brandOf(targets)), 'com.acme.oldapp', name);
    }
  });

  test('brandBundleId: with an empty id, a null one or no desktop target it is the prefix and the brand id', () => {
    for (const targets of [
      { desktop: { type: 'desktop', app: { appId: '' } } },
      { desktop: { type: 'desktop', app: { appId: null } } },
      { desktop: { type: 'desktop' } },
      { web: { type: 'web' } },
    ]) {
      assert.strictEqual(brandBundleId(brandOf(targets, PREFIX)), 'com.acme.my.app', JSON.stringify(targets));
    }
  });

  test('brandBundleId: a brand with neither a declared id nor a prefix has none', () => {
    assert.strictEqual(brandBundleId(brandOf({ desktop: { type: 'desktop' } })), null);
  });
});
