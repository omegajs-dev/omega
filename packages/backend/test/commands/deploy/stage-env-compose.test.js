/**
 * Test: `dist/.env` is COMPOSED from the env cascade on every stage.
 *
 * Humans and the manager edit the brand root's .env and its company's; the
 * target's own .env is an optional per-key override. A key added to the root
 * .env reaches the deployed artifact with no `manage` run in between.
 *
 * Also pinned here: the watcher's env inputs (the brand-root and company .env
 * paths) and the company's config folder. The watch itself is fs.watch on real
 * directories: this asserts the PATH RESOLUTION it wires up, which is the part
 * that can silently be wrong.
 */
const fs = require('fs');
const path = require('path');
const jetpack = require('fs-jetpack');
const JSON5 = require('json5');

const { stageFunctions, envWatchInputs, watchAndStage } = require('../../../dist/cli/utils/stage-functions.js');
const { ENV_FILE } = require('../../../dist/vendor/devkit/env-file.js');
const { collectTargetSecrets } = require('../../../dist/vendor/devkit/target-secrets.js');
const TestCommand = require('../../../dist/cli/commands/test.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, waitTimedOut, SPAWN_TIMEOUT } = require('@omega.js/backend/test');

/**
 * A backend target inside a brand monorepo whose brand names a COMPANY:
 * the parent brand's company/ tree holds the shared .env and config, and the
 * machine registry (the suite's scratch home) says where the parent is.
 */
function seedBrand({ companyEnv, companyConfig, brandEnv, brandEnvOverlays, brandConfig, brandConfigOverlays, targetEnv }) {
  const root = fs.realpathSync(mkTmp('omega-stage-env-'));
  const parentRoot = path.join(root, 'parent');
  const companyRoot = path.join(parentRoot, 'company');
  const brandRoot = path.join(root, 'brand');
  const targetDir = path.join(brandRoot, 'targets', 'backend');

  jetpack.write(path.join(parentRoot, 'config', 'omega.json5'), JSON.stringify({
    brand: { id: 'fixture-co', name: 'Fixture Co', url: 'https://fixture-co.test' },
    company: { id: 'self' },
  }));
  jetpack.write(path.join(companyRoot, '.env'), companyEnv || '');
  if (companyConfig !== undefined) jetpack.write(path.join(companyRoot, 'config', 'omega.json5'), companyConfig);
  jetpack.write(path.join(process.env.OMEGA_HOME, 'brands.json'), JSON.stringify({ 'fixture-co': { root: parentRoot } }));
  jetpack.write(path.join(brandRoot, 'config', 'omega.json5'), JSON.stringify({
    brand: { id: 'fixture', name: 'Fixture Brand', url: 'https://fixture.test' },
    company: { id: 'fixture-co' },
    targets: { backend: { type: 'backend' } },
    ...(brandConfig || {}),
  }));
  // The config half of the same pair: `omega.<environment>.json5` beside
  // the brand file, exactly where `.env.<environment>` sits beside the .env.
  for (const [environment, contents] of Object.entries(brandConfigOverlays || {})) {
    jetpack.write(path.join(brandRoot, 'config', `omega.${environment}.json5`), JSON.stringify(contents));
  }

  jetpack.write(path.join(targetDir, 'package.json'), JSON.stringify({ name: 'fixture-backend', version: '0.0.0' }));
  jetpack.write(path.join(targetDir, 'src', 'index.js'), '// fixture backend entry\n');
  if (brandEnv !== undefined) jetpack.write(path.join(brandRoot, '.env'), brandEnv);
  for (const [environment, contents] of Object.entries(brandEnvOverlays || {})) {
    jetpack.write(path.join(brandRoot, `.env.${environment}`), contents);
  }
  if (targetEnv !== undefined) jetpack.write(path.join(targetDir, '.env'), targetEnv);

  return { root, brandRoot, companyRoot, targetDir };
}

/** The staged dist/.env, parsed. */
function stagedEnv(targetDir, options) {
  stageFunctions({ projectDir: targetDir, ...options });
  return require('dotenv').parse(jetpack.read(path.join(targetDir, 'dist', '.env')) || '');
}

/** One key out of the dist/.env sitting on disk right now (no re-stage). */
function stagedValue(targetDir, key) {
  return require('dotenv').parse(jetpack.read(path.join(targetDir, 'dist', '.env')) || '')[key];
}

/** The composed config sitting on disk right now (no re-stage). */
function stagedConfig(targetDir) {
  return JSON5.parse(jetpack.read(path.join(targetDir, 'dist', 'config', 'omega.json5')));
}

// How often an unarmed watch's input is touched again.
const RETOUCH_MS = 250;

/**
 * Wait until the watcher's log reports the re-stage a touch of `touchFile`
 * causes: proof that the FSEvents stream behind that directory is delivering.
 * A write landing before the stream arms is lost, not delayed, so the touch is
 * re-written every RETOUCH_MS until the line arrives.
 *
 * @param {object} t - The case's context.
 * @param {string[]} lines - The array the watcher's `log` sink pushes into.
 * @param {string} touchFile - A stage input the watcher filters in.
 * @param {string} contents - Its current contents, so nothing staged changes.
 * @param {{ reason: string, timeout?: number }} options - The reason the re-stage line names, and the window.
 */
async function waitUntilArmed(t, lines, touchFile, contents, { reason, timeout = SPAWN_TIMEOUT }) {
  const expected = `Re-staged dist/ (${reason} changed)`;
  const start = lines.length;
  let touchedAt = 0;

  await t.waitFor(() => {
    if (Date.now() - touchedAt >= RETOUCH_MS) {
      jetpack.write(touchFile, contents);
      touchedAt = Date.now();
    }
    assert.ok(lines.slice(start).includes(expected), `The watcher never logged "${expected}" for ${touchFile}; it logged: ${JSON.stringify(lines.slice(start))}`);
  }, { timeout });
}

describe('Stage composes dist/.env from the cascade (brand root ← target override)', () => {
  test('a-brand-root-key-the-schema-names-reaches-dist-env', async () => {
    const { root, targetDir } = seedBrand({
      companyEnv: 'ANTHROPIC_API_KEY="company-anthropic"\n',
      brandEnv: 'GH_TOKEN="brand-gh"\nCONNECTIONS_GOOGLE_CLIENT_ID="brand-oauth-id"\nCHROME_CLIENT_ID="brand-chrome-client"\nGOOGLE_ANALYTICS_SECRET_BACKEND="brand-stream"\n',
    });

    try {
      const env = stagedEnv(targetDir);

      assert.strictEqual(env.GH_TOKEN, 'brand-gh', 'a brand-root key the backend schema names must reach the artifact');
      assert.strictEqual(env.CONNECTIONS_GOOGLE_CLIENT_ID, 'brand-oauth-id', 'the connections pattern family composes too');
      assert.strictEqual(env.ANTHROPIC_API_KEY, 'company-anthropic', 'the company layer fills the gaps');
      assert.strictEqual(env.GOOGLE_ANALYTICS_SECRET, 'brand-stream', "the backend's own GA4 stream secret arrives renamed");
      assert.strictEqual(env.CHROME_CLIENT_ID, undefined, 'a key the schema names for the extension only never joins the functions upload');
    } finally {
      jetpack.remove(root);
    }
  });

  // On a runner the target's .env is the one its workflow wrote, and there is no other
  test('the-analytics-secret-a-workflow-writes-into-the-target-env-reaches-dist-env-under-the-name-the-code-reads', async () => {
    const { targetDir } = seedBrand({ targetEnv: 'GOOGLE_ANALYTICS_SECRET_BACKEND="backend-stream"\n' });

    const env = stagedEnv(targetDir, { environment: 'production' });

    assert.deepStrictEqual(Object.entries(env).filter(([key]) => key.includes('ANALYTICS')), [['GOOGLE_ANALYTICS_SECRET', 'backend-stream']]);
  });

  test('the-staged-env-and-the-fixture-env-share-one-file-name', async () => {
    // The env file's name has one home, devkit's ENV_FILE:
    // the stage writes dist/<it>, and the self-test fixture seeds <it>.
    const { root, targetDir } = seedBrand({ brandEnv: 'GH_TOKEN="brand-gh"\n' });
    const fixture = mkTmp('omega-fixture-env-name-');

    try {
      assert.strictEqual(ENV_FILE, '.env', 'the name Firebase reads beside the functions source');

      stageFunctions({ projectDir: targetDir });
      const staged = require('dotenv').parse(jetpack.read(path.join(targetDir, 'dist', ENV_FILE)) || '');
      assert.strictEqual(staged.GH_TOKEN, 'brand-gh', 'the composed env lands at dist/ENV_FILE');

      new TestCommand({ firebaseProjectPath: fixture, argv: {}, options: {} }).ensureFixtureEnv(fixture);
      const seeded = require('dotenv').parse(jetpack.read(path.join(fixture, ENV_FILE)) || '');
      assert.strictEqual(Object.keys(seeded).length > 0, true, 'the fixture env is seeded under the same name');
    } finally {
      jetpack.remove(root);
      jetpack.remove(fixture);
    }
  });

  // Firebase's own .env reader turns the `\t` in C:\temp into a tab, so
  // the stage refuses the value by key, and the wipe before it means no
  // dist/.env is left on disk at all.
  test('a-value-firebase-would-decode-differently-is-refused-before-dist-env-is-written', async () => {
    const { root, targetDir } = seedBrand({ targetEnv: 'X="C:\\temp"\nSAFE_KEY="plain"\n' });

    try {
      assert.throws(() => stageFunctions({ projectDir: targetDir }), (error) => /\bX\b/.test(error.message)
          && !error.message.includes('C:\\temp')
          && !error.message.includes('SAFE_KEY'));
      assert.strictEqual(jetpack.exists(path.join(targetDir, 'dist', '.env')), false, 'the refused stage must not write dist/.env');
    } finally {
      jetpack.remove(root);
    }
  });

  // The backend deploy runs on a runner, so the license key is delivered to
  // this target (`ci`) and the precheck publishes it as the repo secret the
  // workflow injects. The ARTIFACT is the narrower half: a functions upload
  // must never carry the brand's license key.
  test('the-license-key-rides-the-deploy-process-never-the-upload', async () => {
    const { root, targetDir } = seedBrand({
      brandEnv: 'OMEGA_LICENSE_KEY="omg_live_brand"\nOMEGA_ADMIN_KEY="brand-admin"\n',
    });

    try {
      const env = stagedEnv(targetDir, { environment: 'production', licenseStatus: 'licensed' });

      assert.strictEqual(env.OMEGA_LICENSE_KEY, undefined, 'a runner-only key never lands in the .env the upload ships with');
      assert.strictEqual(env.OMEGA_LICENSE_STATUS, 'licensed', 'the VERDICT is what the artifact carries');
      assert.strictEqual(env.OMEGA_ADMIN_KEY, 'brand-admin', 'every `env` delivery still composes');
    } finally {
      jetpack.remove(root);
    }
  });

  // One brand .env serves every target, so the website's token sits beside the backend's own keys
  test('the-websites-cloudflare-token-never-joins-the-functions-upload', async () => {
    const { targetDir } = seedBrand({ brandEnv: 'CLOUDFLARE_TOKEN="cf-token"\nGH_TOKEN="brand-gh"\n' });

    const env = stagedEnv(targetDir, { environment: 'production' });

    assert.deepStrictEqual({ CLOUDFLARE_TOKEN: env.CLOUDFLARE_TOKEN, GH_TOKEN: env.GH_TOKEN }, { CLOUDFLARE_TOKEN: undefined, GH_TOKEN: 'brand-gh' });
  });

  // How a brand's own backend code keeps reading a token omega sends to the website alone
  test('a-key-of-the-brands-own-in-the-backends-env-reaches-its-upload-and-no-other-target', async () => {
    const { brandRoot, targetDir } = seedBrand({
      targetEnv: 'ACME_CLOUDFLARE_TOKEN="cf-own"\n',
      brandConfig: { targets: { backend: { type: 'backend' }, web: { type: 'web' } } },
    });
    const website = path.join(brandRoot, 'targets', 'web');
    jetpack.write(path.join(website, 'package.json'), JSON.stringify({ name: 'fixture-web', version: '0.0.0' }));

    assert.strictEqual(stagedEnv(targetDir, { environment: 'production' }).ACME_CLOUDFLARE_TOKEN, 'cf-own');
    assert.strictEqual(collectTargetSecrets({ targetDir, target: 'backend' }).ACME_CLOUDFLARE_TOKEN, 'cf-own', 'the runner that stages it is handed it');
    assert.deepStrictEqual(collectTargetSecrets({ targetDir: website, target: 'web' }), {});
  });

  test('the-target-env-wins-per-key', async () => {
    const { root, targetDir } = seedBrand({
      brandEnv: 'GH_TOKEN="brand-gh"\nOPENAI_API_KEY="brand-openai"\n',
      targetEnv: 'GH_TOKEN="target-gh"\nSOME_BESPOKE_KEY="target-only"\n',
    });

    try {
      const env = stagedEnv(targetDir);

      assert.strictEqual(env.GH_TOKEN, 'target-gh', "the target's own .env is the per-key override");
      assert.strictEqual(env.OPENAI_API_KEY, 'brand-openai', 'keys it does not override still come from the brand root');
      assert.strictEqual(env.SOME_BESPOKE_KEY, 'target-only', 'a key the schema does not know passes through from the target layer');
    } finally {
      jetpack.remove(root);
    }
  });

  // One key, one flat artifact: a deploy composes base + production,
  // the emulator base + development, a test lane base + testing. No other
  // environment's file ever rides along.
  test('each-lane-stages-its-own-environment-overlay', async () => {
    const { root, targetDir } = seedBrand({
      brandEnv: 'STRIPE_SECRET_KEY="sk_live_base"\nGH_TOKEN="brand-gh"\n',
      brandEnvOverlays: {
        development: 'STRIPE_SECRET_KEY="sk_test_dev"\n',
        testing: 'STRIPE_SECRET_KEY="sk_test_lane"\n',
      },
    });

    try {
      const local = stagedEnv(targetDir, { environment: 'development' });
      assert.strictEqual(local.STRIPE_SECRET_KEY, 'sk_test_dev', 'the emulator reads the development overlay');
      assert.strictEqual(local.GH_TOKEN, 'brand-gh', 'a key no overlay touches still comes from the base');

      const lane = stagedEnv(targetDir, { environment: 'testing' });
      assert.strictEqual(lane.STRIPE_SECRET_KEY, 'sk_test_lane', 'a test lane reads the testing overlay');

      const upload = stagedEnv(targetDir, { environment: 'production' });
      assert.strictEqual(upload.STRIPE_SECRET_KEY, 'sk_live_base', 'the deploy composes base + production: no overlay exists, so the base ships');
      assert.strictEqual(Object.keys(upload).filter((key) => key.endsWith('_DEV')).length, 0, 'nothing named _DEV survives anywhere');
    } finally {
      jetpack.remove(root);
    }
  });

  // The CONFIG overlay follows the same word the .env overlay above
  // it does. The compose runs on a machine whose ambient answer is
  // `development` (a terminal, a runner), so the lane names what the
  // artifact is FOR and the upload carries that environment's values only.
  test('each-lane-stages-its-own-config-overlay', async () => {
    const { root, targetDir } = seedBrand({
      brandConfig: { payment: { providers: { stripe: { publishableKey: 'pk_live_base' } } } },
      brandConfigOverlays: {
        development: { payment: { providers: { stripe: { publishableKey: 'pk_test_dev' } } } },
      },
    });

    const stagedFor = (environment) => {
      stageFunctions({ projectDir: targetDir, environment });
      return stagedConfig(targetDir);
    };

    try {
      const upload = stagedFor('production');
      assert.strictEqual(upload.payment.providers.stripe.publishableKey, 'pk_live_base', 'the deploy upload carries the base value, never the development override');

      const local = stagedFor('development');
      assert.strictEqual(local.payment.providers.stripe.publishableKey, 'pk_test_dev', 'a local stage carries the development overlay, the same word its .env used');
    } finally {
      jetpack.remove(root);
    }
  });

  test('no-overlay-file-leaves-the-staged-env-exactly-as-it-was', async () => {
    const { root, targetDir } = seedBrand({
      brandEnv: 'STRIPE_SECRET_KEY="sk_test_base"\nGH_TOKEN="brand-gh"\n',
    });

    try {
      const development = stagedEnv(targetDir, { environment: 'development' });
      const production = stagedEnv(targetDir, { environment: 'production' });

      assert.deepStrictEqual(development, production, 'with no overlay authored, every environment stages the same artifact');
      assert.strictEqual(production.STRIPE_SECRET_KEY, 'sk_test_base');
    } finally {
      jetpack.remove(root);
    }
  });

  // OMEGA_LICENSE_STATUS is the one COMPUTED key in dist/.env: the
  // deploy's license verdict, which no cascade layer supplies. Every local
  // lane stages without it, and an artifact with no status behaves exactly
  // as it did before the gate existed.
  test('only-a-deploy-stamps-the-license-verdict-into-the-artifact', async () => {
    const { root, targetDir } = seedBrand({
      brandEnv: 'GH_TOKEN="brand-gh"\nOMEGA_LICENSE_KEY="brand-license-key"\n',
    });

    try {
      const local = stagedEnv(targetDir, { environment: 'development' });
      assert.strictEqual(local.OMEGA_LICENSE_STATUS, undefined, 'a local stage resolves no verdict, so it stamps none');
      assert.strictEqual(local.OMEGA_LICENSE_KEY, undefined, 'and the KEY itself never rides the functions upload');

      const deploy = stagedEnv(targetDir, { environment: 'production', licenseStatus: 'keyless' });
      assert.strictEqual(deploy.OMEGA_LICENSE_STATUS, 'keyless', "the deploy's verdict is what the runtime payment gate reads");
      assert.strictEqual(deploy.OMEGA_LICENSE_KEY, undefined, 'still only the verdict, never the key');
      assert.strictEqual(deploy.GH_TOKEN, 'brand-gh', 'the composed cascade is otherwise untouched');

      const licensed = stagedEnv(targetDir, { environment: 'production', licenseStatus: 'licensed' });
      assert.strictEqual(licensed.OMEGA_LICENSE_STATUS, 'licensed');
    } finally {
      jetpack.remove(root);
    }
  });

  test('the-stage-reports-delivered-key-names-and-their-layer', async () => {
    const { root, targetDir } = seedBrand({
      brandEnv: 'GH_TOKEN="brand-gh"\n',
      targetEnv: 'OPENAI_API_KEY="target-openai"\n',
    });

    const lines = [];

    try {
      stageFunctions({ projectDir: targetDir, log: (message) => lines.push(message) });
      const output = lines.join('\n');

      assert.match(output, /GH_TOKEN \(brand\)/, 'the log names the key and the layer it came from');
      assert.match(output, /OPENAI_API_KEY \(target\)/, 'a target-layer key is reported as such');
      assert.strictEqual(output.includes('brand-gh'), false, 'a .env VALUE is never printed');
      assert.strictEqual(output.includes('target-openai'), false, 'a .env VALUE is never printed');
    } finally {
      jetpack.remove(root);
    }
  });

  test('the-watcher-watches-the-brand-root-and-company-env', async () => {
    const { root, brandRoot, companyRoot, targetDir } = seedBrand({
      companyEnv: '',
      brandEnv: '',
      brandEnvOverlays: { development: '', production: '' },
    });

    try {
      const inputs = envWatchInputs(targetDir, { environment: 'development' });
      const watched = inputs.map((input) => input.file);

      assert.deepStrictEqual(watched, [
        path.join(companyRoot, '.env'),
        path.join(companyRoot, '.env.development'),
        path.join(brandRoot, '.env'),
        path.join(brandRoot, '.env.development'),
      ], "the company and brand-root .env and the lane's own overlays are stage inputs, weakest first, resolved through the chain");
      assert.deepStrictEqual(inputs.map((input) => input.level), ['company', 'company', 'brand', 'brand']);
      assert.ok(!watched.includes(path.join(brandRoot, '.env.production')), "another environment's overlay is no input of a development stage, though the file is there");
    } finally {
      jetpack.remove(root);
    }
  });

  // The overlay is a first-class layer, so it is a first-class WATCH
  // input: a `.env.development` edit at the brand root (or in the target's
  // own root) has to reach a running dev server exactly like a `.env` edit.
  test('an-overlay-edit-re-stages-like-a-plain-env-edit', async (t) => {
    const { root, brandRoot, targetDir } = seedBrand({
      brandEnv: 'GH_TOKEN="brand-gh"\n',
      brandEnvOverlays: { development: 'GH_TOKEN="dev-first"\n' },
      targetEnv: 'SAFE_KEY="plain"\n',
    });

    stageFunctions({ projectDir: targetDir, environment: 'development' });
    assert.strictEqual(stagedValue(targetDir, 'GH_TOKEN'), 'dev-first', 'the first stage reads the overlay');

    const lines = [];
    const watcher = watchAndStage({ projectDir: targetDir, environment: 'development', debounceMs: 20, log: (line) => lines.push(line) });

    // An edit counts only once the re-stage names the overlay itself: macOS can
    // replay the fixture's own writes to a fresh watcher, and those land before
    // the armed handshake's touch, never after it.
    const restagedFor = (reason, from) => t.waitFor(() => assert.ok(lines.slice(from).includes(`Re-staged dist/ (${reason} changed)`), `the watcher re-staged for ${reason}; it logged: ${JSON.stringify(lines.slice(from))}`), { timeout: SPAWN_TIMEOUT });

    try {
      await waitUntilArmed(t, lines, path.join(brandRoot, '.env'), 'GH_TOKEN="brand-gh"\n', { reason: 'brand .env' });
      const brandEdit = lines.length;
      jetpack.write(path.join(brandRoot, '.env.development'), 'GH_TOKEN="dev-second"\n');
      await restagedFor('brand .env.development', brandEdit);
      assert.strictEqual(stagedValue(targetDir, 'GH_TOKEN'), 'dev-second', 'a brand-root .env.development edit re-stages');

      await waitUntilArmed(t, lines, path.join(targetDir, '.env'), 'SAFE_KEY="plain"\n', { reason: '.env' });
      const targetEdit = lines.length;
      jetpack.write(path.join(targetDir, '.env.development'), 'GH_TOKEN="target-dev"\n');
      await restagedFor('.env.development', targetEdit);
      assert.strictEqual(stagedValue(targetDir, 'GH_TOKEN'), 'target-dev', "the target root's own .env.development is a stage input too");
    } finally {
      watcher.close();
      jetpack.remove(root);
    }
  });

  test('a-company-config-edit-re-stages-and-says-so', async (t) => {
    const companyConfig = '{ payment: { currency: "EUR" } }\n';
    const { companyRoot, targetDir } = seedBrand({ companyConfig });
    const companyFile = path.join(companyRoot, 'config', 'omega.json5');

    stageFunctions({ projectDir: targetDir, environment: 'development' });
    assert.strictEqual(stagedConfig(targetDir).payment.currency, 'EUR', 'the first stage reads the company');

    const lines = [];
    const watcher = watchAndStage({ projectDir: targetDir, environment: 'development', debounceMs: 20, log: (line) => lines.push(line) });
    t.after(() => watcher.close());

    await waitUntilArmed(t, lines, companyFile, companyConfig, { reason: 'company config' });
    jetpack.write(companyFile, '{ payment: { currency: "GBP" } }\n');
    await t.waitFor(() => assert.strictEqual(stagedConfig(targetDir).payment.currency, 'GBP'), { timeout: SPAWN_TIMEOUT });
  });

  test('a-brand-with-no-company-watches-none', async (t) => {
    const brandEnv = 'GH_TOKEN="brand-gh"\n';
    // The company is on this machine; the brand names none
    const { companyRoot, brandRoot, targetDir } = seedBrand({ companyConfig: '{ payment: { currency: "EUR" } }\n', brandEnv, brandConfig: { company: undefined } });

    const lines = [];
    const watcher = watchAndStage({ projectDir: targetDir, environment: 'development', debounceMs: 20, log: (line) => lines.push(line) });
    t.after(() => watcher.close());

    await waitUntilArmed(t, lines, path.join(brandRoot, '.env'), brandEnv, { reason: 'brand .env' });
    jetpack.write(path.join(companyRoot, 'config', 'omega.json5'), '{ payment: { currency: "GBP" } }\n');
    // The re-stage of a later brand edit is in, so one the company's edit caused would be too
    await waitUntilArmed(t, lines, path.join(brandRoot, '.env'), brandEnv, { reason: 'brand .env' });
    assert.deepStrictEqual(lines.filter((line) => line.startsWith('Re-staged dist/ (company')), []);
  });

  // An empty target fails every re-stage, so the watcher logs only
  // `Re-stage failed: ...`: the handshake has to throw, never return.
  test('the-armed-handshake-throws-when-nothing-ever-re-stages', async (t) => {
    const dir = fs.realpathSync(mkTmp('omega-stage-env-dead-'));
    const lines = [];
    const watcher = watchAndStage({ projectDir: dir, environment: 'development', debounceMs: 20, log: (line) => lines.push(line) });
    t.after(() => watcher.close());

    await assert.rejects(
      waitUntilArmed(t, lines, path.join(dir, 'package.json'), '{}\n', { reason: 'package.json', timeout: RETOUCH_MS * 4 }),
      (error) => waitTimedOut(error) && error.cause.message.includes(path.join(dir, 'package.json')),
      'a watcher that never re-stages fails the handshake by name',
    );
  });

  test('a-standalone-target-has-no-brand-or-company-env-to-watch', async () => {
    assert.deepStrictEqual(envWatchInputs(fs.realpathSync(mkTmp('omega-stage-env-solo-'))), [], 'nothing above a standalone target: nothing extra to watch');
  });
});
