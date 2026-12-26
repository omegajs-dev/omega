/**
 * engines-floor: the family has one Node floor, wherever its code runs. Every
 * package and the monorepo root carry it: a release of the config's default
 * `node.toolchain`, which is its default `node.runtime` too, and which the root
 * `.nvmrc` and README.md name.
 *
 * Run: npm test -- scripts/engines-floor.test.js
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const fs = require('fs');
const path = require('path');
const { schemaDefaults } = require('@omega.js/config');
const { readmeDrift } = require('../packages/manager/test/lib/brand-template.js');

const ROOT = path.join(__dirname, '..');
const PACKAGES_DIR = path.join(ROOT, 'packages');
const FLOOR = '>=24';

const readText = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), 'utf8');

// Every manifest the floor holds, by where it sits: the root's and each workspace package's.
function manifests() {
  const files = ['package.json', ...fs.readdirSync(PACKAGES_DIR).map((name) => path.join('packages', name, 'package.json'))];

  return files.filter((file) => fs.existsSync(path.join(ROOT, file))).map((file) => ({ file, engines: JSON.parse(readText(file)).engines || {} }));
}

describe('engines-floor', () => {
  test('the floor is a release of both default Node versions, and the root .nvmrc names it', () => {
    const { toolchain, runtime } = schemaDefaults('backend').node;

    assert.deepStrictEqual({ toolchain: `>=${toolchain}`, runtime: `>=${runtime}` }, { toolchain: FLOOR, runtime: FLOOR });
    assert.strictEqual(readText('.nvmrc').trim(), `v${toolchain}`);
  });

  test('README.md tells a new user to have the toolchain Node', () => {
    assert.deepStrictEqual(readmeDrift(readText('README.md')), []);
  });

  test(`every package and the root declare ${FLOOR}`, () => {
    const wrong = manifests().filter(({ engines }) => engines.node !== FLOOR).map(({ file, engines }) => `${file}: engines.node is ${engines.node}, wants ${FLOOR}`);

    assert.deepStrictEqual(wrong, [], wrong.join('\n'));
  });
});
