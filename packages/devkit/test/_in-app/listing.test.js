// Fixture: two inApp calls whose listings runner/in-app/door.test.js reads back.

const assert = require('node:assert/strict');
const { createInApp } = require('../../src/test/in-app.js');
const { vmDriver } = require('./vm-driver.js');

const inApp = createInApp({ app: vmDriver() });

inApp('app', { view: 'popup' }, ({ test }) => {
  test('first', () => 1, (value) => assert.equal(value, 1));
  test('second', () => {});
  test('third', () => 'three', (value) => assert.equal(value, 'three'));
});

inApp('app', ({ test }) => {
  test('fourth', () => 4, (value) => assert.equal(value, 4));
});
