/**
 * The checkout discount modules as one loadModule entry, and the stubs it loads
 * over: the REAL discount module and the REAL state module it mutates, with
 * wonderful-fetch answering through `globalThis.__wonderfulFetch`, which each
 * suite sets to model the server.
 */
const path = require('node:path');
const { CORE_DIR } = require('./web-target.js');
const { entryModule } = require('./entry-module.js');

const MODULES_DIR = path.join(CORE_DIR, 'js', 'pages', 'payment', 'checkout', 'modules');

// One entry exporting both seams, so the discount module and the state it
// mutates stay the same instance (a separate bundle each would hand the test a
// second, unrelated `state`).
const DISCOUNT_ENTRY = entryModule(MODULES_DIR, [
  `export { applyDiscountCode } from './discount.js';`,
  `export { state, buildBindingsState } from './state.js';`,
].join('\n'));

const DISCOUNT_STUBS = { 'wonderful-fetch': 'export default (...args) => globalThis.__wonderfulFetch(...args);' };

module.exports = { DISCOUNT_ENTRY, DISCOUNT_STUBS };
