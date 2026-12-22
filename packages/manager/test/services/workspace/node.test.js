/**
 * Workspace `node` ensure op: the brand root's two Node files carry the
 * config's `node.toolchain`, no target gets a file of its own, and a rerun
 * changes no byte. What the two files hold beyond that is devkit's node-pins suite.
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv } = require('@omega.js/devkit/test');
const path = require('node:path');
const jetpack = require('fs-jetpack');

const nodeOp = require('../../../src/services/workspace/ensure/node.js');
const { discoverTargets } = require('../../../src/lib/brand.js');

/** A brand with a web and a backend target, its toolchain set to a version no default names. */
function stageBrand() {
  const root = mkTmp('omega-workspace-node-');

  jetpack.write(path.join(root, 'config', 'omega.json5'), `{
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  node: { toolchain: 97 },
  targets: { web: { type: 'web' }, backend: { type: 'backend' } },
}
`);
  jetpack.write(path.join(root, 'package.json'), { name: 'fixture-brand', private: true, workspaces: ['targets/*'] });
  for (const type of ['web', 'backend']) {
    jetpack.write(path.join(root, 'targets', type, 'package.json'), { name: `fixture-${type}`, private: true, dependencies: { [`@omega.js/${type}`]: '*' } });
  }

  return root;
}

/** Every file under a folder with its text, by path. */
function contents(dir) {
  return Object.fromEntries(jetpack.find(dir, { matching: '**/*' }).sort().map((file) => [path.relative(dir, file), jetpack.read(file)]));
}

describe('workspace-node', () => {
  test('node op: the brand root gets both files, no target is touched, and a second run changes nothing', async () => {
    const root = stageBrand();
    const env = ownEnv();
    const targets = contents(path.join(root, 'targets'));
    const walk = () => nodeOp({ brandRoot: root, targets: discoverTargets(root), options: { env } });

    await walk();

    assert.strictEqual(jetpack.read(path.join(root, '.nvmrc')).trim(), 'v97');
    assert.deepStrictEqual(jetpack.read(path.join(root, 'package.json'), 'json').devEngines, { runtime: { name: 'node', version: '^97' } });
    assert.deepStrictEqual(contents(path.join(root, 'targets')), targets);

    const written = contents(root);
    await walk();

    assert.deepStrictEqual(contents(root), written);
  });
});
