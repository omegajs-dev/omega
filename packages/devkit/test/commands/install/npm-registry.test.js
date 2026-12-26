// Unit tests for src/npm-registry.js: a package's address on the registry npm is set to,
// however npm was told.

const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, start, ownEnv, writeTree } = require('@omega.js/devkit/test');
const { packageUrl } = require('../../../src/npm-registry');

const REGISTRY = 'http://127.0.0.1:1';
const UNSET = { npm_config_registry: undefined, NPM_CONFIG_REGISTRY: undefined };

describe('npm-registry', () => {
  test('packageUrl: the public registry until npm is set to another, by either spelling of the variable', () => {
    assert.strictEqual(packageUrl('left-pad', { env: ownEnv(UNSET) }), 'https://registry.npmjs.org/left-pad');
    for (const name of Object.keys(UNSET)) {
      assert.strictEqual(packageUrl('left-pad', { env: ownEnv({ ...UNSET, [name]: `${REGISTRY}/` }) }), `${REGISTRY}/left-pad`, name);
    }
  });

  test('scoped package names keep the leading @ and encode the slash', () => {
    assert.strictEqual(packageUrl('@omega.js/backend', { env: ownEnv({ ...UNSET, npm_config_registry: REGISTRY }) }), `${REGISTRY}/@omega.js%2Fbackend`);
  });

  test('a registry set in a project\'s .npmrc is the one read, by anything npm starts there', async () => {
    const source = JSON.stringify(path.resolve(__dirname, '..', '..', '..', 'src', 'npm-registry.js'));
    const project = writeTree({
      'package.json': JSON.stringify({ name: 'fixture-project', private: true, scripts: { address: 'node address.js' } }),
      'address.js': `console.log(require(${source}).packageUrl('left-pad'));`,
      '.npmrc': `registry=${REGISTRY}/\n`,
    }, 'devkit-npmrc-');

    const npm = start('npm', ['run', '--silent', 'address'], { cwd: project, env: ownEnv(UNSET) });
    assert.strictEqual((await npm.done).status, 0, npm.output());
    assert.strictEqual(npm.stdout().trim(), `${REGISTRY}/left-pad`);
  });
});
