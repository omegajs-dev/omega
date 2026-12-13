// Fixture: an app whose launch alone outlasts its case's own limit.

const assert = require('node:assert/strict');
const { createInApp } = require('../../src/test/in-app.js');
const { vmDriver } = require('./vm-driver.js');

const inApp = createInApp({ app: vmDriver({ launch: 1500 }) });

inApp('app', ({ test }) => {
  test('runs inside its own limit once the app is up', { timeout: 1000 }, () => 'ran', (value) => assert.equal(value, 'ran'));
});
