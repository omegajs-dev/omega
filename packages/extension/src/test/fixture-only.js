/**
 * fixtureOnly: the `skip` option of a framework case that asserts what only the
 * bundled fixture extension has (its popup text, its message handler), devkit's
 * helper bound to FIXTURE_PROJECT:
 *
 *   test('the fixture popup', { skip: fixtureOnly() }, async () => { ... });
 */

const { fixtureOnly: fixtureOnlyOf } = require('@omega.js/devkit/test/fixture-only');
const { FIXTURE_PROJECT } = require('./runners/boot-app.js');

/**
 * @param {object} [options]
 * @param {object} [options.env] - The environment naming the run's facts (default: process.env).
 * @returns {false|string} False when the run boots the bundled fixture extension, else why the case skips.
 */
function fixtureOnly({ env = process.env } = {}) {
  return fixtureOnlyOf(FIXTURE_PROJECT, { env });
}

module.exports = { fixtureOnly };
