/**
 * fixtureOnly: the `skip` option of a framework case that asserts what only the
 * framework's bundled fixture has. A `--scope=framework` run on a real target
 * then skips the case, saying why, and never fails it. Each framework door binds
 * its own fixture; the run's facts name the booted root as `boot.projectRoot`:
 *
 *   test('the fixture popup says hello', { skip: fixtureOnly() }, async () => { ... });
 */

const path = require('node:path');
const { readRunFacts } = require('./run-facts.js');
const { isInside } = require('../typed-path.js');

/**
 * @param {string} fixture - The bundled fixture's folder.
 * @param {object} [env] - The environment naming the facts file (default process.env).
 * @returns {false|string} False when the root is the fixture or inside it, else why the case skips.
 */
function fixtureOnly(fixture, env = process.env) {
  const root = readRunFacts(env).boot.projectRoot;
  const resolved = root ? path.resolve(root) : null;
  if (resolved && isInside(fixture, resolved)) return false;
  return `asserts the bundled fixture ${fixture}, and this run boots ${resolved || 'nothing'}`;
}

module.exports = { fixtureOnly };
