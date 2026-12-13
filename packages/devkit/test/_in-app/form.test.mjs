// Fixture: an ES suite calling inApp.

import assert from 'node:assert/strict';
import { createInApp } from '../../src/test/in-app.js';
import { vmDriver } from './vm-driver.js';

const inApp = createInApp({ app: vmDriver() });

inApp('app', ({ test }) => {
  test('runs from an .mjs suite', () => 'mjs', (value) => assert.equal(value, 'mjs'));
});
