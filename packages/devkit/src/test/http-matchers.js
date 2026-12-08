/**
 * The two response checks the door adds, plain functions on `node:assert/strict`:
 * a response is the `{ success, status, ... }` object a backend call answers. A
 * failure names what was wanted and shows the response, under the message when
 * one is given, always the last argument.
 *
 *   assertSuccess(res);
 *   assertError(res, 403, 'a guest is refused');
 */

const assert = require('node:assert/strict');
const { inspect } = require('node:util');

/**
 * Fail with what was wanted and the response, under `message` when given.
 * @param {string} wanted - What the check wanted.
 * @param {*} response - The response it got.
 * @param {string} [message] - The case's own message.
 */
function refuse(wanted, response, message) {
  const why = `expected ${wanted} (got: ${inspect(response)})`;
  assert.fail(message === undefined ? why : `${message}\n${why}`);
}

/**
 * The response answered with success.
 * @param {*} response - The response.
 * @param {string} [message] - What the check is for.
 */
function assertSuccess(response, message) {
  if (response != null && response.success) return;
  refuse('response to be a success', response, message);
}

/**
 * The response answered with a failure, with `status` when one is given.
 * @param {*} response - The response.
 * @param {number} [status] - The status the failure must carry.
 * @param {string} [message] - What the check is for.
 */
function assertError(response, status, message) {
  const failed = response != null && !response.success;
  if (failed && (status === undefined || response.status === status)) return;
  const wanted = status === undefined ? '' : ` with status ${status}`;
  refuse(`response to be an error${wanted}`, response, message);
}

module.exports = { assertSuccess, assertError };
