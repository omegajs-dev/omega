/**
 * `linkFixtureDeps({ project, framework, deps, warn })`: a bundled fixture's
 * framework deps are linked into its node_modules only where the require climb
 * from the fixture cannot reach them, and the answered undo removes exactly
 * what was linked.
 *
 * Run: npm test -- test/runner/fixture-links.test.js
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, test, writeTree } = require('@omega.js/devkit/test');

const { linkFixtureDeps } = require('@omega.js/devkit/test/fixture-links');

// Names no machine installs, so only the trees below can answer them.
const FRAMEWORK = '@omega-fixture-links/framework';
const DEP = 'omega-fixture-links-dep';

// A framework package of its own, with its dep installed beside it.
function frameworkTree() {
  const root = writeTree({
    'framework/package.json': `{ "name": "${FRAMEWORK}" }`,
    [`framework/node_modules/${DEP}/package.json`]: `{ "name": "${DEP}" }`,
  }, 'devkit-fixture-links-framework-');
  return path.join(root, 'framework');
}

// Each line `warn` was told, kept for the check.
function warnings() {
  const lines = [];
  const warn = (line) => lines.push(line);
  return { lines, warn };
}

describe('linkFixtureDeps', () => {
  test('a project inside a package whose climb reaches the deps gets no link', () => {
    const root = writeTree({
      'package/package.json': `{ "name": "${FRAMEWORK}" }`,
      [`package/node_modules/${FRAMEWORK}/package.json`]: `{ "name": "${FRAMEWORK}" }`,
      [`package/node_modules/${DEP}/package.json`]: `{ "name": "${DEP}" }`,
      'package/test/fixtures/app/package.json': '{ "name": "fixture-app" }',
    }, 'devkit-fixture-links-inside-');
    const project = path.join(root, 'package', 'test', 'fixtures', 'app');
    const { lines, warn } = warnings();

    const unlink = linkFixtureDeps({ project, framework: { name: FRAMEWORK, root: path.join(root, 'package') }, deps: [DEP], warn });

    assert.strictEqual(fs.existsSync(path.join(project, 'node_modules')), false);
    assert.deepStrictEqual(lines, []);
    unlink();
    assert.strictEqual(fs.existsSync(path.join(root, 'package', 'node_modules', DEP, 'package.json')), true);
  });

  test('a project outside any install gets each link, and the undo removes them and their folders', () => {
    const frameworkRoot = frameworkTree();
    const project = writeTree({ 'package.json': '{ "name": "fixture-app" }' }, 'devkit-fixture-links-outside-');
    const { lines, warn } = warnings();

    const unlink = linkFixtureDeps({ project, framework: { name: FRAMEWORK, root: frameworkRoot }, deps: [DEP], warn });

    const linked = {
      framework: fs.realpathSync(path.join(project, 'node_modules', FRAMEWORK)),
      dep: fs.realpathSync(path.join(project, 'node_modules', DEP)),
    };
    assert.strictEqual(linked.framework, fs.realpathSync(frameworkRoot));
    assert.strictEqual(linked.dep, fs.realpathSync(path.join(frameworkRoot, 'node_modules', DEP)));
    assert.deepStrictEqual(lines, []);
    unlink();
    assert.strictEqual(fs.existsSync(path.join(project, 'node_modules')), false);
    assert.strictEqual(fs.existsSync(path.join(frameworkRoot, 'node_modules', DEP, 'package.json')), true);
  });

  test('a framework the helper\'s own package names is linked for a project outside any install', () => {
    // The helper ships inside a framework: its own package must not answer the climb for the project.
    const devkitRoot = path.resolve(__dirname, '..', '..');
    const project = writeTree({ 'package.json': '{ "name": "fixture-app" }' }, 'devkit-fixture-links-self-');
    const { warn } = warnings();

    const unlink = linkFixtureDeps({ project, framework: { name: '@omega.js/devkit', root: devkitRoot }, deps: [], warn });

    assert.strictEqual(fs.realpathSync(path.join(project, 'node_modules', '@omega.js', 'devkit')), fs.realpathSync(devkitRoot));
    unlink();
  });

  test('the undo leaves what the project already held', () => {
    const frameworkRoot = frameworkTree();
    const project = writeTree({
      'package.json': '{ "name": "fixture-app" }',
      'node_modules/its-own/package.json': '{ "name": "its-own" }',
    }, 'devkit-fixture-links-own-');
    const { warn } = warnings();

    const unlink = linkFixtureDeps({ project, framework: { name: FRAMEWORK, root: frameworkRoot }, deps: [DEP], warn });
    unlink();

    assert.deepStrictEqual(fs.readdirSync(path.join(project, 'node_modules')), ['its-own']);
  });
});
