/**
 * test-folders: each package's suites sit in folders named for what they test,
 * so `test/X/*` runs a subject and `test/X/Y/*` a part of it. The rule is
 * docs/shared/testing.md § Mirrored suite shape. Packages only: a brand target's
 * `test/` root holds its scaffolded README.md, `_init.js` and smoke suite.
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
