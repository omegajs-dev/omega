// The link type a packaged Mac app tells macOS about: the real build-config task writes the
// electron-builder config of a brand that sets no `protocols`, the real quick package task
// makes the app from it, and the case reads the Info.plist of that app. The app is a folder,
// from the Electron that is installed: no installer, no download, no signature, no keychain.

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {
  describe, test, ownEnv, runOk, writeTree, VERB_CASE_TIMEOUT,
} = require('@omega.js/desktop/test');
const { inProject, endOf } = require('../../../lib/_in-project.js');

const ELECTRON_DIST = path.join(path.dirname(require.resolve('electron/package.json')), 'dist');

// What this one run sets over omega's config: `identity: null` never looks for a certificate,
// and an icon that is an .icns already asks for no converter from the network.
const LOCAL_ONLY = {
  electronDist: ELECTRON_DIST,
  npmRebuild: false,
  mac: { identity: null, icon: path.join(ELECTRON_DIST, 'Electron.app', 'Contents', 'Resources', 'electron.icns') },
};

/**
 * Stage a brand's desktop target and make its Mac app with the two real gulp tasks.
 * @returns {Promise<string>} The app's `Info.plist`.
 */
async function packagedPlist() {
  const root = writeTree({
    'config/omega.json5': JSON.stringify({
      brand: { id: 'acme-app', name: 'Acme', url: 'https://acme.example.com', contact: { email: 'support@acme.example.com' } },
      targets: { desktop: { type: 'desktop', electronBuilder: LOCAL_ONLY } },
    }),
    'targets/desktop/package.json': JSON.stringify({ name: 'acme-desktop', version: '1.0.0', main: 'dist/main.bundle.js' }),
    'targets/desktop/dist/main.bundle.js': '// The entry electron-builder looks for. Nothing starts this app.\n',
  }, 'desktop-packaged-link-type-');
  const projectRoot = path.join(root, 'targets', 'desktop');
  const env = ownEnv({
    OMEGA_BUILD_OUTPUT: undefined, OMEGA_HOME: path.join(root, 'home'), CSC_IDENTITY_AUTO_DISCOVERY: 'false', CSC_LINK: undefined, CSC_NAME: undefined,
  });

  for (const task of ['build-config', 'package-quick']) {
    const error = await inProject(projectRoot, endOf, `gulp/tasks/${task}.js`, { env });
    if (error) throw error;
  }

  // `mac` on an Intel Mac, `mac-arm64` on the others
  const made = path.join(projectRoot, 'release');
  const folder = fs.readdirSync(made).find((name) => name.startsWith('mac'));
  return path.join(made, folder, 'Acme.app', 'Contents', 'Info.plist');
}

describe('the packaged Mac app registers its link type', { skip: process.platform !== 'darwin' && 'only a Mac makes a Mac app' }, () => {
  test('the Info.plist of an app whose brand sets no protocols names brand.id under CFBundleURLTypes', { timeout: VERB_CASE_TIMEOUT }, async () => {
    const plist = await packagedPlist();

    const types = JSON.parse(runOk('plutil', ['-extract', 'CFBundleURLTypes', 'json', '-o', '-', plist]));

    assert.deepStrictEqual(types.map((type) => type.CFBundleURLSchemes), [['acme-app']]);
  });
});
