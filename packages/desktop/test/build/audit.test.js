// Build-layer tests for gulp/audit: schema + filesystem validation against the consumer config.
//
// audit operates on process.cwd() so we stage a fake consumer dir in a temp folder, chdir in,
// invoke the gulp task, and inspect what it does (calls done() vs calls done(err)).

require('../../dist/vendor/devkit/test/temp-home.js');
const path    = require('path');
const fs      = require('fs');
const jetpack = require('fs-jetpack');
const assert = require('node:assert/strict');
const { describe, test, steps, mkTmp, withEnv, captureConsole } = require('@omega.js/desktop/test');

const auditPath = path.join(__dirname, '..', '..', 'dist', 'gulp', 'tasks', 'audit.js');

function freshAudit() {
  // Clear require cache so each test gets a clean module (it loads the build module at require time).
  delete require.cache[require.resolve(auditPath)];
  return require(auditPath);
}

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

function runAudit(cwd, env = {}) {
  return new Promise((resolve) => {
    // The process has one cwd and the audit reads it with no root in its place: borrow it, hand it back.
    const origCwd = process.cwd();
    // Build/publish env off: minimal scaffolds carry no icons or cert files, and a
    // publish-mode case passes env explicitly. OMEGA_ENVIRONMENT is named, never
    // blanked: every lane sets it, an audit run is a dev-lane read, and src/build.js
    // writes it at load from whichever lane flags were set when it was required.
    const baseEnv = { OMEGA_ENVIRONMENT: 'development', OMEGA_BUILD_MODE: '', OMEGA_IS_PUBLISH: '', OMEGA_IS_SERVER: '' };
    withEnv({ ...baseEnv, ...env }, () => {
      process.chdir(cwd);
      try {
        const audit = freshAudit();
        audit((err) => resolve(err || null));
      } finally {
        process.chdir(origCwd);
      }
    });
  });
}

// The audit REPORTS through the logger, so a case that reads the report reads
// the console the logger writes to (warnings on `warn`, the ok line on `log`).
async function runAuditCapturing(t, cwd, env = {}) {
  const lines = captureConsole(t, ['log', 'warn']);
  const err = await runAudit(cwd, env);
  return { err, output: lines.join('\n') };
}

