/**
 * tools/fresh-dist.js, which brings a `dist/` up to date before a test run begins, so none is
 * built in the middle of one: started as `client`'s `test` script starts it, in the package, and as
 * the root's `pretest` does, over every package. Each case has a monorepo of its own, whose
 * packages are built by the real `prepare`.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, run, ownEnv, describeRun, VERB_TIMEOUT, VERB_CASE_TIMEOUT } = require('@omega.js/devkit/test');
const { acquireWatchLock } = require('../../src/local.js');
const { ownMonorepo, changeTimes, PACKAGES } = require('../lib/_own-monorepo.js');

const NEW_CODE = 'module.exports = 2;\n';

/** Start the tool in `cwd` by its path from there, as an npm script does, to its end. */
function freshDist(cwd, tool) {
  return run(process.execPath, [tool], { cwd, env: ownEnv(['OMEGA_SKIP_FRESHNESS', 'OMEGA_FRESH_REEXEC']), timeout: VERB_TIMEOUT });
}

const inPackage = (dir) => freshDist(dir, '../devkit/tools/fresh-dist.js');
const atRoot = (root) => freshDist(root, 'packages/devkit/tools/fresh-dist.js');

const editSource = (dir) => fs.writeFileSync(path.join(dir, 'src', 'index.js'), NEW_CODE);
const builtCode = (dir) => fs.readFileSync(path.join(dir, 'dist', 'index.js'), 'utf8');

describe('fresh-dist', () => {
  test('a package that is up to date is not built, and nothing of it is written', { timeout: VERB_CASE_TIMEOUT }, () => {
    const { router, builds } = ownMonorepo();
    const before = changeTimes(router);

    const result = inPackage(router);

    assert.strictEqual(result.status, 0, describeRun(result));
    assert.deepStrictEqual(builds(), []);
    assert.deepStrictEqual(changeTimes(router), before);
  });

  test('a package behind its source is built once, and not by the call after it', { timeout: VERB_CASE_TIMEOUT }, () => {
    const { router, builds } = ownMonorepo();
    editSource(router);

    const results = [inPackage(router), inPackage(router)];

    for (const result of results) assert.strictEqual(result.status, 0, describeRun(result));
    assert.strictEqual(builtCode(router), NEW_CODE);
    assert.deepStrictEqual(builds(), [PACKAGES.router]);
  });

  test('a build that fails ends it with 1, and one line names the package', { timeout: VERB_CASE_TIMEOUT }, () => {
    const { router } = ownMonorepo();
    const manifestPath = path.join(router, 'package.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.preparePackage.hooks.after.push('node -e "process.exit(1)"');
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    editSource(router);

    const result = inPackage(router);

    assert.strictEqual(result.status, 1, describeRun(result));
    assert.match(result.stderr, /^omega: @omega\.js\/mcp-router .*fail/im);
  });

  test('while npm start runs a package behind its source is left to its watch: it ends with 1 and says who builds', { timeout: VERB_CASE_TIMEOUT }, () => {
    const { root, router, builds } = ownMonorepo();
    editSource(router);
    // A watch that runs, and builds nothing: this process
    acquireWatchLock(root);

    const result = inPackage(router);

    assert.strictEqual(result.status, 1, describeRun(result));
    assert.match(result.stderr, /the monorepo watch \(`npm start` in .+\) is running but has not landed that build yet/);
    assert.match(result.stderr, /^omega: no fresh dist for @omega\.js\/mcp-router /m);
    assert.deepStrictEqual(builds(), []);
  });

  test('at the root every package that is behind is built, one another uses ahead of it', { timeout: VERB_CASE_TIMEOUT }, () => {
    const { root, manager, router, builds } = ownMonorepo();
    for (const dir of [manager, router]) editSource(dir);

    const result = atRoot(root);

    assert.strictEqual(result.status, 0, describeRun(result));
    assert.deepStrictEqual(builds(), [PACKAGES.router, PACKAGES.manager]);
    assert.deepStrictEqual([manager, router].map(builtCode), [NEW_CODE, NEW_CODE]);
  });
});
