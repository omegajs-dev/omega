/**
 * portabilityBreaks(packageDir): the breaks a framework's shipped `test/` meets in a
 * consumer install. Each case writes its own scratch package and reads the lines it answers.
 *
 * Run: npm test -- test/package/suite-portability.test.js
 */
const assert = require('node:assert/strict');
const { describe, test, writeTree } = require('@omega.js/devkit/test');
const { portabilityBreaks } = require('@omega.js/devkit/test/suite-portability');

const MANIFEST = {
  name: '@omega.js/fixture',
  files: ['dist/', 'test/'],
  dependencies: { chalk: '^5.0.0' },
  peerDependencies: { gulp: '^4.0.0' },
  optionalDependencies: { automately: '^1.0.0' },
  devDependencies: { sharp: '^0.35.0' },
};

/**
 * A scratch package with a shipped `dist/`, an unshipped `src/`, and `files` beside them.
 * @param {Object<string, string>} files - Its suite files, by package-relative path
 * @param {object} [manifest] - Its package.json
 * @returns {string} Its root
 */
const fixturePackage = (files, manifest = MANIFEST) => writeTree({
  'package.json': JSON.stringify(manifest),
  'dist/index.js': '',
  'src/index.js': '',
  ...files,
}, 'omega-suite-portability-');

describe('portabilityBreaks', () => {
  test('a suite reaching only builtins, runtime dependencies, its own name, shipped paths and its own scratch has no break', () => {
    const root = fixturePackage({
      'test/helper.js': '',
      'test/a.test.js': [
        "const path = require('node:path');",
        "require('fs'); require('chalk'); require('gulp'); require('automately/lib'); require('@omega.js/fixture/test');",
        "require('../dist/index.js'); require('./helper'); require.resolve('../package.json');",
        'const name = "index";',
        'require(`../dist/${name}.js`);',
        "path.join(__dirname, '..', 'dist', 'made-by-prepare.js');",
        "path.join(__dirname, 'fixtures', 'made-here');",
        "path.resolve(__dirname, '..', '.temp', 'scratch');",
        "const missing = '../src/no-such-file.js';",
      ].join('\n'),
    });

    assert.deepStrictEqual(portabilityBreaks(root), []);
  });

  test('a files list without test/ or dist/ is a break', () => {
    const root = fixturePackage({ 'test/a.test.js': '' }, { ...MANIFEST, files: ['bin/'] });

    assert.deepStrictEqual(portabilityBreaks(root), [
      'package.json files does not list test/',
      'package.json files does not list dist/',
    ]);
  });

  test('a bare require of a package declared only for development is a break, its subpath too', () => {
    const root = fixturePackage({ 'test/a.test.js': "require('sharp');\nrequire('sharp/lib/index.js');\n" });

    assert.deepStrictEqual(portabilityBreaks(root), [
      "test/a.test.js:1 requires 'sharp', which is no builtin or runtime dependency",
      "test/a.test.js:2 requires 'sharp/lib/index.js', which is no builtin or runtime dependency",
    ]);
  });

  test('each form that loads a package declared only for development is a break in an .mjs and a .cjs suite', () => {
    for (const ext of ['mjs', 'cjs']) {
      for (const load of ["import sharp from 'sharp';", "import 'sharp';", "export { a } from 'sharp';", "await import('sharp');", "require('sharp');"]) {
        const root = fixturePackage({ [`test/a.test.${ext}`]: `${load}\n` });

        assert.deepStrictEqual(portabilityBreaks(root), [`test/a.test.${ext}:1 requires 'sharp', which is no builtin or runtime dependency`], load);
      }
    }
  });

  test('an import written over several lines is a break at its first', () => {
    const root = fixturePackage({ 'test/a.test.mjs': "import fs from 'node:fs';\n\nimport {\n  resize,\n  rotate,\n} from 'sharp';\n" });

    assert.deepStrictEqual(portabilityBreaks(root), ["test/a.test.mjs:3 requires 'sharp', which is no builtin or runtime dependency"]);
  });

  test('a regex literal holding an import is no load', () => {
    const root = fixturePackage({
      'test/a.test.mjs': [
        "assert.match(out, /import sharp from 'sharp\\/lib\\.js'/);",
        "assert.match(out, /import 'sharp'/);",
        'assert.match(out, /\\bimport\\b/);',
      ].join('\n'),
    });

    assert.deepStrictEqual(portabilityBreaks(root), []);
  });

  test('a relative require into an unshipped folder, one that resolves nowhere, and a template one out of an unshipped folder are breaks', () => {
    const root = fixturePackage({ 'test/build/a.test.js': "require('../../src/index.js');\nrequire('./missing');\nrequire(`../../src/${name}.js`);\n" });

    assert.deepStrictEqual(portabilityBreaks(root), [
      "test/build/a.test.js:1 requires '../../src/index.js', which the package does not ship",
      "test/build/a.test.js:2 requires './missing', which does not resolve",
      'test/build/a.test.js:3 requires `../../src/${name}.js` out of a folder the package does not ship',
      "test/build/a.test.js:1 names '../../src/index.js', and only dist/ ships",
      "test/build/a.test.js:3 names '../../src/${name}.js', and only dist/ ships",
    ]);
  });

  test('a __dirname path out of test/ to an unshipped place is a break, through a file constant and out of the package too', () => {
    const root = fixturePackage({
      'test/a.test.js': [
        "const ROOT = path.join(__dirname, '..');",
        "path.join(__dirname, '..', 'src', 'index.js');",
        "path.join(ROOT, 'src');",
        "path.join(__dirname, '..', '..', 'brands');",
      ].join('\n'),
    });

    assert.deepStrictEqual(portabilityBreaks(root), [
      'test/a.test.js:2 reads src/index.js, which the package does not ship',
      'test/a.test.js:3 reads src, which the package does not ship',
      'test/a.test.js:4 reads ../brands, which the package does not ship',
    ]);
  });

  test('a file-relative literal naming the source tree is a break, and a bare src/ one names some other tree', () => {
    const root = fixturePackage({ 'test/a.test.js': "const mine = '../src/index.js';\nconst theirs = 'src/index.js';\n" });

    assert.deepStrictEqual(portabilityBreaks(root), ["test/a.test.js:1 names '../src/index.js', and only dist/ ships"]);
  });

  test('a require, path or literal inside a comment or inside fixture source written as a string is no load', () => {
    const root = fixturePackage({
      'test/a.test.js': [
        "// require('sharp'); path.join(__dirname, '..', 'src');",
        "/* require('../src/index.js') */",
        `const one = "const x = require('sharp');";`,
        "const two = `const y = require('../src/index.js');\npath.join(__dirname, '..', 'src');\n`;",
        `const three = "'../src/index.js'";`,
      ].join('\n'),
    });

    assert.deepStrictEqual(portabilityBreaks(root), []);
  });

  test('a monorepo-only folder or file under test/ is left out, and read without the option', () => {
    const root = fixturePackage({ 'test/runner/a.test.js': "require('sharp');\n", 'test/only.test.js': "require('sharp');\n" });

    assert.deepStrictEqual(portabilityBreaks(root, { monorepoOnly: ['runner', 'only.test.js'] }), []);
    assert.deepStrictEqual(portabilityBreaks(root).sort(), [
      "test/only.test.js:1 requires 'sharp', which is no builtin or runtime dependency",
      "test/runner/a.test.js:1 requires 'sharp', which is no builtin or runtime dependency",
    ]);
  });
});