describe('gulp/audit: config + filesystem validation', () => {
  const step = steps();

  test('passes on a minimal valid scaffold', step(async () => {
    const tmp = stageConsumer();
    try {
      const err = await runAudit(tmp);
      assert.strictEqual(err, null);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  // The schema is strict: a key nothing declares is what a typo (or a
  // legacy shape) looks like, and it fails the build naming the fix.
  test('an undeclared key fails the audit, naming omega migrate', step(async () => {
    const tmp = stageConsumer({ brand: { id: 'testapp', name: 'TestApp' } }, { notAKey: true });
    try {
      const err = await runAudit(tmp);
      assert.notStrictEqual(err, undefined);
      assert.match(err.message, /config\.notAKey is not a key the schema declares/);
      assert.match(err.message, /npx omega migrate/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  // The resolved config carries the company the loader fills and the
  // environment the build attaches: neither is the brand's key.
  test('a clean config passes with the loader-filled and build-attached keys on it', step(async (t) => {
    const tmp = stageConsumer({ brand: { id: 'testapp', name: 'TestApp' } }, { electronBuilder: { mac: { hardenedRuntime: true } } });
    try {
      const { err, output } = await runAuditCapturing(t, tmp);
      assert.strictEqual(err, null);
      assert.match(output, /audit ok \(0 warnings\)/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('fails when brand.id is missing', step(async () => {
    const tmp = stageConsumer({ brand: {} });
    try {
      const err = await runAudit(tmp);
      assert.notStrictEqual(err, undefined);
      assert.match(err.message, /brand\.id is required/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('fails when brand.name is missing', step(async () => {
    // brand.name is now required (it drives the productName default).
    const tmp = stageConsumer({ brand: { id: 'x' } });
    try {
      const err = await runAudit(tmp);
      assert.notStrictEqual(err, undefined);
      assert.match(err.message, /brand\.name is required/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('passes when only brand.id + brand.name set (appId/productName auto-derive)', step(async () => {
    const tmp = stageConsumer({ brand: { id: 'x', name: 'X' } });
    try {
      const err = await runAudit(tmp);
      assert.strictEqual(err, null);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('publish mode: a bare `releases: {}` passes, since the repo derives as `<brand.id>-releases` (#799, #883)', step(async () => {
    const tmp = stageConsumer(
      { brand: { id: 'acme', name: 'Acme', images: { icon: 'icon.png' } }, repo: { provider: 'github', owner: 'Acme-Org' } },
      { releases: {} },
    );
    jetpack.write(path.join(tmp, 'icon.png'), 'stub');
    try {
      const err = await runAudit(tmp, { OMEGA_BUILD_MODE: 'true', OMEGA_IS_PUBLISH: 'true' });
      assert.strictEqual(err, null);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('publish mode: an UNADDRESSABLE releases repo fails, naming the default (#799)', step(async () => {
    // No brand.id and no repo owner: nothing in the config can name a repo,
    // which is the only way the gate fires now.
    const tmp = stageConsumer({ brand: { name: 'Acme', images: { icon: 'icon.png' } } }, { releases: {} });
    jetpack.write(path.join(tmp, 'icon.png'), 'stub');
    try {
      const err = await runAudit(tmp, { OMEGA_BUILD_MODE: 'true', OMEGA_IS_PUBLISH: 'true' });
      assert.notStrictEqual(err, undefined);
      assert.match(err.message, /releases repo is unaddressable/);
      assert.match(err.message, /<brand\.id>-releases/);
      assert.ok(err.message.includes('Set repo.owner and brand.id in config/omega.json5: the releases repo is <brand.id>-releases under that owner.'), `expected ${JSON.stringify(err.message)} to include ${JSON.stringify('Set repo.owner and brand.id in config/omega.json5: the releases repo is <brand.id>-releases under that owner.')}`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('fails when src/main.js is missing', step(async () => {
    const tmp = stageConsumer();
    fs.unlinkSync(path.join(tmp, 'src', 'main.js'));
    try {
      const err = await runAudit(tmp);
      assert.notStrictEqual(err, undefined);
      assert.match(err.message, /src\/main\.js not found/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('fails when brand.images.icon points to a missing file (build mode)', step(async () => {
    const tmp = stageConsumer({
      brand: { id: 'testapp', images: { icon: 'src/assets/icons/missing.png' } },
      app:   { appId: 'com.test.app', productName: 'TestApp' },
    });
    try {
      const err = await runAudit(tmp, { OMEGA_BUILD_MODE: 'true' });
      assert.notStrictEqual(err, undefined);
      assert.match(err.message, /icon.*not found/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('passes when icon is missing in dev mode (icon is packaging-only)', step(async () => {
    const tmp = stageConsumer({
      brand: { id: 'testapp', name: 'TestApp', images: { icon: 'src/assets/icons/missing.png' } },
      app:   { appId: 'com.test.app', productName: 'TestApp' },
    });
    try {
      const err = await runAudit(tmp);
      assert.strictEqual(err, null);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('fails on invalid startup.mode', step(async () => {
    const tmp = stageConsumer(
      { brand: { id: 'testapp' }, app: { appId: 'com.test.app', productName: 'TestApp' } },
      { startup: { mode: 'invisible' } },
    );
    try {
      const err = await runAudit(tmp);
      assert.notStrictEqual(err, undefined);
      assert.match(err.message, /startup\.mode "invisible" is not allowed/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('fails on invalid Windows signing strategy', step(async () => {
    const tmp = stageConsumer(
      { brand: { id: 'testapp', name: 'TestApp' }, app: { appId: 'com.test.app', productName: 'TestApp' } },
      { platforms: { windows: { signing: { strategy: 'banana' } } } },
    );
    try {
      const err = await runAudit(tmp);
      assert.notStrictEqual(err, undefined);
      assert.match(err.message, /platforms\.windows\.signing\.strategy "banana" is not allowed/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('fails on brand.id that is not a valid URL scheme', step(async () => {
    // brand.id doubles as the deep-link scheme: it must be lowercase, alnum/+/-/.
    const tmp = stageConsumer({
      brand: { id: 'My App!', name: 'X' },
    });
    try {
      const err = await runAudit(tmp);
      assert.notStrictEqual(err, undefined);
      assert.match(err.message, /brand\.id.*does not match.*deep-link scheme/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('collects multiple errors into one numbered list', step(async () => {
    // Multiple required fields missing + an invalid mode → must collect all into one
    // numbered list (not stop at first failure).
    const tmp = stageConsumer(
      { brand: {}, app: {} },
      { startup: { mode: 'invisible' } },
    );
    try {
      const err = await runAudit(tmp);
      assert.notStrictEqual(err, undefined);
      // brand.id, brand.name, startup.mode = 3 numbered lines.
      assert.match(err.message, /1\. /);
      assert.match(err.message, /2\. /);
      assert.match(err.message, /3\. /);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));
});
