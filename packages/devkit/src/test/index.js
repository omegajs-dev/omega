/**
 * @omega.js/devkit/test: the monorepo's test door. It passes on everything
 * `workkit-core/test` exports (Node's case functions, the kit's `expect` and
 * helpers) and adds `steps` and the two response matchers, `toBeSuccess` and
 * `toBeError`, set on the kit's `expect` through `expect.extend`.
 *
 * Loading it applies the stdout guard (`stdout-guard.js`) first, so every suite
 * that loads the door keeps console strings and an inheriting child's stdout off
 * the runner's result pipe in its own process.
 */

require('./stdout-guard.js');

const kit = require('workkit-core/test');
const httpMatchers = require('./http-matchers.js');
const { steps } = require('./steps.js');

kit.expect.extend(httpMatchers);

module.exports = { ...kit, steps };
