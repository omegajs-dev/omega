/**
 * Test: namingResource(), the one wrapper a provider library puts around a read
 * that can fail on what the provider sent, so the failure names the provider's
 * record and keeps the original error as its cause.
 *
 * Plain node: the wrapper and the registry rows it reads the name from.
 */
const namingResource = require('../../dist/omega/libraries/payment/naming-resource.js');
const registry = require('../../dist/omega/libraries/payment/providers/index.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

describe('namingResource()', () => {
  test('a read that answers comes back untouched', () => {
    const answer = { cadence: 'monthly' };

    assert.strictEqual(namingResource({ provider: 'stripe', resourceType: 'subscription', resourceId: 'sub_1' }, () => answer), answer);
  });

  for (const [provider, resourceType] of [['stripe', 'subscription'], ['chargebee', 'subscription'], ['paypal', 'plan']]) {
    test(`a ${provider} read that throws names the ${resourceType} by its registry name, the error kept as cause`, () => {
      const failure = new Error('Unknown billing unit "quarter"');
      const read = () => {
        throw failure;
      };

      assert.throws(
        () => namingResource({ provider, resourceType, resourceId: 'res_1' }, read),
        (e) => {
          assert.strictEqual(e.message, `${registry.paymentProvider(provider).name} ${resourceType} "res_1": Unknown billing unit "quarter"`);
          assert.strictEqual(e.cause, failure);
          return true;
        },
      );
    });
  }
});
