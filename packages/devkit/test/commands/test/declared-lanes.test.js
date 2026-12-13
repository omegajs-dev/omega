/**
 * `declaredLanes(manifest)`: a framework manifest's `omega.testLanes` as a
 * fresh array, none declared as an empty one, and a malformed declaration as
 * a throw naming the bad value.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const { declaredLanes } = require('@omega.js/devkit/test/declared-lanes');

describe('declaredLanes', () => {
  test('a declared list comes back as a copy the caller may change', () => {
    const manifest = { name: '@omega.js/backend', omega: { testLanes: ['stripe-live', 'unknown'] } };
    const lanes = declaredLanes(manifest);

    assert.deepStrictEqual(lanes, ['stripe-live', 'unknown']);
    lanes.push('extra');
    assert.deepStrictEqual(manifest.omega.testLanes, ['stripe-live', 'unknown']);
  });

  test('a manifest with no omega block or no testLanes declares none', () => {
    assert.deepStrictEqual(declaredLanes({ name: '@omega.js/web' }), []);
    assert.deepStrictEqual(declaredLanes({ name: '@omega.js/web', omega: {} }), []);
  });

  test('a testLanes that is not an array of strings throws naming the value', () => {
    assert.throws(() => declaredLanes({ name: '@omega.js/web', omega: { testLanes: 'stripe-live' } }), {
      message: '@omega.js/web omega.testLanes must be an array of lane names, got "stripe-live"',
    });
    assert.throws(() => declaredLanes({ name: '@omega.js/web', omega: { testLanes: ['ok', 3] } }), {
      message: '@omega.js/web omega.testLanes must be an array of lane names, got ["ok",3]',
    });
  });
});
