/**
 * The one scratch extension target a build suite runs the real `omega test` in:
 * a package.json naming @omega.js/extension, linked in as a brand installs it,
 * the target's own `test/` files, and, when asked, the bundled fixture extension
 * built at `packaged/chrome/raw`. Beside it, the verb run there as its own process
 * group.
 */
const fs = require('node:fs');
const path = require('node:path');
const { writeLinkedTree, verbEnv, runTestVerb } = require('@omega.js/extension/test');

// The extension package, its verb's CLI file, and the bundled fixture extension as prepared.
const PACKAGE_ROOT = path.resolve(__dirname, '..', '..');
const CLI_RUN = path.join(PACKAGE_ROOT, 'dist', 'cli-run.js');
const FIXTURE_DIST = path.join(PACKAGE_ROOT, 'dist', 'test', 'fixtures', 'consumer-extension', 'dist');

/**
 * A fresh scratch extension target holding `files`, the fixture extension built
 * into it when `built` is set.
 * @param {object} files - `{ relativePath: content }` files of the target, its `test/` suites among them
 * @param {{built?: boolean}} [options] - Whether `packaged/chrome/raw` holds the fixture build
 * @returns {string} The target's folder, realpathed
 */
function extensionTarget(files, { built = false } = {}) {
  const dir = writeLinkedTree({
    'package.json': JSON.stringify({
      name: 'scratch-extension-target',
      private: true,
      devDependencies: { '@omega.js/extension': `file:${PACKAGE_ROOT}`, gulp: '^5.0.1' },
    }),
    ...files,
  }, 'omega-extension-target-', { '@omega.js/extension': PACKAGE_ROOT });
  if (built) fs.cpSync(FIXTURE_DIST, path.join(dir, 'packaged', 'chrome', 'raw'), { recursive: true });
  return dir;
}

/**
 * Run `omega test <args>` in `dir` to its end through runTestVerb, so a deadline
 * ends the verb and every Chrome it started, on verbEnv's env without colour.
 * @param {string} dir - The target
 * @param {string[]} args - The verb's arguments after `test`
 * @param {{env?: object, deadline: number}} options - Vars over verbEnv's, and the run's deadline
 * @returns {Promise<{status: number|null, pid: number, output: string, timedOut: boolean}>}
 */
function runVerb(dir, args, { env = {}, deadline }) {
  return runTestVerb(CLI_RUN, dir, args, { env: verbEnv({ NO_COLOR: '1', ...env }), deadline });
}

module.exports = { extensionTarget, runVerb, PACKAGE_ROOT, CLI_RUN };
