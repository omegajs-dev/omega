// Fixture: a passing Node check, a failing one, and a value no check reads.

const assert = require('node:assert/strict');
const { createInApp } = require('../../src/test/in-app.js');
const { vmDriver } = require('./vm-driver.js');

const inApp = createInApp({ app: vmDriver() });

inApp('app', ({ test, omega }) => {
  test('reads the helper', () => omega.answer, (value) => assert.equal(value, 42));
  test('sums wrong', () => 3, (value) => assert.equal(value, 2));
  test('returns unchecked', () => 'stray');
});
