/**
 * gitignore-shape tests: one ignore pattern for the whole tree.
 *
 * A line the whole tree needs, or that more than one package needs, lives once
 * in the root .gitignore. A package's .gitignore holds only what is its own, so
 * a package line that repeats a root or sibling pattern is a second copy that
 * will drift, and fails here. What the repo needs ignored is asked of git itself.
 *
 * Run: npm test -- scripts/gitignore-shape.test.js
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, run, runOk, writeTree } = require('@omega.js/devkit/test');
const fs = require('fs');
const path = require('path');
const { CACHE_PATH } = require('../packages/backend/src/omega/libraries/email/disposable-domains.js');

const ROOT = path.join(__dirname, '..');
const PACKAGES_DIR = path.join(ROOT, 'packages');

// An ignore line with the anchoring slashes dropped, so `/.cache/`, `.cache/`
// and `.cache` compare as one pattern.
function barePattern(line) {
  return line.trim().replace(/^\//, '').replace(/\/$/, '');
}

// The pattern lines of a .gitignore, each as barePattern spells it.
function patterns(file) {
  return fs.readFileSync(file, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#') && !line.startsWith('!'))
    .map(barePattern);
}

function packageIgnores() {
  return fs.readdirSync(PACKAGES_DIR)
    .map((name) => ({ name, file: path.join(PACKAGES_DIR, name, '.gitignore') }))
    .filter(({ file }) => fs.existsSync(file));
}

/**
 * git's answer for `file` in a scratch repo holding a copy of the repo's ignore files:
 * 0 ignored, 1 not. The developer's global ignore file is left out.
 * @param {string} file - The path from the repo root
 * @param {string} [without] - A pattern, as patterns() spells it, taken out of every copy
 */
function ignoreStatus(file, without) {
  const ignores = [path.join(ROOT, '.gitignore'), ...packageIgnores().map((each) => each.file)];
  const dir = writeTree(Object.fromEntries(ignores.map((each) => [
    path.relative(ROOT, each),
    fs.readFileSync(each, 'utf8').split('\n').filter((line) => barePattern(line) !== without).join('\n'),
  ])), 'gitignore-shape-');
  runOk('git', ['init', '-q'], { cwd: dir });
  return run('git', ['-c', 'core.excludesFile=', 'check-ignore', '-q', file], { cwd: dir }).status;
}

describe('gitignore-shape', () => {
  test('patterns() treats anchored and unanchored spellings as one pattern', () => {
    const file = path.join(mkTmp('gitignore-shape-'), '.gitignore');
    fs.writeFileSync(file, '# note\n/.cache/\n.temp\n!keep.me\n\n*.log\n');
    assert.deepStrictEqual(patterns(file), ['.cache', '.temp', '*.log']);
  });

  test('no package .gitignore repeats a root pattern', () => {
    const root = new Set(patterns(path.join(ROOT, '.gitignore')));
    const repeats = packageIgnores().flatMap(({ name, file }) => patterns(file)
      .filter((pattern) => root.has(pattern))
      .map((pattern) => `packages/${name}/.gitignore: ${pattern}`));
    assert.deepStrictEqual(repeats, [], 'these lines already live in the root .gitignore');
  });

  test('no two package .gitignores share a pattern', () => {
    const owners = new Map();
    for (const { name, file } of packageIgnores()) {
      for (const pattern of patterns(file)) {
        owners.set(pattern, [...(owners.get(pattern) || []), name]);
      }
    }
    const shared = [...owners].filter(([, names]) => names.length > 1)
      .map(([pattern, names]) => `${pattern}: ${names.join(', ')}`);
    assert.deepStrictEqual(shared, [], 'a line more than one package needs lives in the root .gitignore');
  });

  test('every package build output is ignored, and a tracked fixture dist is not', () => {
    const ignored = (file) => run('git', ['check-ignore', '-q', '--no-index', file], { cwd: ROOT }).status === 0;
    for (const name of fs.readdirSync(PACKAGES_DIR)) {
      assert.ok(ignored(`packages/${name}/dist/index.js`), `packages/${name}/dist is ignored`);
    }
    assert.strictEqual(ignored('packages/extension/src/test/fixtures/consumer-extension/dist/new.js'), false);
  });

  test('the backend\'s disposable-domain cache is ignored, so a refresh never dirties the tree, and only by the .cache line', () => {
    const cache = path.relative(ROOT, CACHE_PATH);

    assert.strictEqual(ignoreStatus(cache), 0, `${cache} is ignored`);
    assert.strictEqual(ignoreStatus(cache, '.cache'), 1, 'with the .cache line gone, nothing ignores it');
  });

  test('only the manager ignores docs: it is the one package the docs lane writes into', () => {
    const docsLines = packageIgnores().flatMap(({ name, file }) => patterns(file)
      .filter((pattern) => pattern === 'docs' || pattern.startsWith('docs/'))
      .map((pattern) => `${name}: ${pattern}`));
    assert.deepStrictEqual(docsLines, ['manager: docs']);
  });
});
