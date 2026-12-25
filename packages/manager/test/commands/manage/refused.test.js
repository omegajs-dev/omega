/**
 * `isRefused`, the one place that tells a refusal from a request nobody answered:
 * a step takes the first for "not there", and stops on the second.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { isRefused } = require('../../../src/lib/refused.js');

describe('refused', () => {
  test('isRefused: a 4xx is an answer, but a rate limit, a fault of the server and no status at all are none', () => {
    for (const status of [400, 401, 403, 404, 409, 422]) assert.strictEqual(isRefused(status), true, `${status}`);
    for (const status of [429, 500, 502, 503, null, undefined]) assert.strictEqual(isRefused(status), false, `${status}`);
  });
});
