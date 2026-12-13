/**
 * The doors, for `scripts/convert-suites.js`: every door specifier, which door
 * a converted suite imports, the context helpers an app layer handed, and what
 * the backend door's `emulator()` answers.
 */
const fs = require('node:fs');
const path = require('node:path');

const FRAMEWORKS = ['web', 'backend', 'desktop', 'extension'];
const DEVKIT_DOOR = '@omega.js/devkit/test';
const doorOf = (framework) => `@omega.js/${framework}/test`;
const FRAMEWORK_DOORS = FRAMEWORKS.map(doorOf);
const BACKEND_DOOR = doorOf('backend');
// A brand root's door, for its own `test/e2e` and any custom target: a brand installs no devkit.
const MANAGER_DOOR = doorOf('manager');
// Every door a suite takes its test words from.
const DOORS = [DEVKIT_DOOR, 'workkit-core/test', MANAGER_DOOR, ...FRAMEWORK_DOORS];
// The old shape's `defineCases` module and devkit's own `expect`, by any path ending in its name: the door's, or a vendored copy.
const DEFINE_CASES = /(^|\/)define-cases(\.js)?$/;
const EXPECT_MODULE = /(^|\/)devkit\/test\/expect(\.js)?$/;

// What the backend door's `emulator()` answers, each once per file; a file on another door has none of them.
const EMULATOR = ['http', 'accounts', 'firestore', 'pubsub', 'admin', 'omega', 'ctx', 'rules', 'config', 'payments'];
// The context helpers an app layer handed; a suite whose layer does not hand one is left.
const HELPERS = ['omega', 'page', 'extension', 'projectRoot', 'appRoot', 'exits', 'frameworkDistRoot', 'distSnapshotBefore'];
const unhanded = (name, layer) => `reads ${name}, which the ${layer} layer does not hand`;

/**
 * The door a suite imports: its framework's when it lives in one or in a target of
 * one, the manager's elsewhere in a brand, else devkit's. The nearest manifest up the
 * tree that depends on one of them decides.
 * @param {string} file - The suite's absolute path.
 * @returns {string}
 */
function doorFor(file) {
  const found = [...file.split(path.sep).join('/').matchAll(new RegExp(`(?:^|/)packages/(${FRAMEWORKS.join('|')})/`, 'g'))];
  if (found.length > 0) return doorOf(found[found.length - 1][1]);
  for (let dir = path.dirname(file); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    const manifestFile = path.join(dir, 'package.json');
    if (!fs.existsSync(manifestFile)) continue;
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    if (String(manifest.name || '').startsWith('@omega.js/')) return DEVKIT_DOOR;
    const deps = { ...manifest.dependencies, ...manifest.devDependencies };
    const owned = FRAMEWORKS.filter((fw) => `@omega.js/${fw}` in deps);
    if (owned.length === 1) return doorOf(owned[0]);
    if ('@omega.js/manager' in deps) return MANAGER_DOOR;
  }
  return DEVKIT_DOOR;
}

/**
 * Why a file off the backend door is left when it names what only that door gives.
 * @param {string} what - The words naming it: `uses auth`, `reads http`.
 * @returns {string}
 */
const backendOnly = (what) => `${what}, which only the backend door (${BACKEND_DOOR}) gives, in a file not on that door`;

module.exports = {
  doorFor, backendOnly, unhanded, HELPERS, DOORS, FRAMEWORK_DOORS, EXPECT_MODULE, BACKEND_DOOR, EMULATOR, DEFINE_CASES,
};
