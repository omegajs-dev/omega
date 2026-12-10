/**
 * A door that wraps inApp in a function of its own, as a framework door might:
 * the frame calling inApp is then this file, never the suite.
 */

const { createInApp } = require('../../src/test/in-app.js');
const { vmDriver } = require('./vm-driver.js');

const inner = createInApp({ app: vmDriver() });

module.exports = { inApp: (...args) => inner(...args) };
