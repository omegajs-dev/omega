/**
 * Every case file the old runner still reads exports through `defineCases`: an unwrapped
 * spec loaded by `node --test <file>` registers nothing and reports a hollow
 * pass. The walk is the runner's own discovery over each tree a runner reads.
 */
const jetpack = require('fs-jetpack');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const { loadConfig, targetsOfType } = require('@omega.js/config');
const { findTestFiles } = require('../../src/test/discovery.js');
const { TARGET_TYPE_TWIN } = require('../../src/verbs.js');

const MONOREPO = path.join(__dirname, '..', '..', '..', '..');
const { ON_THE_KIT } = require(path.join(MONOREPO, 'scripts', 'on-the-kit.js'));

// The directories directly under `rel`, relative to the monorepo; `.`-prefixed ones are scratch, as discovery reads them.
function dirsUnder(rel) {
  return (jetpack.list(path.join(MONOREPO, rel)) || [])
    .filter((name) => !name.startsWith('.') && jetpack.exists(path.join(MONOREPO, rel, name)) === 'dir')
    .map((name) => `${rel}/${name}`);
}

// The target types whose framework is on the kit's runner.
const KIT_TYPES = TARGET_TYPE_TWIN.filter((row) => ON_THE_KIT.some((name) => row.framework === `@omega.js/${name}`)).map((row) => row.id);

// Each brand's targets of those types, by its own config.
function kitTargets(brand) {
  const { config } = loadConfig(path.join(MONOREPO, brand), undefined, { record: false });
  return KIT_TYPES.flatMap((type) => targetsOfType(config, type)).map((entry) => `${brand}/targets/${entry.name}/test`);
}

// The homes already on the kit's runner: their suites register through a door and export nothing.
const KIT_HOMES = [
  'scripts',
  ...ON_THE_KIT.flatMap((name) => [`packages/${name}/test`, `packages/${name}/src/defaults/test`]),
  ...dirsUnder('brands').flatMap(kitTargets),
];

// Every package's test/, in-source suites and scaffold test/ and every brand target's test/, past the homes on the kit's runner.
function caseRoots() {
  return [
    ...dirsUnder('packages').flatMap((pkg) => [`${pkg}/test`, `${pkg}/src/test/suites`, `${pkg}/src/defaults/test`]),
    ...dirsUnder('brands').flatMap((brand) => dirsUnder(`${brand}/targets`)).map((target) => `${target}/test`),
  ].filter((root) => !KIT_HOMES.includes(root));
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
