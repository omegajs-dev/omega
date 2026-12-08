/**
 * @omega.js/devkit/test: the monorepo's test door. It passes on everything
 * `workkit-core/test` exports (Node's case functions and the kit's helpers; the
 * kit's door loads its own stdout guard) and adds `steps` and the two response
 * checks, `assertSuccess` and `assertError`. A suite takes `assert` from Node.
 */

const kit = require('workkit-core/test');
const { assertSuccess, assertError } = require('./http-matchers.js');
const { steps } = require('./steps.js');

module.exports = { ...kit, steps, assertSuccess, assertError };
