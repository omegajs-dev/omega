/**
 * resolveProjectType(): how one backend target runs, the loader's own answer for it. Which level
 * a brand may write the key at is the manager's suite (brand/backend-custom-mode.test.js); this
 * holds the environment it is asked for, the answer with nothing to read, and that a question
 * leaves no line in the computer's list of brands.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, test, mkTmp, writeTree } = require('@omega.js/devkit/test');

const { resolveProjectType, registryFile } = require('../../src/index.js');
const { ownHome } = require('../lib/_machine-home.js');

const BRAND = `{
  brand: { id: 'acme', name: 'Acme' },
  targets: { server: { type: 'backend' } },
}`;

/** A brand with one backend, `server`, and more `files`: its folder, and an env with a machine home of its own. */
function backendOf(files = {}) {
  const root = writeTree({ 'config/omega.json5': BRAND, 'targets/server/package.json': '{}', ...files }, 'omega-config-project-type-');
  const { env } = ownHome({ home: mkTmp('omega-config-home-') });

  return { dir: path.join(root, 'targets', 'server'), env };
}

describe('project-type', () => {
  test('the file of one environment counts when that environment is asked for, and no other', () => {
    const { dir, env } = backendOf({ 'config/omega.production.json5': "{ targets: { server: { projectType: 'custom' } } }" });

    assert.strictEqual(resolveProjectType(dir, { env, environment: 'production' }), 'custom');
    assert.strictEqual(resolveProjectType(dir, { env, environment: 'development' }), 'firebase');
  });

  test('a folder with no config, and a config that does not load, read as firebase', () => {
    const { env } = backendOf();
    const broken = backendOf({ 'targets/server/config/omega.json5': "{ projectType: 'custom', " });

    assert.strictEqual(resolveProjectType(mkTmp('omega-config-none-'), { env }), 'firebase');
    assert.strictEqual(resolveProjectType(broken.dir, { env: broken.env }), 'firebase');
  });

  test('the question writes no line in this computer\'s list of brands', () => {
    const { dir, env } = backendOf({ 'targets/server/config/omega.json5': "{ projectType: 'custom' }" });

    assert.strictEqual(resolveProjectType(dir, { env }), 'custom', 'the config was loaded');
    assert.strictEqual(fs.existsSync(registryFile({ env })), false);
  });
});
