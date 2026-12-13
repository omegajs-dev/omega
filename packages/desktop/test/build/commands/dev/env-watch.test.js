// The dev lane treats the whole `.env` chain as a watch input, as the backend's stage
// watch does. This pins the PATH RESOLUTION the `serve` task wires up: every layer of
// the chain, and each layer's `.env.<environment>` overlay. Offline: temp dirs and
// path resolution only, and the watcher is closed before the case returns.

const path = require('path');
const fs = require('fs');
const jetpack = require('fs-jetpack');

const SRC = path.join(__dirname, '..', '..', '..', '..', 'dist');
const serveTask = require(path.join(SRC, 'gulp', 'tasks', 'serve.js'));
const assert = require('node:assert/strict');
const { describe, test, mkTmp, applyEnv } = require('@omega.js/desktop/test');
const { ENV_FILE } = require('../../../../dist/vendor/devkit/env-file.js');

// A desktop target inside a brand monorepo whose brand names a COMPANY:
// the parent brand's company/ tree holds the shared .env, and the machine
// registry line (the parent's own runs write it) is what says where it is.
function seedBrand() {
  const root = mkTmp('desktop-env-watch-');
  const parentRoot = path.join(root, 'parent');
  const companyRoot = path.join(parentRoot, 'company');
  const brandRoot = path.join(root, 'brand');
  const targetDir = path.join(brandRoot, 'targets', 'desktop');

  jetpack.write(path.join(parentRoot, 'config', 'omega.json5'), '{ brand: { id: "fixture-co" }, company: { id: "self" } }');
  jetpack.write(path.join(companyRoot, ENV_FILE), '');
  jetpack.write(path.join(brandRoot, 'config', 'omega.json5'), '{ brand: { id: "fixture" }, company: { id: "fixture-co" }, targets: { desktop: { type: "desktop" } } }');
  jetpack.write(path.join(root, 'home', 'brands.json'), JSON.stringify({ 'fixture-co': { root: parentRoot } }));
  jetpack.dir(targetDir);

  const restore = applyEnv({ OMEGA_HOME: path.join(root, 'home') });

  return { root, companyRoot, brandRoot, targetDir, restore };
}

describe('env-watch: the dev lane watches every layer of the .env chain', () => {
  test('the serve watcher lists company, brand and target: overlays included', () => {
    const { root, companyRoot, brandRoot, targetDir, restore } = seedBrand();
    const watcher = serveTask.watchEnvSources(targetDir, { environment: 'development' });

    try {
      assert.deepStrictEqual(watcher.inputs.map((input) => input.path), [
        path.join(companyRoot, ENV_FILE),
        path.join(companyRoot, '.env.development'),
        path.join(brandRoot, ENV_FILE),
        path.join(brandRoot, '.env.development'),
        path.join(targetDir, ENV_FILE),
        path.join(targetDir, '.env.development'),
      ]);
      assert.deepStrictEqual(watcher.inputs.map((input) => input.layer), [
        'company', 'company', 'brand', 'brand', 'target', 'target',
      ]);
    } finally {
      watcher.close();
      restore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('a standalone target watches only its own .env layer', () => {
    const root = mkTmp('desktop-env-watch-solo-');
    const watcher = serveTask.watchEnvSources(root, { environment: 'development' });

    try {
      assert.deepStrictEqual(watcher.inputs.map((input) => input.path), [
        path.join(root, ENV_FILE),
        path.join(root, '.env.development'),
      ]);
    } finally {
      watcher.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
