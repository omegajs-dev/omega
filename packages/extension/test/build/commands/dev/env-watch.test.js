// The dev lane treats the whole `.env` chain as a watch input: an edit to any
// layer reaches the running dev lane. This pins the PATH RESOLUTION the `serve`
// task wires up (the level the backend's stage-watch test pins): every layer of
// the chain, and each layer's `.env.<environment>` overlay.
// Offline by construction: temp dirs and path resolution only, and the watcher
// is closed before the case returns.

const path = require('path');
const fs = require('fs');
const jetpack = require('fs-jetpack');

const SRC = path.join(__dirname, '..', '..', '..', '..', 'dist');
const serveTask = require(path.join(SRC, 'gulp', 'tasks', 'serve.js'));
const assert = require('node:assert/strict');
const { describe, test, mkTmp, applyEnv } = require('@omega.js/extension/test');
const { ENV_FILE } = require('../../../../dist/vendor/devkit/env-file.js');

// An extension target inside a brand monorepo whose brand names a COMPANY:
// the parent brand's company/ tree holds the shared .env, and the machine
// registry line (the parent's own runs write it) says where it is.
function seedBrand() {
  const root = mkTmp('extension-env-watch-');
  const parentRoot = path.join(root, 'parent');
  const companyRoot = path.join(parentRoot, 'company');
  const brandRoot = path.join(root, 'brand');
  const targetDir = path.join(brandRoot, 'targets', 'extension');

  jetpack.write(path.join(parentRoot, 'config', 'omega.json5'), '{ brand: { id: "fixture-co" }, company: { id: "self" } }');
  jetpack.write(path.join(companyRoot, ENV_FILE), '');
  jetpack.write(path.join(brandRoot, 'config', 'omega.json5'), '{ brand: { id: "fixture" }, company: { id: "fixture-co" }, targets: { extension: { type: "extension" } } }');
  jetpack.write(path.join(root, 'home', 'brands.json'), JSON.stringify({ 'fixture-co': { root: parentRoot } }));
  jetpack.dir(targetDir);

  const restore = applyEnv({ OMEGA_HOME: path.join(root, 'home') });

  return { companyRoot, brandRoot, targetDir, restore };
}

describe('env-watch: the dev lane watches every layer of the .env chain', () => {
  test('the serve watcher lists company, brand and target: overlays included', () => {
    const { companyRoot, brandRoot, targetDir, restore } = seedBrand();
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
    }
  });

  test('a standalone target watches only its own .env layer', () => {
    const root = mkTmp('extension-env-watch-solo-');
    const watcher = serveTask.watchEnvSources(root, { environment: 'development' });

    try {
      assert.deepStrictEqual(watcher.inputs.map((input) => input.path), [
        path.join(root, ENV_FILE),
        path.join(root, '.env.development'),
      ]);
    } finally {
      watcher.close();
    }
  });
});
