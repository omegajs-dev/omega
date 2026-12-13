// Fixture: a suite named .cjs calling inApp.

const assert = require('node:assert/strict');
const { createInApp } = require('../../src/test/in-app.js');
const { vmDriver } = require('./vm-driver.js');

const inApp = createInApp({ app: vmDriver() });

inApp('app', ({ test }) => {
  test('runs from a .cjs suite', () => 'cjs', (value) => assert.equal(value, 'cjs'));
});
