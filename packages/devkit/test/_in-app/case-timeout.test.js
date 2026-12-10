// Fixture: a case whose own timeout is past its driver's, and whose app run outlasts the driver's.

const assert = require('node:assert/strict');
const { createInApp } = require('../../src/test/in-app.js');
const { vmDriver } = require('./vm-driver.js');

const inApp = createInApp({ app: vmDriver({ timeout: 100 }) });

inApp('app', ({ test }) => {
  test('waits past the driver limit', { timeout: 5000 }, async () => {
    await new Promise((resolve) => setTimeout(resolve, 400));
    return 'waited';
  }, (value) => assert.equal(value, 'waited'));
});
