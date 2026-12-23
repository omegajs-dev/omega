/**
 * collectManifests: the manifests an install root holds, its own and each
 * workspace member's. Real folders and real links, since what a pattern reaches
 * through a link is the behavior.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, test, writeTree } = require('@omega.js/devkit/test');
const { collectManifests } = require('../../../src/workspaces.js');

/** A package.json's text. */
const manifest = (name) => JSON.stringify({ name });

/** Link `target`, a folder, at `<root>/<at>`. */
function link(root, at, target) {
  fs.mkdirSync(path.dirname(path.join(root, at)), { recursive: true });
  fs.symlinkSync(target, path.join(root, at), 'dir');
}

/** The members `collectManifests` lists for `workspaces`: each one's folder from the root, and its package's name. */
const membersOf = (root, workspaces) => collectManifests(root, { name: 'root', workspaces })
  .filter((entry) => !entry.root)
  .map(({ dir, pkg }) => [path.relative(root, dir).split(path.sep).join('/'), pkg.name]);

describe('workspaces', () => {
  test('a package that holds a link back to itself is listed once, the link never followed', () => {
    const root = writeTree({ 'packages/a/package.json': manifest('a'), 'packages/b/package.json': manifest('b') }, 'devkit-workspaces-');
    link(root, 'packages/a/node_modules/@acme/a', path.join(root, 'packages', 'a'));

    assert.deepStrictEqual(membersOf(root, ['packages/*']), [['packages/a', 'a'], ['packages/b', 'b']]);
  });

  test('a member folder that is a link is listed, with a trailing slash on the pattern or without', () => {
    const checkout = writeTree({ 'package.json': manifest('linked') }, 'devkit-workspaces-checkout-');
    const root = writeTree({ 'targets/own/package.json': manifest('own') }, 'devkit-workspaces-');
    link(root, 'targets/linked', checkout);

    for (const pattern of ['targets/*', 'targets/*/']) {
      assert.deepStrictEqual(membersOf(root, [pattern]), [['targets/linked', 'linked'], ['targets/own', 'own']], pattern);
    }
  });

  test('a manifest inside node_modules is no member, though the pattern reaches it', () => {
    const root = writeTree({ 'packages/a/package.json': manifest('a'), 'node_modules/dep/package.json': manifest('dep') }, 'devkit-workspaces-');

    assert.deepStrictEqual(membersOf(root, ['*/*']), [['packages/a', 'a']]);
  });

  test('the object form of `workspaces` lists what the array lists', () => {
    const root = writeTree({ 'targets/web/package.json': manifest('web') }, 'devkit-workspaces-');

    assert.deepStrictEqual(membersOf(root, { packages: ['targets/*'] }), [['targets/web', 'web']]);
  });
});
