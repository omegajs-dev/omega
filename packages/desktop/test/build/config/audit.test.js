// Build-layer tests for gulp/audit: what the config check cannot know, the files a build
// needs and the releases repo's address. The config's own faults: resolve.test.js.
//
// audit operates on process.cwd() so we stage a fake consumer dir in a temp folder, chdir in,
// invoke the gulp task, and inspect what it does (calls done() vs calls done(err)).

const path    = require('path');
const fs      = require('fs');
const jetpack = require('fs-jetpack');
const assert = require('node:assert/strict');
const { describe, test, steps, mkTmp, ownEnv, captureConsole } = require('@omega.js/desktop/test');
const { inProject, endOf } = require('../../lib/_in-project.js');

function stageConsumer(overrides = {}, desktopOverrides = {}) {
  const tmp = mkTmp('desktop-audit-');
  jetpack.dir(path.join(tmp, 'config'));
  jetpack.dir(path.join(tmp, 'src'));
  jetpack.write(path.join(tmp, 'src', 'main.js'),    '// stub');
  jetpack.write(path.join(tmp, 'src', 'preload.js'), '// stub');

  // omega.json5 shape: desktop-scoped settings go under targets.desktop via
  // desktopOverrides; top-level overrides pass through the agnostic merge as-is
  // (strict JSON is valid JSON5, so stringify is fine).
  const baseConfig = {
    brand: { id: 'testapp', name: 'TestApp', images: { icon: '' } },
    app:   { appId: 'com.test.app', productName: 'TestApp' },
  };
  const merged = { ...baseConfig, ...overrides, targets: { desktop: { type: 'desktop', ...desktopOverrides } } };
  jetpack.write(path.join(tmp, 'config', 'omega.json5'), JSON.stringify(merged));

  return tmp;
}

function runAudit(cwd, vars = {}) {
  // Build/publish env off: minimal scaffolds carry no icons or cert files, and a
  // publish-mode case passes its own. OMEGA_ENVIRONMENT is named, never blanked:
  // every lane sets it, and an audit run is a dev-lane read.
  const lane = { OMEGA_ENVIRONMENT: 'development', OMEGA_BUILD_MODE: '', OMEGA_IS_PUBLISH: '', OMEGA_IS_SERVER: '' };
  return inProject(cwd, endOf, 'gulp/tasks/audit.js', { env: ownEnv({ ...lane, ...vars }) });
}

// The audit REPORTS through the logger, so a case that reads the report reads
// the console the logger writes to (warnings on `warn`, the ok line on `log`).
async function runAuditCapturing(t, cwd) {
  const lines = captureConsole(t, ['log', 'warn']);
  const err = await runAudit(cwd);
  return { err, output: lines.join('\n') };
}

