// Build-layer tests for gulp/audit — schema + filesystem validation against the consumer config.
//
// audit operates on process.cwd() so we stage a fake consumer dir in a temp folder, chdir in,
// invoke the gulp task, and inspect what it does (calls done() vs calls done(err)).

require('@omega.js/devkit/test/temp-home');
const path    = require('path');
const fs      = require('fs');
const os      = require('os');
const jetpack = require('fs-jetpack');
const defineCases = require('@omega.js/devkit/test/define-cases');

const auditPath = path.join(__dirname, '..', '..', '..', 'gulp', 'tasks', 'audit.js');

function freshAudit() {
  // Clear require cache so each test gets a clean module (it loads the build module at require time).
  delete require.cache[require.resolve(auditPath)];
  return require(auditPath);
}

function stageConsumer(overrides = {}, desktopOverrides = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-audit-'));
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
    const origCwd = process.cwd();
    // Force build/publish env off — minimal scaffolds don't include icons/cert files.
    // Tests that want to exercise publish-mode checks pass env explicitly.
    // OMEGA_ENVIRONMENT is NAMED here, not blanked: it is the ONE environment
    // input ([#817](https://github.com/Omega-JS-Stack/omega/issues/817)), every
    // lane sets it, and an audit run is a dev-lane read. Naming it also keeps
    // the value from leaking between cases, because src/build.js writes it at
    // load from whichever lane flags were set when it was required.
    const baseEnv = { OMEGA_ENVIRONMENT: 'development', OMEGA_BUILD_MODE: '', OMEGA_IS_PUBLISH: '', OMEGA_IS_SERVER: '' };
    const allEnv  = { ...baseEnv, ...env };
    const origEnv = {};
    for (const k of Object.keys(allEnv)) {
      origEnv[k] = process.env[k];
      process.env[k] = allEnv[k];
    }
    process.chdir(cwd);
    try {
      const audit = freshAudit();
      audit((err) => resolve(err || null));
    } finally {
      process.chdir(origCwd);
      for (const [k, v] of Object.entries(origEnv)) {
        if (v === undefined) delete process.env[k];
        else if (v === '') delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
}

// The audit REPORTS through the logger, so a case that reads the report reads
// the console the logger writes to (warnings on `warn`, the ok line on `log`).
async function runAuditCapturing(cwd, env = {}) {
  const lines = [];
  const original = { log: console.log, warn: console.warn };
  console.log = (...args) => lines.push(args.join(' '));
  console.warn = (...args) => lines.push(args.join(' '));

  try {
    const err = await runAudit(cwd, env);
    return { err, output: lines.join('\n') };
  } finally {
    Object.assign(console, original);
  }
}

module.exports = defineCases({
  type: 'suite',
  layer: 'build',
  description: 'gulp/audit — config + filesystem validation',
  tests: [
    {
      name: 'passes on a minimal valid scaffold',
      run: async (ctx) => {
        const tmp = stageConsumer();
        try {
          const err = await runAudit(tmp);
          ctx.expect(err).toBeNull();
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      },
    },
    {
      // The schema is strict: a key nothing declares is what a typo (or a
      // legacy shape) looks like, and it fails the build naming the fix.
      name: 'an undeclared key fails the audit, naming omega migrate',
      run: async (ctx) => {
        const tmp = stageConsumer({ brand: { id: 'testapp', name: 'TestApp' } }, { notAKey: true });
        try {
          const err = await runAudit(tmp);
          ctx.expect(err).toBeDefined();
          ctx.expect(err.message).toMatch(/config\.notAKey is not a key the schema declares/);
          ctx.expect(err.message).toMatch(/npx omega migrate/);
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      },
    },
    {
      // The resolved config carries the company the loader fills and the
      // environment the build attaches: neither is the brand's key.
      name: 'a clean config passes with the loader-filled and build-attached keys on it',
      run: async (ctx) => {
        const tmp = stageConsumer({ brand: { id: 'testapp', name: 'TestApp' } }, { electronBuilder: { mac: { hardenedRuntime: true } } });
        try {
          const { err, output } = await runAuditCapturing(tmp);
          ctx.expect(err).toBeNull();
          ctx.expect(output).toMatch(/audit ok \(0 warnings\)/);
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      },
    },
    {
      name: 'fails when brand.id is missing',
      run: async (ctx) => {
        const tmp = stageConsumer({ brand: {} });
        try {
          const err = await runAudit(tmp);
          ctx.expect(err).toBeDefined();
          ctx.expect(err.message).toMatch(/brand\.id is required/);
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      },
    },
    {
      name: 'fails when brand.name is missing',
      run: async (ctx) => {
        // brand.name is now required (it drives the productName default).
        const tmp = stageConsumer({ brand: { id: 'x' } });
        try {
          const err = await runAudit(tmp);
          ctx.expect(err).toBeDefined();
          ctx.expect(err.message).toMatch(/brand\.name is required/);
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      },
    },
    {
      name: 'passes when only brand.id + brand.name set (appId/productName auto-derive)',
      run: async (ctx) => {
        const tmp = stageConsumer({ brand: { id: 'x', name: 'X' } });
        try {
          const err = await runAudit(tmp);
          ctx.expect(err).toBeNull();
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      },
    },
    {
      name: 'publish mode: a bare `releases: {}` passes, since the repo derives as `<brand.id>-releases` (#799, #883)',
      run: async (ctx) => {
        const tmp = stageConsumer(
          { brand: { id: 'acme', name: 'Acme', images: { icon: 'icon.png' } }, repo: { provider: 'github', owner: 'Acme-Org' } },
          { releases: {} },
        );
        jetpack.write(path.join(tmp, 'icon.png'), 'stub');
        try {
          const err = await runAudit(tmp, { OMEGA_BUILD_MODE: 'true', OMEGA_IS_PUBLISH: 'true' });
          ctx.expect(err).toBeNull();
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      },
    },
    {
      name: 'publish mode: an UNADDRESSABLE releases repo fails, naming the default (#799)',
      run: async (ctx) => {
        // No brand.id and no repo owner: nothing in the config can name a repo,
        // which is the only way the gate fires now.
        const tmp = stageConsumer({ brand: { name: 'Acme', images: { icon: 'icon.png' } } }, { releases: {} });
        jetpack.write(path.join(tmp, 'icon.png'), 'stub');
        try {
          const err = await runAudit(tmp, { OMEGA_BUILD_MODE: 'true', OMEGA_IS_PUBLISH: 'true' });
          ctx.expect(err).toBeDefined();
          ctx.expect(err.message).toMatch(/releases repo is unaddressable/);
          ctx.expect(err.message).toMatch(/<brand\.id>-releases/);
          ctx.expect(err.message).toContain('Set repo.owner and brand.id in config/omega.json5: the releases repo is <brand.id>-releases under that owner.');
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      },
    },
    {
      name: 'fails when src/main.js is missing',
      run: async (ctx) => {
        const tmp = stageConsumer();
        fs.unlinkSync(path.join(tmp, 'src', 'main.js'));
        try {
          const err = await runAudit(tmp);
          ctx.expect(err).toBeDefined();
          ctx.expect(err.message).toMatch(/src\/main\.js not found/);
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      },
    },
    {
      name: 'fails when brand.images.icon points to a missing file (build mode)',
      run: async (ctx) => {
        const tmp = stageConsumer({
          brand: { id: 'testapp', images: { icon: 'src/assets/icons/missing.png' } },
          app:   { appId: 'com.test.app', productName: 'TestApp' },
        });
        try {
          const err = await runAudit(tmp, { OMEGA_BUILD_MODE: 'true' });
          ctx.expect(err).toBeDefined();
          ctx.expect(err.message).toMatch(/icon.*not found/);
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      },
    },
    {
      name: 'passes when icon is missing in dev mode (icon is packaging-only)',
      run: async (ctx) => {
        const tmp = stageConsumer({
          brand: { id: 'testapp', name: 'TestApp', images: { icon: 'src/assets/icons/missing.png' } },
          app:   { appId: 'com.test.app', productName: 'TestApp' },
        });
        try {
          const err = await runAudit(tmp);
          ctx.expect(err).toBeNull();
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      },
    },
    {
      name: 'fails on invalid startup.mode',
      run: async (ctx) => {
        const tmp = stageConsumer(
          { brand: { id: 'testapp' }, app: { appId: 'com.test.app', productName: 'TestApp' } },
          { startup: { mode: 'invisible' } },
        );
        try {
          const err = await runAudit(tmp);
          ctx.expect(err).toBeDefined();
          ctx.expect(err.message).toMatch(/startup\.mode "invisible" is not allowed/);
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      },
    },
    {
      name: 'fails on invalid Windows signing strategy',
      run: async (ctx) => {
        const tmp = stageConsumer(
          { brand: { id: 'testapp', name: 'TestApp' }, app: { appId: 'com.test.app', productName: 'TestApp' } },
          { platforms: { windows: { signing: { strategy: 'banana' } } } },
        );
        try {
          const err = await runAudit(tmp);
          ctx.expect(err).toBeDefined();
          ctx.expect(err.message).toMatch(/platforms\.windows\.signing\.strategy "banana" is not allowed/);
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      },
    },
    {
      name: 'fails on brand.id that is not a valid URL scheme',
      run: async (ctx) => {
        // brand.id doubles as the deep-link scheme — must be lowercase, alnum/+/-/.
        const tmp = stageConsumer({
          brand: { id: 'My App!', name: 'X' },
        });
        try {
          const err = await runAudit(tmp);
          ctx.expect(err).toBeDefined();
          ctx.expect(err.message).toMatch(/brand\.id.*does not match.*deep-link scheme/);
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      },
    },
    {
      name: 'collects multiple errors into one numbered list',
      run: async (ctx) => {
        // Multiple required fields missing + an invalid mode → must collect all into one
        // numbered list (not stop at first failure).
        const tmp = stageConsumer(
          { brand: {}, app: {} },
          { startup: { mode: 'invisible' } },
        );
        try {
          const err = await runAudit(tmp);
          ctx.expect(err).toBeDefined();
          // brand.id, brand.name, startup.mode = 3 numbered lines.
          ctx.expect(err.message).toMatch(/1\. /);
          ctx.expect(err.message).toMatch(/2\. /);
          ctx.expect(err.message).toMatch(/3\. /);
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      },
    },
  ],
});
