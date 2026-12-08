/**
 * package-docs tests: the top-level docs/ is the one home for docs.
 *
 * Hand-written docs live in `docs/<framework>/`. No package has a docs/
 * folder of its own except the manager, whose copy is generated, and no
 * tracked file points into a package docs/ folder. CHANGELOG.md is exempt.
 *
 * Run: node --test scripts/package-docs.test.js
 */
const assert = require('node:assert/strict');
const { describe, test, run, describeRun, trackedFiles } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const PACKAGE_DOCS = /^packages\/([^/]+)\/docs\//;
const RETIRED_PATH = /packages\/(backend|client|desktop|extension|web)\/docs([^a-zA-Z0-9_-]|$)/;

const git = (args) => run('git', args, { cwd: ROOT });

describe('package-docs', () => {
  test('no package but the manager has a docs/ folder on disk', () => {
    const folders = fs.readdirSync(path.join(ROOT, 'packages'))
      .filter((name) => name !== 'manager' && fs.existsSync(path.join(ROOT, 'packages', name, 'docs')));
    assert.deepStrictEqual(folders, [], 'a leftover generated docs/ from an old prepare: delete it (docs live in docs/<framework>/)');
  });

  test('no package but the manager tracks a docs/ folder', () => {
    const tracked = trackedFiles(ROOT, ['packages/*/docs/'], { untracked: false })
      .filter((file) => PACKAGE_DOCS.test(file) && file.match(PACKAGE_DOCS)[1] !== 'manager');
    assert.deepStrictEqual(tracked, [], 'these docs belong in docs/<framework>/');
  });

  test('no tracked file outside CHANGELOG.md names a package docs/ path', () => {
    const hits = git(['grep', '-nE', RETIRED_PATH.source, '--', '.', ':(exclude)CHANGELOG.md']);
    // git grep exits 1 when nothing matches, which is the passing case.
    assert.ok(hits.status === 0 || hits.status === 1, describeRun(hits));
    assert.deepStrictEqual(hits.stdout.split('\n').filter(Boolean), [], 'point these at docs/<framework>/');
  });
});
