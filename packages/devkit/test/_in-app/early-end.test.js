// Fixture: a driver that ends after the first line, leaving two cases unreported.

const assert = require('node:assert/strict');
const { createInApp } = require('../../src/test/in-app.js');
const { vmDriver } = require('./vm-driver.js');

const inApp = createInApp({ app: vmDriver({ keep: 1 }) });

inApp('app', ({ test }) => {
  test('reported', () => 1, (value) => assert.equal(value, 1));
  test('cut off', () => 2, (value) => assert.equal(value, 2));
  test('cut off too', () => {});
});
