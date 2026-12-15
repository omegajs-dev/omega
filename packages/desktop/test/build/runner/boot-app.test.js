// The boot app's fixture links: a prepare that throws after linking the deps
// takes its own links back, and a project inside the package gets none.

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, writeTree, ownEnv } = require('@omega.js/desktop/test');
const { prepareBootApp, bootFacts } = require('../../../dist/test/runners/boot-app.js');

// The package's gitignored scratch folder: a project made here sits inside the package.
const PACKAGE_TEMP = path.resolve(__dirname, '..', '..', '..', '.temp');

describe('the boot app prepare', () => {
  test('a stage that throws removes the fixture links the prepare made', async () => {
    // A file where the staged app's folder goes: the stage throws once the links exist.
    const root = writeTree({ 'package.json': '{}', '.omega': 'not a folder' }, 'omega-desktop-boot-app-');

    await assert.rejects(() => prepareBootApp(root), /ENOTDIR|EEXIST/);
    assert.strictEqual(fs.existsSync(path.join(root, 'node_modules')), false, 'the links and the folders made for them are gone');
  });

  test('a boot prepare of a project inside the package plants no link', async () => {
    fs.mkdirSync(PACKAGE_TEMP, { recursive: true });
    const root = fs.mkdtempSync(path.join(PACKAGE_TEMP, 'boot-app-'));
    fs.writeFileSync(path.join(root, 'package.json'), '{}');
    try {
      // No build: the links are made before it, and a missing bundle is only the facts' error.
      const run = await bootFacts(root, { env: ownEnv({ OMEGA_TEST_SKIP_BUILD: '1' }) });
      const planted = fs.existsSync(path.join(root, 'node_modules'));
      run.done();
      assert.strictEqual(planted, false, 'a link back to the package is a cycle a recursive walk loops on');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
