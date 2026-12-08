/**
 * The doors, for `scripts/convert-suites.js`: every door specifier, which door
 * a converted suite imports, and which later stage brings the door a key or a
 * context helper waits on.
 */
const fs = require('node:fs');
const path = require('node:path');

const FRAMEWORKS = ['web', 'backend', 'desktop', 'extension'];
const DEVKIT_DOOR = '@omega.js/devkit/test';
const doorOf = (framework) => `@omega.js/${framework}/test`;
const FRAMEWORK_DOORS = FRAMEWORKS.map(doorOf);
// Every door a suite takes its test words from, and devkit's own `expect` module.
const DOORS = [DEVKIT_DOOR, 'workkit-core/test', ...FRAMEWORK_DOORS];
const EXPECT_MODULES = [`${DEVKIT_DOOR}/expect`, `${DEVKIT_DOOR}/expect.js`];

// The stage whose door a key or a context helper waits on; `null` reads the file's framework.
const STAGE_NAMES = { 2: 'stage 2 (web)', 3: 'stage 3 (backend, emulator())', 4: 'stage 4 (desktop and extension, inApp)' };
const LATER_KEYS = { auth: 3, layer: null, view: 4, context: 4, secondLaunch: 4 };
const HELPERS = {
  http: 3, accounts: 3, firestore: 3, pubsub: 3, admin: 3, ctx: 3, rules: 3, config: 3, payments: 3,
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

/** The words naming the stage that brings the door `name` waits on. */
function stageFor(name, door, table) {
  const framework = door.match(/@omega\.js\/(\w+)\//)[1];
  return `a later stage, ${STAGE_NAMES[table[name] !== null ? table[name] : { backend: 3, web: 2 }[framework] || 4]}`;
}

module.exports = {
  doorFor, stageFor, LATER_KEYS, HELPERS, DOORS, FRAMEWORK_DOORS, EXPECT_MODULES,
};