describe('gulp/audit: config + filesystem validation', () => {
  const step = steps();

  test('passes on a minimal valid scaffold', step(async () => {
    const tmp = stageConsumer();
    const err = await runAudit(tmp);
    assert.strictEqual(err, null);
  }));

  // The resolved config carries the company the loader fills and the
  // environment the build attaches: neither is the brand's key.
  test('a clean config passes with the loader-filled and build-attached keys on it', step(async (t) => {
    const tmp = stageConsumer({ brand: { id: 'testapp', name: 'TestApp' } }, { electronBuilder: { mac: { hardenedRuntime: true } } });
    const { err, output } = await runAuditCapturing(t, tmp);
    assert.strictEqual(err, null);
    assert.match(output, /audit ok \(0 warnings\)/);
  }));

  test('passes when only brand.id + brand.name set (appId/productName auto-derive)', step(async () => {
    const tmp = stageConsumer({ brand: { id: 'x', name: 'X' } });
    const err = await runAudit(tmp);
    assert.strictEqual(err, null);
  }));

  test('publish mode: a bare `releases: {}` passes, since the repo derives as `<brand.id>-releases`', step(async () => {
    const tmp = stageConsumer(
      { brand: { id: 'acme', name: 'Acme', images: { icon: 'icon.png' } }, repo: { provider: 'github', owner: 'Acme-Org' } },
      { releases: {} },
    );
    jetpack.write(path.join(tmp, 'icon.png'), 'stub');
    const err = await runAudit(tmp, { OMEGA_BUILD_MODE: 'true', OMEGA_IS_PUBLISH: 'true' });
    assert.strictEqual(err, null);
  }));

  test('publish mode: an UNADDRESSABLE releases repo fails, naming the default', step(async () => {
    // No repo owner: the config is a good one, and nothing in it can name a repo.
    const tmp = stageConsumer({ brand: { id: 'acme', name: 'Acme', images: { icon: 'icon.png' } } }, { releases: {} });
    jetpack.write(path.join(tmp, 'icon.png'), 'stub');
    const err = await runAudit(tmp, { OMEGA_BUILD_MODE: 'true', OMEGA_IS_PUBLISH: 'true' });
    assert.notStrictEqual(err, undefined);
    assert.match(err.message, /releases repo is unaddressable/);
    assert.match(err.message, /<brand\.id>-releases/);
    assert.ok(err.message.includes('Set repo.owner and brand.id in config/omega.json5: the releases repo is <brand.id>-releases under that owner.'), `expected ${JSON.stringify(err.message)} to include ${JSON.stringify('Set repo.owner and brand.id in config/omega.json5: the releases repo is <brand.id>-releases under that owner.')}`);
  }));

  test('publish mode: `releases: false` publishes nowhere, so a brand with no repo owner passes', step(async () => {
    const tmp = stageConsumer({ brand: { id: 'acme', name: 'Acme', images: { icon: 'icon.png' } } }, { releases: false });
    jetpack.write(path.join(tmp, 'icon.png'), 'stub');
    const err = await runAudit(tmp, { OMEGA_BUILD_MODE: 'true', OMEGA_IS_PUBLISH: 'true' });
    assert.strictEqual(err, null);
  }));

  test('fails when src/main.js is missing', step(async () => {
    const tmp = stageConsumer();
    fs.unlinkSync(path.join(tmp, 'src', 'main.js'));
    const err = await runAudit(tmp);
    assert.notStrictEqual(err, undefined);
    assert.match(err.message, /src\/main\.js not found/);
  }));

  test('fails when brand.images.icon points to a missing file (build mode)', step(async () => {
    const tmp = stageConsumer({
      brand: { id: 'testapp', name: 'TestApp', images: { icon: 'src/assets/icons/missing.png' } },
      app:   { appId: 'com.test.app', productName: 'TestApp' },
    });
    const err = await runAudit(tmp, { OMEGA_BUILD_MODE: 'true' });
    assert.notStrictEqual(err, undefined);
    assert.match(err.message, /icon.*not found/);
  }));

  test('passes when icon is missing in dev mode (icon is packaging-only)', step(async () => {
    const tmp = stageConsumer({
      brand: { id: 'testapp', name: 'TestApp', images: { icon: 'src/assets/icons/missing.png' } },
      app:   { appId: 'com.test.app', productName: 'TestApp' },
    });
    const err = await runAudit(tmp);
    assert.strictEqual(err, null);
  }));

  test('names every missing file of a build in one numbered list', step(async () => {
    const tmp = stageConsumer({ brand: { id: 'testapp', name: 'TestApp', images: { icon: 'src/assets/icons/missing.png' } } });
    fs.unlinkSync(path.join(tmp, 'src', 'main.js'));

    const err = await runAudit(tmp, { OMEGA_BUILD_MODE: 'true' });

    const numbered = err.message.split('\n').filter((line) => /^\s*\d+\. /.test(line));
    assert.deepStrictEqual(numbered.map((line) => line.trim().slice(0, 3)), ['1. ', '2. ']);
    assert.ok(numbered.some((line) => line.includes('src/main.js not found')), err.message);
    assert.ok(numbered.some((line) => /icon.*not found/.test(line)), err.message);
  }));
});
