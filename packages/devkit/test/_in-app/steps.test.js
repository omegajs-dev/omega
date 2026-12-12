// Fixture: a flow whose second step passes in the app and fails its Node check, beside a case of no flow.

const assert = require('node:assert/strict');
const { createInApp } = require('../../src/test/in-app.js');
const { vmDriver } = require('./vm-driver.js');

const inApp = createInApp({ app: vmDriver() });

inApp('app', ({ test, steps }) => {
  const step = steps();
  test('opens the cart', step(() => 1), (value) => assert.equal(value, 1));
  test('pays', step(() => 3), (value) => assert.equal(value, 2));
  test('sends the receipt', step(() => 'sent'), (value) => assert.equal(value, 'sent'));
  test('stands alone', () => 4, (value) => assert.equal(value, 4));
});
