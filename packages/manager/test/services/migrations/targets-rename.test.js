/**
 * The targets-rename migration, on a real brand folder: `apps/` becomes
 * `targets/` and the root `workspaces` glob follows it, once, and never by guess.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const { join } = require('node:path');
const jetpack = require('fs-jetpack');

const targetsRename = require('../../../src/services/migrations/ensure/targets-rename.js');
const { stageBrand } = require('../../lib/migrations-fixtures.js');

/**
 * A brand monorepo on disk: a root manifest with the given workspaces globs,
 * and target dirs under `apps/`, `targets/`, or both.
 */
function stageRenameBrand({ apps = null, targets = null, workspaces = ['apps/*'] } = {}) {
  const root = stageBrand();

  jetpack.write(join(root, 'package.json'), `${JSON.stringify({ name: 'fixture-brand', private: true, workspaces }, null, 2)}\n`);

  for (const [dir, names] of [['apps', apps], ['targets', targets]]) {
    for (const name of names || []) {
      jetpack.write(join(root, dir, name, 'package.json'), `${JSON.stringify({ name })}\n`);
    }
  }

  return root;
}

const readManifest = (root) => jetpack.read(join(root, 'package.json'), 'json');

const runRename = (root, options = {}) => targetsRename({ brandRoot: root, options });

describe('migrations-targets-rename', () => {
  test('targets-rename: the default run audits: the plan is reported, nothing moves', async () => {
    const root = stageRenameBrand({ apps: ['website', 'backend'] });
    const before = jetpack.read(join(root, 'package.json'));

    const result = await runRename(root);

    assert.strictEqual(result.output.targetsRename.audit, true);
    assert.strictEqual(result.output.targetsRename.folder, true);
    assert.strictEqual(result.output.targetsRename.workspaces, true);
    assert.deepStrictEqual(result.output.targetsRename.targets.sort(), ['backend', 'website']);

    assert.strictEqual(jetpack.exists(join(root, 'apps', 'website')), 'dir', 'the folder is untouched');
    assert.strictEqual(jetpack.exists(join(root, 'targets')), false, 'nothing is created');
    assert.strictEqual(jetpack.read(join(root, 'package.json')), before, 'the manifest is byte-identical');
  });

  test('targets-rename: --execute renames apps/ → targets/ once, contents and other globs intact', async () => {
    const root = stageRenameBrand({ apps: ['website', 'backend'], workspaces: ['apps/*', 'tools/*'] });

    const result = await runRename(root, { execute: true });

    assert.strictEqual(result.output.targetsRename.migrated, true);
    assert.strictEqual(jetpack.exists(join(root, 'apps')), false, 'apps/ is gone');
    assert.deepStrictEqual(jetpack.list(join(root, 'targets')).sort(), ['backend', 'website']);
    assert.strictEqual(jetpack.read(join(root, 'targets', 'website', 'package.json'), 'json').name, 'website', 'target contents travel with the folder');
    assert.deepStrictEqual(readManifest(root).workspaces, ['targets/*', 'tools/*'], 'the glob flips, every other entry survives');
  });

  test('targets-rename: idempotent: a migrated brand re-runs as a clean no-op', async () => {
    const root = stageRenameBrand({ apps: ['website'] });

    await runRename(root, { execute: true });
    const after = jetpack.read(join(root, 'package.json'));

    const again = await runRename(root, { execute: true });

    assert.deepStrictEqual(again.output.targetsRename, { migrated: false });
    assert.strictEqual(jetpack.read(join(root, 'package.json')), after, 'the manifest is untouched');
    assert.deepStrictEqual(jetpack.list(join(root, 'targets')), ['website']);
  });

  test('targets-rename: a brand born on targets/ is never touched', async () => {
    const root = stageRenameBrand({ targets: ['website'], workspaces: ['targets/*'] });

    const result = await runRename(root, { execute: true });

    assert.deepStrictEqual(result.output.targetsRename, { migrated: false });
    assert.deepStrictEqual(readManifest(root).workspaces, ['targets/*']);
  });

  test('targets-rename: a hand-renamed folder still heals the workspaces glob', async () => {
    const root = stageRenameBrand({ targets: ['website'], workspaces: ['apps/*'] });

    const audit = await runRename(root);
    assert.deepStrictEqual(audit.output.targetsRename, { audit: true, folder: false, workspaces: true, targets: [] });
    assert.deepStrictEqual(readManifest(root).workspaces, ['apps/*'], 'the audit writes nothing');

    const result = await runRename(root, { execute: true });

    assert.strictEqual(result.output.targetsRename.migrated, true);
    assert.deepStrictEqual(readManifest(root).workspaces, ['targets/*']);
  });

  test('targets-rename: BOTH folders fails loudly instead of guessing', async () => {
    const root = stageRenameBrand({ apps: ['website'], targets: ['website'] });

    await assert.rejects((() => runRename(root, { execute: true }))(), { message: /carries BOTH apps\/ and targets\// });

    assert.strictEqual(jetpack.exists(join(root, 'apps', 'website')), 'dir', 'nothing is moved');
    assert.deepStrictEqual(readManifest(root).workspaces, ['apps/*'], 'nothing is rewritten');
  });
});
