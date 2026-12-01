// The two response matchers on the door's expect: toBeSuccess() reads a
// response's success as truthy, toBeError(status?) as falsy and, given a
// status, its status as that one.

const { describe, test, expect } = require('@omega.js/devkit/test');

const ok = { success: true, status: 200, data: { uid: 'u1' } };
const denied = { success: false, status: 401, error: 'Unauthorized' };
const broken = { success: false, status: 500, error: 'Internal error' };

describe('the response matchers', () => {
  test('toBeSuccess() takes a response whose success is truthy and refuses one whose success is falsy', () => {
    expect(ok).toBeSuccess();
    expect(() => expect(denied).toBeSuccess()).toThrow();
  });

  test('toBeError() takes any failed response and refuses a successful one', () => {
    expect(denied).toBeError();
    expect(broken).toBeError();
    expect(() => expect(ok).toBeError()).toThrow();
  });

  test('toBeError(status) takes a failed response with that status only', () => {
    expect(denied).toBeError(401);
    expect(() => expect(broken).toBeError(401)).toThrow();
    expect(() => expect({ success: true, status: 401 }).toBeError(401)).toThrow();
  });

  test('under .not each one turns over', () => {
    expect(denied).not.toBeSuccess();
    expect(() => expect(ok).not.toBeSuccess()).toThrow();
    expect(ok).not.toBeError();
    expect(() => expect(denied).not.toBeError()).toThrow();
    expect(broken).not.toBeError(401);
    expect(() => expect(denied).not.toBeError(401)).toThrow();
  });
});
