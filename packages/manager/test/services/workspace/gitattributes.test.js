/**
 * The brand root's .gitattributes, the list of files that are content, through the
 * whole workspace service, which every `omega manage` and `npm start` runs. What the
 * file marks is devkit's gitattributes suite.
 */
require('../../lib/machine-floor.js');

const assert = require('node:assert/strict');
const { describe, test, writeTree } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
const { renderGitattributes } = require('@omega.js/devkit/gitattributes');

const { runService } = require('../../../src/manage.js');
const { loadBrand } = require('../../../src/lib/brand.js');
const { installedMachine } = require('../../lib/fake-claude.js');
const { snapshot } = require('../../lib/tree-snapshot.js');

const FILE = '.gitattributes';

/** A brand of one website whose root holds no .gitattributes. */
function stageBrand() {
  return writeTree({
    'config/omega.json5': "{ brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' }, targets: { web: { type: 'web' } } }\n",
    'package.json': '{ "name": "fixture-brand", "private": true, "workspaces": ["targets/*"] }\n',
    'targets/web/package.json': '{ "name": "fixture-web", "private": true }\n',
  }, 'omega-gitattributes-');
}

/** Run the workspace service on the brand, on a machine that already has the plugin. */
async function runWorkspace(root, options = {}) {
  const env = installedMachine().claudeOnPath();
  const result = await runService('workspace', loadBrand(root, { env }), { env, ...options });
  assert.notStrictEqual(result.status, 'error', `the service reached every operation: ${result.error}`);
  return result;
}

describe('workspace-gitattributes', () => {
  test('a brand with no file gets it at its root, and a second run changes no byte', async () => {
    const root = stageBrand();

    await runWorkspace(root);

    assert.strictEqual(fs.readFileSync(path.join(root, FILE), 'utf8'), renderGitattributes());
    const written = snapshot(root)[FILE];
    await runWorkspace(root);

    assert.deepStrictEqual(snapshot(root)[FILE], written);
  });

  test('a dry run plans the file and does not write it', async () => {
    const root = stageBrand();

    const { output } = await runWorkspace(root, { dryRun: true });

    assert.deepStrictEqual(output.gitattributes, { brand: 'planned' });
    assert.strictEqual(fs.existsSync(path.join(root, FILE)), false);
  });
});
