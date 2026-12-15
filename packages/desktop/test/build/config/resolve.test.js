// Build-layer tests for build.getConfig(): omega.json5 resolution + derived defaults.
// Stages a temp consumer dir with a config/omega.json5, sets process.cwd()
// at it, and asserts the resolution + derivation rules.

require('../../../dist/vendor/devkit/test/temp-home.js');
const path    = require('path');
const fs      = require('fs');
const assert = require('node:assert/strict');
const { describe, test, steps, mkTmp, ownEnv } = require('@omega.js/desktop/test');
const { inProject } = require('../../lib/_in-project.js');

function stageConsumer(jsonText, overlays) {
  const tmp = mkTmp('desktop-getconfig-');
  fs.mkdirSync(path.join(tmp, 'config'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'config', 'omega.json5'), jsonText);
  for (const [environment, contents] of Object.entries(overlays || {})) {
    fs.writeFileSync(path.join(tmp, 'config', `omega.${environment}.json5`), contents);
  }
  return tmp;
}

const loadConfigInDir = (dir, options) => inProject(dir, (build) => build.getConfig(), 'build.js', options);

describe('build.getConfig: omega.json5 resolution + derived defaults', () => {
  const step = steps();

  test('derives appId from the BRAND: reverse-domain of brand.url, else app.<brand.id>', step(async () => {
    const withUrl = stageConsumer(`{ brand: { id: 'somiibo', name: 'Somiibo', url: 'https://www.somiibo.com' }, targets: { desktop: { type: 'desktop' } } }`);
    assert.strictEqual((await loadConfigInDir(withUrl)).app.appId, 'com.somiibo');

    const noUrl = stageConsumer(`{ brand: { id: 'somiibo', name: 'Somiibo' }, targets: { desktop: { type: 'desktop' } } }`);
    assert.strictEqual((await loadConfigInDir(noUrl)).app.appId, 'app.somiibo');
  }));

  // The certificates service registers `<bundleIdPrefix>.<brand.id>` (dashes as
  // dots), so a brand whose config carries a prefix (its own, or the company
  // layer's) signs under that same id. A brand with no prefix derives from the
  // URL host, and a GitHub repo URL is why that fallback cannot be the rule.
  test('derives appId from certificates.providers.apple.bundleIdPrefix when the config carries one', step(async () => {
    const withPrefix = stageConsumer(`{
          brand: { id: 'my-app', name: 'My App', url: 'https://github.com/acme/my-app' },
          certificates: { providers: { apple: { bundleIdPrefix: 'com.itwcreativeworks' } } },
          targets: { desktop: { type: 'desktop' } },
        }`);
    assert.strictEqual((await loadConfigInDir(withPrefix)).app.appId, 'com.itwcreativeworks.my.app');

    const noPrefix = stageConsumer(`{
          brand: { id: 'my-app', name: 'My App', url: 'https://github.com/acme/my-app' },
          targets: { desktop: { type: 'desktop' } },
        }`);
    assert.strictEqual((await loadConfigInDir(noPrefix)).app.appId, 'com.github');
  }));

  // ONE derivation, @omega.js/config's. A hyphenated or uppercase
  // host is exactly where reversing the string by hand and the helper part
  // ways, and a bundle id carrying a hyphen is not a bundle id.
  test('the url fallback is @omega.js/config\'s own derivation, hyphens and case included', step(async () => {
    const { deriveBundleIdPrefix } = require('../../../dist/vendor/config/index.js');
    const url = 'https://My-App.Example.com';
    const dir = stageConsumer(`{ brand: { id: 'my-app', name: 'My App', url: '${url}' }, targets: { desktop: { type: 'desktop' } } }`);

    assert.strictEqual((await loadConfigInDir(dir)).app.appId, deriveBundleIdPrefix(url));
  }));

  test('derives productName from brand.name when not set', step(async () => {
    const tmp = stageConsumer(`{ brand: { id: 'somiibo', name: 'Somiibo' }, targets: { desktop: { type: 'desktop' } } }`);
    const cfg = await loadConfigInDir(tmp);
    assert.strictEqual(cfg.app.productName, 'Somiibo');
  }));

  test('preserves explicit appId / productName from targets.desktop.app', step(async () => {
    const tmp = stageConsumer(`{
          brand: { id: 'somiibo', name: 'Somiibo' },
          targets: { desktop: {
            type: 'desktop',
            app: { appId: 'com.custom.id', productName: 'Custom Name' },
          } },
        }`);
    const cfg = await loadConfigInDir(tmp);
    assert.strictEqual(cfg.app.appId, 'com.custom.id');
    assert.strictEqual(cfg.app.productName, 'Custom Name');
  }));

  test('targets.desktop keys land at the top level (platforms, startup, ...)', step(async () => {
    const tmp = stageConsumer(`{
          brand: { id: 'somiibo', name: 'Somiibo' },
          targets: { desktop: {
            type: 'desktop',
            startup:   { mode: 'hidden' },
            platforms: { windows: { signing: { strategy: 'cloud' } } },
          } },
        }`);
    const cfg = await loadConfigInDir(tmp);
    assert.strictEqual(cfg.startup.mode, 'hidden');
    assert.strictEqual(cfg.platforms.windows.signing.strategy, 'cloud');
  }));

  test('shared keys inside targets.desktop override the shared value (per-surface)', step(async () => {
    const tmp = stageConsumer(`{
          brand:  { id: 'somiibo', name: 'Somiibo' },
          monitoring: { providers: { sentry: { dsn: 'https://shared.example.com' } } },
          targets: { desktop: {
            type: 'desktop',
            monitoring: { providers: { sentry: { dsn: 'https://desktop-only.example.com' } } },
          } },
        }`);
    const cfg = await loadConfigInDir(tmp);
    assert.strictEqual(cfg.monitoring.providers.sentry.dsn, 'https://desktop-only.example.com');
  }));

  // The environment overlay a BUILD composes is the one the lane names, not the
  // one the machine answers: OMEGA_BUILD_MODE is the lane's word for a production
  // bake, and a dev boot (no flag) is development. The resolved config carries
  // the word it composed under as `environment`, spelled the same on every surface.
  test('a PRODUCTION build composes the production overlay, a dev boot the ambient one', step(async () => {
    const tmp = stageConsumer(
      `{ brand: { id: 'somiibo', name: 'Somiibo' }, targets: { desktop: { type: 'desktop' } } }`,
      {
        production: `{ targets: { desktop: { app: { productName: 'Somiibo Production' } } } }`,
        development: `{ targets: { desktop: { app: { productName: 'Somiibo Dev' } } } }`,
      },
    );
    // A fresh lane each time: OMEGA_ENVIRONMENT is the ONE input
    // and src/build.js sets it at load from the build-mode flag, so each
    // sub-case starts from an env that has not been told anything.
    const freshLane = (vars) => ({ ...ownEnv(['OMEGA_ENVIRONMENT', 'OMEGA_BUILD_MODE', 'ENVIRONMENT', 'FUNCTIONS_EMULATOR', 'TERM_PROGRAM']), ...vars });

    const built = await loadConfigInDir(tmp, { env: freshLane({ OMEGA_BUILD_MODE: 'true' }) });
    assert.strictEqual(built.app.productName, 'Somiibo Production');
    assert.strictEqual(built.environment, 'production');

    // A dev boot names nothing, and resolves development rather than a
    // machine-sniffed answer, so a terminal that does not look like one
    // never composes the PRODUCTION overlay.
    const dev = await loadConfigInDir(tmp, { env: freshLane() });
    assert.strictEqual(dev.app.productName, 'Somiibo Dev');
    assert.strictEqual(dev.environment, 'development');
  }));

  test('returns seeded {brand:{}, app:{}} when config file missing', step(async () => {
    // getConfig() always seeds brand + app blocks so downstream callers can
    // deref config.brand.X / config.app.X without optional-chaining at every site.
    const tmp = mkTmp('desktop-getconfig-empty-');
    // A fresh lane, so the seeded shape is stated against a known input.
    const cfg = await loadConfigInDir(tmp, { env: ownEnv(['OMEGA_ENVIRONMENT', 'OMEGA_BUILD_MODE']) });
    // `environment` rides on every resolved config as the build fact.
    assert.deepStrictEqual(cfg, { environment: 'development', brand: {}, app: {} });
  }));
});
