/**
 * package.json#exports is the backend's whole public surface: every door
 * resolves BY PACKAGE NAME to the file the map names, the door set is the one
 * the sibling frameworks spell, and a path the map does not name is refused.
 * Doors resolve only; the root door would boot the framework runtime.
 */
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const kit = require('workkit-core/test');
const { describe, test } = require('@omega.js/backend/test');

const PACKAGE_ROOT = fs.realpathSync(path.join(__dirname, '..', '..'));
const pkg = require(path.join(PACKAGE_ROOT, 'package.json'));

const DOORS = [
  '.',
  './cli',
  './config',
  './ensure-target',
  './lib/email-constants',
  './lib/mcp-utils',
  './migrate',
  './package.json',
  './test',
];

// '.' is the bare package name; every other door appends its subpath
function specifier(door) {
  return door === '.' ? pkg.name : `${pkg.name}${door.slice(1)}`;
}

describe('package.json#exports: every door resolves by package name', () => {
  test('the-map-opens-exactly-the-doors-the-siblings-spell', () => {
    assert.deepStrictEqual(Object.keys(pkg.exports || {}).sort(), DOORS);
  });

  for (const [door, entry] of Object.entries(pkg.exports || {})) {
    // A door that ships types is an object naming them beside its module.
    const target = entry.default ?? entry;
    test(`${door} resolves to ${target}`, () => {
      assert.strictEqual(require.resolve(specifier(door)), path.join(PACKAGE_ROOT, target));
    });
  }

  test('a-path-the-map-does-not-name-is-refused', () => {
    assert.throws(() => require.resolve(`${pkg.name}/dist/vendor/config/env.js`), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });
  });

  test('the-test-door-hands-consumers-the-kit-and-emulator', () => {
    const door = require(`${pkg.name}/test`);

    assert.strictEqual(door.describe, kit.describe, 'the case words are the kit\'s own');
    assert.strictEqual(door.test, kit.test);
    assert.strictEqual(typeof door.emulator, 'function', 'and the run\'s emulator helpers');
  });

  test('the-config-door-carries-the-deploy-workflows-serializeEnv', () => {
    assert.strictEqual(typeof require(`${pkg.name}/config`).serializeEnv, 'function');
  });
});
