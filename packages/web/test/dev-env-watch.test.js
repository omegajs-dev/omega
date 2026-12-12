/**
 * The dev loop treats the whole `.env` chain as a watch input
 * ([#681](https://github.com/Omega-JS-Stack/omega/issues/681)).
 *
 * The backend's stage watch already did — an edit to the brand root's .env
 * re-stages and the running emulator sees it — while web read the cascade once
 * at CLI boot and never noticed an edit. This pins the PATH RESOLUTION the dev
 * lane wires up (the same level the backend's stage-watch test pins): every
 * layer of the chain, and each layer's `.env.<environment>` overlay (#586).
 *
 * Run: npm test -- test/dev-env-watch.test.js
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {
  describe, test, mkTmp, applyEnv,
} = require('@omega.js/web/test');

const { recordBrand } = require('../dist/vendor/config/index.js');

const dev = require('../dist/commands/dev.js');

/**
 * A web target inside a brand monorepo whose brand names a company
 * ([#677](https://github.com/Omega-JS-Stack/omega/issues/677)): the company's
 * shared `.env` lives in the company brand's own `company/` tree, and WHERE
 * that brand is comes from the machine registry: pointed at this fixture's
 * own home so the developer's `~/.omega` never sees a line.
 *
 * <root>/parent/company/.env, <root>/brand/.env, <root>/brand/targets/web/.
 */
function brandFixture(t) {
  const root = mkTmp('omega-web-env-watch-');
  t.after(applyEnv({ OMEGA_HOME: path.join(root, 'home') }));

  const companyDir = path.join(root, 'parent', 'company');
  const brandRoot = path.join(root, 'brand');
  const targetDir = path.join(brandRoot, 'targets', 'web');

  fs.mkdirSync(companyDir, { recursive: true });
  fs.mkdirSync(path.join(brandRoot, 'config'), { recursive: true });
  fs.mkdirSync(targetDir, { recursive: true });

  fs.writeFileSync(path.join(companyDir, '.env'), '');
  fs.writeFileSync(path.join(brandRoot, 'config', 'omega.json5'), '{ brand: { id: "fixture" }, company: { id: "fixture-co" }, targets: { web: { type: "web" } } }');
  recordBrand({ id: 'fixture-co', root: path.join(root, 'parent'), name: 'Fixture Co' });

  return { companyDir, brandRoot, targetDir };
}

describe('dev-env-watch', () => {
  test('the dev watcher lists every layer of the .env chain, overlays included', (t) => {
    const { companyDir, brandRoot, targetDir } = brandFixture(t);

    const watcher = dev.watchEnvSources(targetDir, { environment: 'development' });
    t.after(() => watcher.close());

    assert.deepStrictEqual(watcher.inputs.map((input) => input.path), [
      path.join(companyDir, '.env'),
      path.join(companyDir, '.env.development'),
      path.join(brandRoot, '.env'),
      path.join(brandRoot, '.env.development'),
      path.join(targetDir, '.env'),
      path.join(targetDir, '.env.development'),
    ], 'company, brand and target: each layer with the overlay that wins over it, resolved through the chain');

    assert.deepStrictEqual(watcher.inputs.map((input) => input.layer), [
      'company', 'company', 'brand', 'brand', 'target', 'target',
    ]);
  });

  test('a standalone target watches only its own .env layer', (t) => {
    const root = mkTmp('omega-web-env-solo-');

    const watcher = dev.watchEnvSources(root, { environment: 'development' });
    t.after(() => watcher.close());

    assert.deepStrictEqual(watcher.inputs.map((input) => input.path), [
      path.join(root, '.env'),
      path.join(root, '.env.development'),
    ], 'nothing above a standalone target: nothing extra to watch');
  });
});
