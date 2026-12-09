/**
 * The doors, for `scripts/convert-suites.js`: every door specifier, which door
 * a converted suite imports, which later stage brings the door a key or a
 * context helper waits on, and what the backend door's `emulator()` answers.
 */
const fs = require('node:fs');
const path = require('node:path');

const FRAMEWORKS = ['web', 'backend', 'desktop', 'extension'];
const DEVKIT_DOOR = '@omega.js/devkit/test';
const doorOf = (framework) => `@omega.js/${framework}/test`;
const FRAMEWORK_DOORS = FRAMEWORKS.map(doorOf);
const BACKEND_DOOR = doorOf('backend');
// Every door a suite takes its test words from.
const DOORS = [DEVKIT_DOOR, 'workkit-core/test', ...FRAMEWORK_DOORS];
// The old shape's `defineCases` module and devkit's own `expect`, by any path ending in its name: the door's, or a vendored copy.
const DEFINE_CASES = /(^|\/)define-cases(\.js)?$/;
const EXPECT_MODULE = /(^|\/)devkit\/test\/expect(\.js)?$/;

// What the backend door's `emulator()` answers, each once per file; a file on another door has none of them.
const EMULATOR = ['http', 'accounts', 'firestore', 'pubsub', 'admin', 'omega', 'ctx', 'rules', 'config', 'payments'];
// The stage whose door a key or a context helper waits on; `null` reads the file's framework.
const STAGE_NAMES = { 2: 'stage 2 (web)', 4: 'stage 4 (desktop and extension, inApp)' };
const LATER_KEYS = { layer: null, view: 4, context: 4, secondLaunch: 4 };
const HELPERS = {
  omega: null, page: 4, extension: 4, projectRoot: 4, appRoot: 4, exits: 4, frameworkDistRoot: 4, distSnapshotBefore: 4,
};

/** The door a suite imports: its framework's when it lives in one or in a brand target of one, else devkit's. */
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
    return owned.length === 1 ? doorOf(owned[0]) : DEVKIT_DOOR;
  }
  return DEVKIT_DOOR;
}

/**
 * The words naming the stage that brings the door `name` waits on.
 * @param {string} name - A key or a context helper of `table`.
 * @param {string} door - The file's door.
 * @param {object} table - `LATER_KEYS` or `HELPERS`.
 * @returns {string|null} The words; null when no stage brings that door to this file's framework.
 */
function stageFor(name, door, table) {
  const framework = door.match(/@omega\.js\/(\w+)\//)[1];
  const stage = table[name] !== null ? table[name] : { web: 2, backend: null, desktop: 4, extension: 4, devkit: 4 }[framework];
  return stage === null ? null : `a later stage, ${STAGE_NAMES[stage]}`;
}

/**
 * Why a file off the backend door is left when it names what only that door gives.
 * @param {string} what - The words naming it: `uses auth`, `reads http`.
 * @returns {string}
 */
const backendOnly = (what) => `${what}, which only the backend door (${BACKEND_DOOR}) gives, in a file not on that door`;

module.exports = {
  doorFor, stageFor, backendOnly, LATER_KEYS, HELPERS, DOORS, FRAMEWORK_DOORS, EXPECT_MODULE, BACKEND_DOOR, EMULATOR, DEFINE_CASES,
};
