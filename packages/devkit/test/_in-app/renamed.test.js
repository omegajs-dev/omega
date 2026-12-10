// Fixture: a case registered only in the app realm, so the app's case 0 is not Node's.

const assert = require('node:assert/strict');
const { createInApp } = require('../../src/test/in-app.js');
const { vmDriver } = require('./vm-driver.js');

const inApp = createInApp({ app: vmDriver() });

inApp('app', ({ test }) => {
  if (typeof process === 'undefined') test('only in the app', () => {});
  test('everywhere', () => 2, (value) => assert.equal(value, 2));
});
