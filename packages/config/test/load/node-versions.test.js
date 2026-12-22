/**
 * nodeVersions(projectDir, type, { env }): the one reader of the `node` block.
 * `toolchain` is what every machine runs omega on, `runtime` what Google runs a
 * backend's functions on. Both cascade like any key and are never written into a
 * brand file.
 */
const assert = require('node:assert/strict');
const { describe, test, writeTree, mkTmp } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const { nodeVersions, loadConfig, missingDefaults, registryFile, schemaDefaults } = require('../../src/index.js');
const { ownHome } = require('../lib/_machine-home.js');

// A brand with a website and a backend target under a company on this machine.
// Each argument is the `node` text of that level's config, empty for a level that says nothing.
function brandFixture(name, { company = '', brand = '', website = '', backend = '', files = {} } = {}) {
  const root = writeTree({
    'parent/config/omega.json5': `{ brand: { id: 'acme-co', name: 'Acme Co', url: 'https://acme.test' }, company: { id: 'self' } }`,
    'parent/company/config/omega.json5': `{ ${company} }`,
    'brand/config/omega.json5': `{
  brand: { id: 'mini', name: 'MiniCo', url: 'https://mini.test' },
  company: { id: 'acme-co' },
  ${brand ? `${brand},` : ''}
  targets: { website: { type: 'web', ${website} }, backend: { type: 'backend', ${backend} } },
}
`,
    'brand/targets/website/package.json': '{}',
    'brand/targets/backend/package.json': '{}',
    ...files,
  }, `omega-config-node-${name}-`);

  const { env } = ownHome({
    home: path.join(root, 'home'),
    parent: { id: 'acme-co', root: path.join(root, 'parent'), name: 'Acme Co', url: 'https://acme.test' },
  });

  const brandRoot = path.join(root, 'brand');
  return { env, brandRoot, website: path.join(brandRoot, 'targets', 'website'), backend: path.join(brandRoot, 'targets', 'backend') };
}

/** What the root, the website and the backend of a fixture each resolve. */
const answers = ({ env, brandRoot, website, backend }) => ({
  root: nodeVersions(brandRoot, undefined, { env }),
  website: nodeVersions(website, 'web', { env }),
  backend: nodeVersions(backend, 'backend', { env }),
});

describe('node-versions', () => {
  test('a brand that says nothing: 24 everywhere, and a runtime of 22 on the backend alone', () => {
    assert.deepStrictEqual(answers(brandFixture('silent')), {
      root: { toolchain: 24 },
      website: { toolchain: 24 },
      backend: { toolchain: 24, runtime: 22 },
    });
  });

  test('a company toolchain reaches the brand and its targets, and the brand\'s own beats it', () => {
    const company = 'node: { toolchain: 26 }';

    assert.deepStrictEqual(answers(brandFixture('company', { company })), {
      root: { toolchain: 26 },
      website: { toolchain: 26 },
      backend: { toolchain: 26, runtime: 22 },
    });
    assert.deepStrictEqual(answers(brandFixture('brand', { company, brand: 'node: { toolchain: 25 }' })), {
      root: { toolchain: 25 },
      website: { toolchain: 25 },
      backend: { toolchain: 25, runtime: 22 },
    });
  });

  test('targets.backend.node.runtime beats the default and leaves the toolchain alone', () => {
    const { backend } = answers(brandFixture('runtime', { backend: 'node: { runtime: 24 }' }));

    assert.deepStrictEqual(backend, { toolchain: 24, runtime: 24 });
  });

  test('node.runtime is a backend key, and on a web target an undeclared one', () => {
    const runtime = 'node: { runtime: 22 }';
    const { env, website, backend } = brandFixture('web-runtime', { website: runtime, backend: runtime });

    const { errors } = loadConfig(website, 'web', { env });

    assert.deepStrictEqual(loadConfig(backend, 'backend', { env }).errors, []);

    assert.strictEqual(errors.length, 1, errors.join(' | '));
    assert.ok(errors[0].startsWith('config.node.runtime is not a key the schema declares'), errors[0]);
  });

  test('node.toolchain as a string is a wrong type', () => {
    const { env, website } = brandFixture('string', { brand: `node: { toolchain: '24' }` });

    const { errors } = loadConfig(website, 'web', { env });

    assert.deepStrictEqual(errors, ['config.node.toolchain has wrong type: got string, expected integer']);
  });

  test('a version that is no whole number is refused, naming the key', () => {
    const { env, brandRoot } = brandFixture('not-whole', { brand: 'node: 24' });

    assert.throws(() => nodeVersions(brandRoot, undefined, { env }), /config\.node\.toolchain must be a whole number.+as in `node: \{ toolchain: 24 \}`: got `node: 24`/);
  });

  test('a target of a brand that sets a toolchain of its own is refused', () => {
    const { env, website } = brandFixture('split', { website: 'node: { toolchain: 26 }' });

    assert.throws(() => nodeVersions(website, 'web', { env }), /one version for the whole brand \(24\)/);
  });

  test('a folder with no config answers the defaults', () => {
    const dir = mkTmp('omega-config-node-bare-');
    const { env } = ownHome({ home: path.join(dir, 'home') });

    assert.deepStrictEqual(nodeVersions(dir, undefined, { env }), { toolchain: 24 });
    assert.deepStrictEqual(nodeVersions(dir, 'backend', { env }), { toolchain: 24, runtime: 22 });
  });

  // The answer is written into committed files, so the machine it runs on must never change it
  test('the development and testing overlays never change the answer, and no registry line is written', () => {
    const { env, brandRoot } = brandFixture('overlay', {
      brand: 'node: { toolchain: 26 }',
      files: {
        'brand/config/omega.development.json5': '{ node: { toolchain: 20 } }',
        'brand/config/omega.testing.json5': '{ node: { toolchain: 20 } }',
      },
    });
    const registry = fs.readFileSync(registryFile({ env }), 'utf8');

    for (const environment of ['development', 'testing']) {
      assert.deepStrictEqual(nodeVersions(brandRoot, undefined, { env: { ...env, OMEGA_ENVIRONMENT: environment } }), { toolchain: 26 }, environment);
    }
    assert.strictEqual(fs.readFileSync(registryFile({ env }), 'utf8'), registry);
  });

  test('a missing-defaults pass over a brand file names no node path, though both versions resolve', () => {
    assert.deepStrictEqual(schemaDefaults('backend').node, { toolchain: 24, runtime: 22 });

    for (const authored of [{}, { node: {} }]) {
      const paths = missingDefaults({ brand: { id: 'mini', name: 'MiniCo' }, ...authored }, 'backend').map((entry) => entry.path);

      assert.deepStrictEqual(paths.filter((dotted) => dotted.split('.')[0] === 'node'), []);
    }
  });
});
