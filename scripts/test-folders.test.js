/**
 * test-folders: each package's suites sit in folders named for what they test,
 * so `test/X/*` runs a subject and `test/X/Y/*` a part of it. The rule is
 * docs/shared/testing.md § Mirrored suite shape. Packages only: a brand target's
 * `test/` root holds its scaffolded README.md, `_init.js` and smoke suite.
 *
 * And every suite a run starts, the root's, each package's, brand's and brand
 * target's, loads an omega test door, directly or through a helper of its own,
 * since the door is what gives a suite file its own throwaway home.
 *
 * Run: npm test -- scripts/test-folders.test.js
 */
const assert = require('node:assert/strict');
const { describe, test, findSuites, writeTree } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const BAR = 15;
const FLAT_UNDER = 10;
// What a `test/` root holds beside the subjects: helpers, fixtures and any `_` folder.
const SUPPORT = /^(lib|fixtures|_[^/]*)\//;
// An omega test door: a package's by name, or a door file by path (its src, its dist or a vendored copy).
const DOOR = /^@omega\.js\/[a-z-]+\/test$|\/test\/index\.mjs$/;
// Each module a file loads by a literal: a require, an import() or an import.
const LOADS = /(?:\b(?:require|import)\s*\(\s*|\bfrom\s+|^\s*import\s+)['"]([^'"]+)['"]/gm;

/** `file`'s path from `folder`, with `/` between parts. */
function pathFrom(folder, file) {
  return path.relative(folder, file).split(path.sep).join('/');
}

/** Every folder under `<root>/packages` with a `test/` of its own, as absolute paths. */
function packagesWithTests(root) {
  return fs.readdirSync(path.join(root, 'packages'))
    .map((name) => path.join(root, 'packages', name))
    .filter((dir) => fs.existsSync(path.join(dir, 'test')));
}

/** Every file under a package's `test/`, by its path from there with `/` between parts, sorted. */
function testFiles(dir) {
  const test = path.join(dir, 'test');
  return fs.readdirSync(test, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => pathFrom(test, path.join(entry.parentPath, entry.name)))
    .filter((file) => !file.split('/').some((part) => part.startsWith('.') || part === 'node_modules'))
    .sort();
}

/** Each break of the rule under `<root>/packages`, one line naming the rule and the fix. */
function folderProblems(root) {
  const problems = [];
  for (const dir of packagesWithTests(root)) {
    const at = `packages/${path.basename(dir)}/test`;
    const suites = new Set(findSuites(dir).map((file) => pathFrom(path.join(dir, 'test'), file)));
    const flat = suites.size < FLAT_UNDER;
    const counts = new Map();
    for (const file of testFiles(dir)) {
      const folder = path.posix.dirname(file);
      if (SUPPORT.test(file)) {
        // The runner skips a `_` folder, so a suite found here sits in lib/ or fixtures/.
        if (suites.has(file)) problems.push(`${at}/${file}: a suite, and test/lib/ and test/fixtures/ hold none: move it into the folder named for its subject`);
      } else if (!suites.has(file)) {
        problems.push(`${at}/${file}: no suite, and only suites and folders of suites sit here: move it to the package's test/lib/ or test/fixtures/`);
      } else if (folder !== '.') {
        counts.set(folder, (counts.get(folder) || 0) + 1);
      } else if (!flat) {
        problems.push(`${at}/${file}: a package of ${FLAT_UNDER} suites or more keeps each in a folder named for its subject: move it into one`);
      }
    }
    for (const [folder, count] of counts) {
      if (count > BAR) problems.push(`${at}/${folder}/: ${count} suites of its own, over the bar of ${BAR}: split it into folders of smaller parts`);
    }
  }
  return problems;
}

/** The folders under `folder`, as absolute paths, none when it is missing. */
function foldersIn(folder) {
  if (!fs.existsSync(folder)) return [];
  return fs.readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => path.join(folder, entry.name));
}

/** The file a relative load names from `dir`, or null when none is on disk. */
function localFile(dir, spec) {
  try {
    return require.resolve(spec, { paths: [dir] });
  } catch (error) {
    // A dist file not built yet, or a path inside a fixture's text: no helper of the suite's own.
    if (error.code === 'MODULE_NOT_FOUND') return null;
    throw error;
  }
}

/** Whether `file` loads an omega test door, itself or through a file of its own it loads. */
function loadsDoor(file, seen = new Set()) {
  if (seen.has(file)) return false;
  seen.add(file);
  for (const [, spec] of fs.readFileSync(file, 'utf8').matchAll(LOADS)) {
    if (DOOR.test(spec)) return true;
    const local = spec.startsWith('.') ? localFile(path.dirname(file), spec) : null;
    if (local && loadsDoor(local, seen)) return true;
  }
  return false;
}

/** Each suite under `root` a run starts that loads no omega test door, one line naming it. */
function doorProblems(root) {
  const brands = foldersIn(path.join(root, 'brands'));
  const folders = [root, ...foldersIn(path.join(root, 'packages')), ...brands, ...brands.flatMap((brand) => foldersIn(path.join(brand, 'targets')))];
  const suites = new Set(folders.flatMap((folder) => findSuites(folder)));
  return [...suites].filter((file) => !loadsDoor(file)).sort()
    .map((file) => `${pathFrom(root, file)}: loads no omega test door, so it runs on the developer's own home: take describe and test from @omega.js/<package>/test`);
}

