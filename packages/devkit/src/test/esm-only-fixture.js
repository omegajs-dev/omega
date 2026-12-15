/**
 * The ONE ESM-only dependency every OMEGA target proves its bundle lane against:
 * `fixtures/esm-only-package/`, whose NODE entry opens a require of its own with
 * `createRequire(import.meta.url)` and whose BROWSER entry touches no Node built-in,
 * chosen by export condition.
 *
 * It is INSTALLED into the project's `node_modules` rather than pointed at: that
 * resolves the same in this monorepo and in a consumer running a self-test off a
 * packaged dist (desktop and extension carry it through `omega.vendorAssets`).
 */
const path = require('path');
const jetpack = require('fs-jetpack');

// The name a consumer entry imports, and what the fixture's two entries say
// about themselves. Exported because a test asserting the bundled copy ran must
// compare against the ONE spelling, not a retyped twin.
const FIXTURE_NAME = 'esm-only-fixture';
const FIXTURE_DIR = path.join(__dirname, 'fixtures', 'esm-only-package');
const NODE_MARKER = 'ESM_ONLY_FIXTURE_NODE';
const BROWSER_MARKER = 'ESM_ONLY_FIXTURE_BROWSER';

/**
 * Install the fixture into a project, the way npm installs a dependency.
 * @param {string} projectRoot - the project that will import it
 * @returns {string} where it landed (`<projectRoot>/node_modules/esm-only-fixture`)
 * @throws {Error} when the fixture is not where this module ships it: in a
 *   packaged framework that means the vendor step did not carry it, and a test
 *   that silently skipped the dependency would prove nothing
 */
function installEsmOnlyFixture(projectRoot) {
  if (!jetpack.exists(FIXTURE_DIR)) {
    throw new Error(`[devkit test] the ESM-only fixture is missing from ${FIXTURE_DIR}. A framework running this off its packaged dist needs the omega.vendorAssets entry that carries it`);
  }

  const destination = path.join(projectRoot, 'node_modules', FIXTURE_NAME);
  jetpack.copy(FIXTURE_DIR, destination, { overwrite: true });

  return destination;
}

module.exports = { installEsmOnlyFixture, FIXTURE_NAME, FIXTURE_DIR, NODE_MARKER, BROWSER_MARKER };
