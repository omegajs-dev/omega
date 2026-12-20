/**
 * Test: `errorWithCode`, the one builder of an Error carrying a `code`: an HTTP
 * status a caller answers or reads, or a named code a caller matches on.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const { errorWithCode } = require('../../src/modules/error-with-code.js');

describe('errorWithCode', () => {
  test('an HTTP status rides the error as its code', () => {
    const error = errorWithCode('x', 400);

    assert.ok(error instanceof Error);
    assert.strictEqual(error.message, 'x');
    assert.strictEqual(error.code, 400);
  });

  test('a named code rides the error as given', () => {
    assert.strictEqual(errorWithCode('y', 'CONNECT_TRAP').code, 'CONNECT_TRAP');
  });
});