/** `count` suites under `packages/<name>/<folder>`, as writeTree takes them. */
function plantSuites(name, folder, count) {
  return Object.fromEntries(Array.from({ length: count }, (_, at) => [`packages/${name}/${folder}/case-${at}.test.js`, '']));
}

/** The problems of one planted tree. */
function problemsOf(files) {
  return folderProblems(writeTree(files, 'omega-test-folders-'));
}

describe('test-folders', () => {
  test('a suite loose at a package\'s test/ root fails, naming the folder rule', () => {
    const problems = problemsOf({ ...plantSuites('tool', 'test/pages', FLAT_UNDER), 'packages/tool/test/loose.test.js': '' });

    assert.strictEqual(problems.length, 1, problems.join('\n'));
    assert.match(problems[0], /^packages\/tool\/test\/loose\.test\.js: .*folder/);
  });

  test('a package under 10 suites stays flat, and one at 10 does not', () => {
    assert.deepStrictEqual(problemsOf(plantSuites('tool', 'test', FLAT_UNDER - 1)), []);
    assert.strictEqual(problemsOf(plantSuites('tool', 'test', FLAT_UNDER)).length, FLAT_UNDER);
  });

  test('a folder of 16 suites fails, naming the bar, and one of 15 passes', () => {
    assert.deepStrictEqual(problemsOf(plantSuites('tool', 'test/pages', BAR)), []);

    const problems = problemsOf({ ...plantSuites('tool', 'test/pages', BAR + 1), ...plantSuites('tool', 'test/pages/account', BAR) });
    assert.strictEqual(problems.length, 1, problems.join('\n'));
    assert.match(problems[0], /^packages\/tool\/test\/pages\/: 16 suites.*\b15\b/);
  });

  test('a file that is no suite fails in a subject folder and at the test/ root, naming test/lib/ and test/fixtures/', () => {
    const problems = problemsOf({
      ...plantSuites('tool', 'test/pages/account', 2),
      'packages/tool/test/pages/account/_harness.js': '',
      'packages/tool/test/pages/account/fixtures/person.json': '{}',
      'packages/tool/test/helpers.js': '',
      'packages/tool/test/lib/harness.js': '',
      'packages/tool/test/fixtures/person.json': '{}',
      'packages/tool/test/_in-app/listing.test.js': '',
    });

    assert.deepStrictEqual(problems.map((line) => line.split(':')[0]), [
      'packages/tool/test/helpers.js',
      'packages/tool/test/pages/account/_harness.js',
      'packages/tool/test/pages/account/fixtures/person.json',
    ]);
    for (const line of problems) assert.match(line, /test\/lib\/ or test\/fixtures\//);
  });

  test('a suite under test/lib/ or test/fixtures/ fails, naming the folder it moves to', () => {
    const problems = problemsOf({
      ...plantSuites('tool', 'test/pages', 2),
      'packages/tool/test/lib/harness.test.js': '',
      'packages/tool/test/fixtures/site/home.test.js': '',
    });

    assert.deepStrictEqual(problems.map((line) => line.split(':')[0]), [
      'packages/tool/test/fixtures/site/home.test.js',
      'packages/tool/test/lib/harness.test.js',
    ]);
    for (const line of problems) assert.match(line, /move it into the folder named for its subject/);
  });

  test('every package in the repo keeps the rule', () => {
    assert.deepStrictEqual(folderProblems(ROOT), []);
  });
});

describe('test doors', () => {
  test('a suite that takes its words from node:test or workkit-core/test and loads no omega test door fails, naming it', () => {
    const bare = "const { test } = require('node:test');\ntest('a case', () => {});\n";
    const problems = doorProblems(writeTree({
      'packages/tool/package.json': '{}',
      'packages/tool/test/pages/bare.test.js': bare,
      'packages/tool/test/pages/kit.test.mjs': "import { test } from 'workkit-core/test';\ntest('a case', () => {});\n",
      'packages/tool/test/pages/through-words.test.js': "const { test } = require('../lib/words.js');\ntest('a case', () => {});\n",
      'packages/tool/test/lib/words.js': "module.exports = require('node:test');\n",
      'packages/tool/test/pages/door.test.js': "const { test } = require('@omega.js/devkit/test');\ntest('a case', () => {});\n",
      'packages/tool/test/pages/esm-door.test.mjs': "import { test } from '@omega.js/web/test';\ntest('a case', () => {});\n",
      'packages/tool/test/pages/vendored-door.test.js': "const { test } = require('../../dist/vendor/devkit/test/index.mjs');\ntest('a case', () => {});\n",
      'packages/tool/test/pages/through-door.test.js': "const { test } = require('../lib/door.js');\ntest('a case', () => {});\n",
      'packages/tool/test/lib/door.js': "module.exports = require('@omega.js/devkit/test');\n",
      'scripts/guard.test.js': bare,
      'brands/acme/targets/api/package.json': '{}',
      'brands/acme/targets/api/test/routes.test.js': bare,
    }, 'omega-test-doors-'));

    assert.deepStrictEqual(problems.map((line) => line.split(':')[0]), [
      'brands/acme/targets/api/test/routes.test.js',
      'packages/tool/test/pages/bare.test.js',
      'packages/tool/test/pages/kit.test.mjs',
      'packages/tool/test/pages/through-words.test.js',
      'scripts/guard.test.js',
    ]);
    for (const line of problems) assert.match(line, /loads no omega test door/);
  });

  test('every suite in the repo loads an omega test door', () => {
    assert.deepStrictEqual(doorProblems(ROOT), []);
  });
});
