// The two response checks on the door: assertSuccess() reads a response's
// success as truthy, assertError(status?) as falsy and, given a status, its
// status as that one. A failure names what was wanted and shows the response.

const assert = require('node:assert/strict');
const { describe, test, assertSuccess, assertError } = require('@omega.js/devkit/test');

const ok = { success: true, status: 200, data: { uid: 'u1' } };
const denied = { success: false, status: 401, error: 'Unauthorized' };
const broken = { success: false, status: 500, error: 'Internal error' };

describe('the response checks', () => {
  test('assertSuccess() takes a response whose success is truthy and refuses one whose success is falsy or none at all', () => {
    assertSuccess(ok);
    assert.throws(() => assertSuccess(denied), assert.AssertionError);
    assert.throws(() => assertSuccess(null), assert.AssertionError);
  });

  test('assertError() takes any failed response and refuses a successful one or none at all', () => {
    assertError(denied);
    assertError(broken);
    assert.throws(() => assertError(ok), assert.AssertionError);
    assert.throws(() => assertError(undefined), assert.AssertionError);
  });

  test('assertError(status) takes a failed response with that status only', () => {
    assertError(denied, 401);
    assert.throws(() => assertError(broken, 401), assert.AssertionError);
    assert.throws(() => assertError({ success: true, status: 401 }, 401), assert.AssertionError);
  });

  test('a failure names what was wanted and shows the response, under the message when one is given', () => {
    assert.throws(() => assertSuccess(denied), { message: /^expected response to be a success \(got: .*Unauthorized/ });
    assert.throws(() => assertError(broken, 401, 'a guest is refused'), {
      message: /^a guest is refused\nexpected response to be an error with status 401 \(got: .*status: 500/s,
    });
    assert.throws(() => assertError(ok, undefined, 'the call fails'), { message: /^the call fails\nexpected response to be an error \(got: / });
  });
});
