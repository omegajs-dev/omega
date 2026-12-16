/**
 * The check every payment transform's refusal case makes: a resource whose
 * product no `config.payment.products` entry matches fails permanently, naming
 * the resource and the product it named.
 * (Underscore-prefixed: the runner skips _ files in discovery.)
 */
const assert = require('node:assert/strict');

/**
 * Assert `transform` throws the unresolved-product failure.
 * @param {Function} transform - The call under test, run with no arguments.
 * @param {{ resourceId: string, named: string }} expected - The resource's id, and the product id it named (`'no product'` when it named none).
 */
function assertUnresolvedProduct(transform, { resourceId, named }) {
  assert.throws(transform, (e) => {
    assert.equal(e.permanent, true, `no retry can match a product the config does not hold, so it fails permanently: ${e.message}`);
    assert.equal(e.unresolvedProduct, true, `the failure says it is an unresolved product: ${e.message}`);
    assert.ok(e.message.includes(resourceId), `the failure names the resource ${resourceId}: ${e.message}`);
    assert.ok(e.message.includes(named), `the failure names what the resource named, ${named}: ${e.message}`);
    return true;
  });
}

module.exports = { assertUnresolvedProduct };
