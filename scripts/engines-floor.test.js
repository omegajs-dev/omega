/**
 * engines-floor: the family's Node floor follows where the code runs. Code
 * inside Cloud Functions, and the monorepo root, carry the Functions floor, a
 * release of the config's default `node.runtime` (1st gen tops out below the
 * toolchain). Every other package carries the toolchain floor, the default
 * `node.toolchain`, which the root `.nvmrc` and README.md name too.
 *
 * The Functions side is the backend and every family package it carries, as a
 * runtime dependency or a vendored internal, and whatever those carry at runtime.
 *
 * Run: npm test -- scripts/engines-floor.test.js
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const fs = require('fs');
const path = require('path');
const { schemaDefaults } = require('@omega.js/config');
const { readmeDrift } = require('../packages/manager/test/lib/brand-template.js');

const ROOT_MANIFEST = path.join(__dirname, '..', 'package.json');
const ROOT_NVMRC = path.join(__dirname, '..', '.nvmrc');
const ROOT_README = path.join(__dirname, '..', 'README.md');
const PACKAGES_DIR = path.join(__dirname, '..', 'packages');
const TOOLCHAIN_FLOOR = '>=24';
const FUNCTIONS_FLOOR = '>=22.22';

// The major a floor starts at: 22 of `>=22.22`.
const floorMajor = (floor) => parseInt(floor.replace(/^>=/, ''), 10);

// Every workspace package's manifest, by its folder name.
function manifests() {
  const found = {};
  for (const name of fs.readdirSync(PACKAGES_DIR)) {
    const file = path.join(PACKAGES_DIR, name, 'package.json');
    if (fs.existsSync(file)) found[name] = JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  return found;
}

const familyNames = (deps) => Object.keys(deps || {}).filter((name) => name.startsWith('@omega.js/'));

// The backend, what it ships with (runtime or vendored), and their runtime closure.
function functionsSide(byFolder) {
  const byName = Object.fromEntries(Object.values(byFolder).map((manifest) => [manifest.name, manifest]));
  const backend = byName['@omega.js/backend'];
  const side = new Set(['@omega.js/backend', ...familyNames(backend.dependencies), ...familyNames(backend.devDependencies)]);
  for (const name of side) {
    for (const dep of familyNames(byName[name].dependencies)) side.add(dep);
  }
  return side;
}

describe('engines-floor', () => {
  test('the two floors are releases of the config\'s default Node versions, and the root .nvmrc is the toolchain', () => {
    const { toolchain, runtime } = schemaDefaults('backend').node;

    assert.deepStrictEqual({ toolchain: floorMajor(TOOLCHAIN_FLOOR), runtime: floorMajor(FUNCTIONS_FLOOR) }, { toolchain, runtime });
    assert.strictEqual(fs.readFileSync(ROOT_NVMRC, 'utf8').trim(), `v${toolchain}`);
  });

  test('README.md tells a new user to have the toolchain Node', () => {
    assert.deepStrictEqual(readmeDrift(fs.readFileSync(ROOT_README, 'utf8')), []);
  });

  test(`Functions-side packages and the root declare ${FUNCTIONS_FLOOR}; every other package declares ${TOOLCHAIN_FLOOR}`, () => {
    const byFolder = manifests();
    const side = functionsSide(byFolder);
    const root = JSON.parse(fs.readFileSync(ROOT_MANIFEST, 'utf8'));

    const wrong = [{ name: '<root>', want: FUNCTIONS_FLOOR, has: (root.engines || {}).node }]
      .concat(Object.values(byFolder).map((manifest) => ({ name: manifest.name, want: side.has(manifest.name) ? FUNCTIONS_FLOOR : TOOLCHAIN_FLOOR, has: (manifest.engines || {}).node })))
      .filter(({ want, has }) => want !== has)
      .map(({ name, want, has }) => `${name}: engines.node is ${has}, wants ${want}`);

    assert.deepStrictEqual(wrong, [], wrong.join('\n'));
  });
});
