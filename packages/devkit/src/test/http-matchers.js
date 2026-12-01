/**
 * The two response matchers, in the kit's `expect.extend` form: a response is
 * the `{ success, status, ... }` object a backend call answers. The door adds
 * them to the kit's `expect`.
 *
 *   expect(res).toBeSuccess();
 *   expect(res).toBeError(403);
 */

const { inspect } = require('node:util');

/**
 * The response answered with success.
 * @param {*} actual - The response.
 * @returns {{ pass: boolean, message: () => string }}
 */
function toBeSuccess(actual) {
  const not = this.isNot ? 'not ' : '';
  return {
    pass: actual != null && Boolean(actual.success),
    message: () => `expected response ${not}to be a success (got: ${inspect(actual)})`,
  };
}

/**
 * The response answered with a failure, with `status` when one is given.
 * @param {*} actual - The response.
 * @param {number} [status] - The status the failure must carry.
 * @returns {{ pass: boolean, message: () => string }}
 */
function toBeError(actual, status) {
  const not = this.isNot ? 'not ' : '';
  const failed = actual != null && !actual.success;
  const statusOk = status === undefined || (failed && actual.status === status);
  const wanted = status === undefined ? '' : ` with status ${status}`;
  return {
    pass: failed && statusOk,
    message: () => `expected response ${not}to be an error${wanted} (got: ${inspect(actual)})`,
  };
}

module.exports = { toBeSuccess, toBeError };
