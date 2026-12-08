/**
 * Every case file the old runner still reads exports through `defineCases`: an unwrapped
 * spec loaded by `node --test <file>` registers nothing and reports a hollow
 * pass. The walk is the runner's own discovery over each tree a runner reads.
 */
const jetpack = require('fs-jetpack');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const { findTestFiles } = require('../../src/test/discovery.js');

const MONOREPO = path.join(__dirname, '..', '..', '..', '..');

// The directories directly under `rel`, relative to the monorepo; `.`-prefixed ones are scratch, as discovery reads them.
function dirsUnder(rel) {
  return (jetpack.list(path.join(MONOREPO, rel)) || [])
    .filter((name) => !name.startsWith('.') && jetpack.exists(path.join(MONOREPO, rel, name)) === 'dir')
    .map((name) => `${rel}/${name}`);
}

// The homes already on the kit's runner: their suites register through the door and export nothing.
const ON_THE_KIT = [
  'scripts',
  ...['account', 'analytics', 'client', 'config', 'devkit', 'manager', 'mcp-router', 'monitoring', 'template-kit'].map((name) => `packages/${name}/test`),
];

// Every package's test/, in-source suites and scaffold test/ and every brand target's test/, past the homes on the kit's runner.
function caseRoots() {
  return [
    ...dirsUnder('packages').flatMap((pkg) => [`${pkg}/test`, `${pkg}/src/test/suites`, `${pkg}/src/defaults/test`]),
    ...dirsUnder('brands').flatMap((brand) => dirsUnder(`${brand}/targets`)).map((target) => `${target}/test`),
  ].filter((root) => !ON_THE_KIT.includes(root));
}

describe('case files: every one off the kit\'s runner exports through defineCases', () => {
  test('every case file of the packages, their scaffolds and the brands exports through defineCases, past the homes on the kit\'s runner', () => {
    const files = caseRoots().flatMap((root) => findTestFiles(path.join(MONOREPO, root)));
    const unwrapped = files
      .filter((file) => !/module\.exports\s*=\s*defineCases\(/.test(jetpack.read(file)))
      .map((file) => path.relative(MONOREPO, file));

    assert.strictEqual(files.length > 0, true, 'the guard must walk case files');
    assert.deepStrictEqual(unwrapped, [], `case files that report a hollow pass under \`node --test\`; wrap each as module.exports = defineCases({ ... }):\n${unwrapped.join('\n')}`);
  });
});
