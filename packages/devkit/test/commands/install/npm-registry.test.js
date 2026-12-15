// Unit tests for src/npm-registry.js: registry reads over real HTTP against a
// registry on a loopback port, set the way npm itself is set.

const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, before, after, start, ownEnv, writeTree } = require('@omega.js/devkit/test');
const { packageUrl, getPackageManifest, getLatestVersion } = require('../../../src/npm-registry');
const { startRegistry } = require('@omega.js/devkit/test/loopback-registry');

let registry;

describe('npm-registry', () => {
  before(async () => {
    registry = await startRegistry({
      'left-pad': { latest: '9.9.9', versions: ['9.9.9'], manifest: { peerDependencies: { chalk: '^5.0.0' } } },
      '@omega.js/backend': { latest: '0.1.0', versions: ['0.1.0'] },
    });
  });
  after(() => registry.close());

  test('getPackageManifest returns the full latest manifest', async () => {
    const manifest = await getPackageManifest('left-pad', { env: registry.env });
    assert.strictEqual(manifest.version, '9.9.9');
    assert.deepStrictEqual(manifest.peerDependencies, { chalk: '^5.0.0' });
  });

  test('scoped package names keep the leading @ and encode the slash', async () => {
    const manifest = await getPackageManifest('@omega.js/backend', { env: registry.env });
    assert.strictEqual(manifest.name, '@omega.js/backend');
    assert.strictEqual(registry.requests.at(-1), '/@omega.js%2Fbackend/latest');
  });

  test('getLatestVersion returns the version string', async () => {
    assert.strictEqual(await getLatestVersion('left-pad', { env: registry.env }), '9.9.9');
  });

  test('unknown package (404) resolves null, never throws', async () => {
    assert.strictEqual(await getPackageManifest('no-such-package', { env: registry.env }), null);
    assert.strictEqual(await getLatestVersion('no-such-package', { env: registry.env }), null);
  });

  test('unreachable registry resolves null, never throws', async () => {
    // Port 1 is never listening: connection refused is the expected condition
    assert.strictEqual(await getPackageManifest('left-pad', { env: ownEnv({ npm_config_registry: 'http://127.0.0.1:1' }) }), null);
  });

  test('packageUrl: the public registry until npm is set to another, by either spelling of the variable', () => {
    const unset = { npm_config_registry: undefined, NPM_CONFIG_REGISTRY: undefined };

    assert.strictEqual(packageUrl('left-pad', { env: ownEnv(unset) }), 'https://registry.npmjs.org/left-pad');
    for (const name of Object.keys(unset)) {
      assert.strictEqual(packageUrl('left-pad', { env: ownEnv({ ...unset, [name]: 'http://127.0.0.1:1/' }) }), 'http://127.0.0.1:1/left-pad', name);
    }
  });

  test('a registry set in a project\'s .npmrc is the one read, by anything npm starts there', async () => {
    const read = `require(${JSON.stringify(path.resolve(__dirname, '..', '..', '..', 'src', 'npm-registry.js'))}).getLatestVersion('left-pad').then(console.log)`;
    const project = writeTree({
      'package.json': JSON.stringify({ name: 'fixture-project', private: true, scripts: { latest: 'node latest.js' } }),
      'latest.js': read,
      '.npmrc': `registry=${registry.url}/\n`,
    }, 'devkit-npmrc-');
    const env = ownEnv({ npm_config_registry: undefined, NPM_CONFIG_REGISTRY: undefined });

    // Awaited, never a sync run: the registry it reads is in this process
    const npm = start('npm', ['run', '--silent', 'latest'], { cwd: project, env });
    assert.strictEqual((await npm.done).status, 0, npm.output());
    assert.strictEqual(npm.stdout().trim(), '9.9.9');
  });
});
