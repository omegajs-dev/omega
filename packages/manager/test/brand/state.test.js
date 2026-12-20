/**
 * brandState(cwd): the one read of what a folder is (empty, unrelated files, a
 * template copy, a half-done brand, a finished brand, a legacy brand), what it
 * lacks, and the one next command. Every brand here is born through the real
 * onboarding with flags and no terminal; a read never changes a file.
 */
const assert = require('node:assert/strict');
const { describe, test, ownEnv, runOk } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

// Before the source loads: no real npm install, dev stack or GitHub call
const { folder, quietly } = require('../lib/onboard-seams.js');

const { ENV_SCHEMA, loadConfig } = require('@omega.js/config');
const { runOnboard } = require('../../src/onboard.js');
const { brandState: readBrandState, STATES } = require('../../src/lib/brand-state.js');
const { toolProbe } = require('../lib/tool-probe.js');
const { stageTemplate } = require('../lib/brand-template.js');
const { snapshot } = require('../lib/tree-snapshot.js');
const { install } = require('../lib/brand-install.js');

/** brandState with every machine tool present unless `options` hands in its own probe. */
const brandState = (cwd, options = {}) => readBrandState(cwd, { execFn: toolProbe(), ...options });

const FLAGS = { id: 'acme', name: 'Acme', url: 'https://acme.test', manage: false, dev: false, execFn: toolProbe() };

// Keys only the backend reads, so a brand with no backend never lacks one
const BACKEND_ONLY_KEYS = [
  'OMEGA_ADMIN_KEY', 'OMEGA_WEBHOOK_KEY', 'OMEGA_NAMESPACE', 'UNSUBSCRIBE_HMAC_KEY',
  'RECAPTCHA_SECRET_KEY', 'HCAPTCHA_SECRET', 'META_ACCESS_TOKEN', 'TIKTOK_ACCESS_TOKEN',
  'SENDGRID_API_KEY', 'BEEHIIV_API_KEY', 'STRIPE_SECRET_KEY', 'PAYPAL_CLIENT_SECRET',
  'CHARGEBEE_API_KEY', 'COINBASE_COMMERCE_API_KEY', 'GOOGLE_ANALYTICS_SECRET_BACKEND',
  'ANTHROPIC_API_KEY', 'NEVERBOUNCE_API_KEY', 'ZEROBOUNCE_API_KEY',
];

// Keys only an operator of that product holds, so a new brand never owes one
const OPERATOR_ONLY_KEYS = ['SLAPFORM_SERVICE_ACCOUNT', 'CHATSY_SERVICE_ACCOUNT', 'REPLYIFY_SERVICE_ACCOUNT', 'SERVER_SERVICE_ACCOUNT'];

// The keys OMEGA mints for a backend: generated, never asked
const MINTED_KEYS = ['OMEGA_ADMIN_KEY', 'OMEGA_WEBHOOK_KEY', 'OMEGA_NAMESPACE', 'UNSUBSCRIBE_HMAC_KEY'];

// ─── Fixtures ────────────────────────────────────────────────────────────────

/** A brand onboarded with flags and no terminal, its dependencies not installed; the case <t> captures its output. */
async function onboarded(t, targets = 'web,backend') {
  const root = folder('acme');
  const { report } = await quietly(t, () => runOnboard(root, { ...FLAGS, targets }));
  assert.strictEqual(report.valid, true, 'the fixture brand onboarded clean');
  return root;
}

/** A finished brand: onboarded, then installed. */
async function completeBrand(t, targets) {
  return install(await onboarded(t, targets));
}

/** Give the brand config a retired key, every other line as onboarding wrote it. */
function withRetiredKey(root) {
  const file = path.join(root, 'config', 'omega.json5');
  const config = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, config.replace(/^\{$/m, '{\n  slapform: { endpoint: "https://slapform.test/f/abc" },'));
  return root;
}

/** A finished brand as a fresh clone leaves it: only tracked files, then installed. */
async function clonedBrand(t) {
  const source = await onboarded(t);
  const root = path.join(path.dirname(source), 'acme-clone');
  runOk('git', ['-C', path.dirname(source), 'clone', '-q', source, root]);
  return install(root);
}

/** Turn a gating service on: Sentry chosen as the monitoring provider. */
function withSentry(root) {
  const file = path.join(root, 'config', 'omega.json5');
  const config = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, config.replace(/^\{$/m, '{\n  monitoring: { providers: { sentry: { org: "acme" } } },'));
  return root;
}

/**
 * Read the brand with an empty .env and an env holding no schema key, so
 * nothing from the machine or an earlier test fills a gap.
 */
function stateWithEmptyEnv(root) {
  fs.writeFileSync(path.join(root, '.env'), '');
  return brandState(root, { env: ownEnv(ENV_SCHEMA.filter(({ name }) => name).map(({ name }) => name)) });
}

/** The keys of the env rows whose `optional` is exactly `optional`. */
const envKeys = (report, optional) => report.missing.env.filter((entry) => entry.optional === optional).map((entry) => entry.key);

/** A missing-list entry holds a gap: a non-empty list, or a truthy flag. */
const listed = (value) => (Array.isArray(value) ? value.length > 0 : Boolean(value));

/** The target `inTarget` names, whether it holds the name or a record of it. */
const targetName = (inTarget) => (typeof inTarget === 'string' ? inTarget : inTarget.name);

describe('brand-state', () => {
  // ─── The names ───────────────────────────────────────────────────────────────
  test('STATES are the six states', () => {
    assert.deepStrictEqual([...STATES].sort(), ['brand', 'empty', 'half-done', 'legacy', 'template', 'unrelated']);
  });

  // ─── One test per state ──────────────────────────────────────────────────────
  test('an empty folder is empty', async () => {
    const report = await brandState(folder('empty'));

    assert.strictEqual(report.state, 'empty');
  });

  test('a folder holding only .DS_Store is empty', async () => {
    const root = folder('empty');
    fs.writeFileSync(path.join(root, '.DS_Store'), Buffer.from([0, 0, 0, 1]));

    const report = await brandState(root);

    assert.strictEqual(report.state, 'empty');
  });

  test('files with no brand config and no template mark are unrelated', async () => {
    const root = folder('my-app');
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'my-app', private: true }));
    fs.writeFileSync(path.join(root, 'index.js'), 'console.log("hello");\n');

    const report = await brandState(root);

    assert.strictEqual(report.state, 'unrelated');
  });

  test('a package.json carrying the template mark, with no brand config, is a template whose next command is npm start', async () => {
    const report = await brandState(stageTemplate(folder('acme-omega')));

    assert.strictEqual(report.state, 'template');
    assert.strictEqual(report.next, 'npm start');
  });

  test('a brand config with a scaffold file missing is half-done, and the file is listed', async (t) => {
    const root = await completeBrand(t);
    fs.rmSync(path.join(root, '.gitignore'));

    const report = await brandState(root);

    assert.strictEqual(report.state, 'half-done');
    assert.deepStrictEqual(report.missing.files, ['.gitignore']);
  });

  test('a declared target with no folder is half-done, and the target is listed', async (t) => {
    const root = await completeBrand(t);
    fs.rmSync(path.join(root, 'targets', 'backend'), { recursive: true });

    const report = await brandState(root);

    assert.strictEqual(report.state, 'half-done');
    assert.deepStrictEqual(report.missing.targets, ['backend']);
  });

  test('a brand whose dependencies are not installed is half-done, and the install is listed', async (t) => {
    const report = await brandState(await onboarded(t));

    assert.strictEqual(report.state, 'half-done');
    assert.ok(listed(report.missing.install), `install is listed: ${JSON.stringify(report.missing)}`);
  });

  test('a config that does not load is half-done, and the config is listed', async (t) => {
    const root = await completeBrand(t);
    fs.writeFileSync(path.join(root, 'config', 'omega.json5'), '{ brand: { id: "acme",\n');

    const report = await brandState(root);

    assert.strictEqual(report.state, 'half-done');
    assert.ok(listed(report.missing.config), `config is listed: ${JSON.stringify(report.missing)}`);
  });

  test('a complete brand is a brand, and nothing is listed as missing', async (t) => {
    const root = await completeBrand(t);

    const report = await brandState(root);

    assert.strictEqual(report.state, 'brand');
    assert.strictEqual(report.brandRoot, root);
    assert.ok(!report.inTarget, 'the brand root is no target');
    for (const kind of ['files', 'targets', 'config', 'install']) {
      assert.strictEqual(listed(report.missing[kind]), false, `${kind}: ${JSON.stringify(report.missing[kind])}`);
    }
  });

  test('a finished brand freshly cloned, its gitignored files absent, is a brand with nothing missing', async (t) => {
    const root = await clonedBrand(t);
    assert.strictEqual(fs.existsSync(path.join(root, '.env')), false, 'the clone carries no .env');

    const report = await brandState(root);

    assert.strictEqual(report.state, 'brand');
    for (const kind of ['files', 'targets', 'config', 'install']) {
      assert.strictEqual(listed(report.missing[kind]), false, `${kind}: ${JSON.stringify(report.missing[kind])}`);
    }
  });

  test('a brand config with a retired key is legacy, and the next command is npx omega migrate', async (t) => {
    const root = withRetiredKey(await completeBrand(t));

    const report = await brandState(root);

    assert.strictEqual(report.state, 'legacy');
    assert.strictEqual(report.next, 'npx omega migrate');
  });

  test('a seo sidecar item carrying the retired org is legacy, its file read as the seo section', async (t) => {
    const root = await completeBrand(t);
    fs.writeFileSync(path.join(root, 'config', 'seo.json5'), "{ github: { content: [{ name: 'tool', org: 'Acme-Org' }] } }\n");

    // The load itself refuses the item now, before any service runs
    assert.ok(loadConfig(root).errors.includes('config.seo.github.content[0].org is not a key the schema declares. Remove it, or if it is a legacy key run `npx omega migrate` at the brand root (report) and `--execute` to convert (docs/shared/config.md → Validation)'), 'the brand load names the item by its position');

    const report = await brandState(root);

    assert.strictEqual(report.state, 'legacy');
    assert.strictEqual(report.next, 'npx omega migrate');
  });

  test('a parent brand whose company config carries a retired key is legacy, its own files clean', async (t) => {
    const root = await completeBrand(t);
    const file = path.join(root, 'config', 'omega.json5');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^\{$/m, "{\n  company: { id: 'self' },"));
    fs.mkdirSync(path.join(root, 'company', 'config'), { recursive: true });
    fs.writeFileSync(path.join(root, 'company', 'config', 'omega.json5'), "{ translation: { exclude: ['docs'] } }\n");

    const report = await brandState(root);

    assert.strictEqual(report.state, 'legacy');
    assert.strictEqual(report.next, 'npx omega migrate');
  });

  test('a brand whose only retired key sits at the root of its web target\'s own file is legacy', async (t) => {
    const root = await completeBrand(t);
    fs.mkdirSync(path.join(root, 'targets', 'web', 'config'), { recursive: true });
    fs.writeFileSync(path.join(root, 'targets', 'web', 'config', 'omega.json5'), "{ favicon: { path: 'https://cdn.acme.test/favicon' } }\n");

    const report = await brandState(root);

    assert.strictEqual(report.state, 'legacy', JSON.stringify(report));
  });

  test('a retired key inside a company entry no type is found for is not legacy, since migrate leaves it to the hand', async (t) => {
    const root = await completeBrand(t);
    const file = path.join(root, 'config', 'omega.json5');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^\{$/m, "{\n  company: { id: 'self' },"));
    fs.mkdirSync(path.join(root, 'company', 'config'), { recursive: true });
    fs.writeFileSync(path.join(root, 'company', 'config', 'omega.json5'), '{ targets: { docs: { web_manager: { a: 1 } } } }\n');

    const report = await brandState(root);

    assert.strictEqual(report.state, 'brand', JSON.stringify(report));
    assert.strictEqual(report.next, 'npm start', JSON.stringify(report));
  });

  test('inside a target, the report is the brand root\'s and inTarget names the target', async (t) => {
    const root = await completeBrand(t);
    const targetDir = path.join(root, 'targets', 'web');
    const deep = path.join(targetDir, 'src', 'pages');
    fs.mkdirSync(deep, { recursive: true });

    for (const cwd of [targetDir, deep]) {
      const report = await brandState(cwd);
      assert.strictEqual(report.state, 'brand', cwd);
      assert.strictEqual(report.brandRoot, root, cwd);
      assert.strictEqual(targetName(report.inTarget), 'web', cwd);
    }
  });

  test('a read in any state leaves every file and folder as it was, adding not even an empty folder', async (t) => {
    const brand = await completeBrand(t);
    const deep = path.join(brand, 'targets', 'web', 'src');
    fs.mkdirSync(deep, { recursive: true });
    const unrelated = folder('my-app');
    fs.writeFileSync(path.join(unrelated, 'index.js'), 'console.log("hello");\n');
    const missingFile = await completeBrand(t);
    fs.rmSync(path.join(missingFile, 'README.md'));
    const missingTarget = await completeBrand(t);
    fs.rmSync(path.join(missingTarget, 'targets', 'web'), { recursive: true });
    const broken = await completeBrand(t);
    fs.writeFileSync(path.join(broken, 'config', 'omega.json5'), '{ brand: {\n');

    const cases = [
      ['empty', folder('empty'), null],
      ['unrelated', unrelated, null],
      ['template', stageTemplate(folder('acme-omega')), null],
      ['half-done, a file missing', missingFile, null],
      ['half-done, a target missing', missingTarget, null],
      ['half-done, not installed', await onboarded(t), null],
      ['half-done, a config that does not load', broken, null],
      ['brand', brand, null],
      ['brand, freshly cloned', await clonedBrand(t), null],
      ['brand, read from inside a target', brand, deep],
      ['legacy', withRetiredKey(await completeBrand(t)), null],
    ];
    for (const [label, root, cwd] of cases) {
      const before = snapshot(root);
      await brandState(cwd || root);
      assert.deepStrictEqual(snapshot(root), before, `${label}: nothing written, moved or removed`);
    }
  });

  // ─── The missing keys ────────────────────────────────────────────────────────
  test('a brand with reCAPTCHA on and an empty env lists RECAPTCHA_SECRET_KEY; a brand with no backend lists no backend-only key', async (t) => {
    const withBackend = await brandState(await completeBrand(t, 'web,backend'), { env: ownEnv(['RECAPTCHA_SECRET_KEY']) });
    assert.ok(JSON.stringify(withBackend.missing).includes('"RECAPTCHA_SECRET_KEY"'), `the missing keys name it: ${JSON.stringify(withBackend.missing)}`);

    const webOnly = JSON.stringify((await brandState(await completeBrand(t, 'web'), { env: ownEnv(['RECAPTCHA_SECRET_KEY']) })).missing);
    assert.deepStrictEqual(BACKEND_ONLY_KEYS.filter((key) => webOnly.includes(`"${key}"`)), [], webOnly);
    assert.doesNotMatch(webOnly, /"CONNECTIONS_/);
  });

  // ─── Optional keys ───────────────────────────────────────────────────────────
  test('status: a fresh website-alone brand with an empty env is ready for npm start, its operator-only keys optional', async (t) => {
    const report = await stateWithEmptyEnv(await completeBrand(t, 'web'));

    assert.strictEqual(report.state, 'brand');
    assert.strictEqual(report.next, 'npm start');
    assert.deepStrictEqual(OPERATOR_ONLY_KEYS.filter((key) => !envKeys(report, true).includes(key)), [], `each operator-only key is optional: ${JSON.stringify(report.missing.env)}`);
  });

  test('status: a brand with a backend and an empty env is ready for npm start, the minted keys never asked', async (t) => {
    const report = await stateWithEmptyEnv(await completeBrand(t, 'web,backend'));

    assert.strictEqual(report.state, 'brand');
    assert.strictEqual(report.next, 'npm start');
    const listedKeys = report.missing.env.map((entry) => entry.key);
    assert.deepStrictEqual(MINTED_KEYS.filter((key) => listedKeys.includes(key)), [], JSON.stringify(report.missing.env));
  });

  test('status: a key with its own provider switch is optional, the answer manage gives', async (t) => {
    const report = await stateWithEmptyEnv(await completeBrand(t, 'web,backend'));

    // Each provider token sits behind its own `analytics.providers.<x>` switch, so
    // manage never gates on it and status lists it as optional, like preflight does
    assert.deepStrictEqual(['META_ACCESS_TOKEN', 'TIKTOK_ACCESS_TOKEN'].filter((key) => !envKeys(report, true).includes(key)), [], JSON.stringify(report.missing.env));
  });

  test('status: a brand that turns a gating service on and lacks its key is still ready for npm start, the key listed as not optional', async (t) => {
    const report = await stateWithEmptyEnv(withSentry(await completeBrand(t, 'web')));

    assert.strictEqual(report.state, 'brand');
    assert.strictEqual(report.next, 'npm start');
    assert.ok(envKeys(report, false).includes('SENTRY_AUTH_TOKEN'), `SENTRY_AUTH_TOKEN is listed with optional: false: ${JSON.stringify(report.missing.env)}`);
  });

  // ─── Machine tools ───────────────────────────────────────────────────────────
  test('a brand whose backend misses the Firebase CLI lists it in missing.tools', async (t) => {
    const root = await completeBrand(t, 'web,backend');

    const report = await brandState(root, { execFn: toolProbe('firebase') });

    const names = (report.missing.tools || []).map((tool) => (typeof tool === 'string' ? tool : tool.name));
    assert.deepStrictEqual(names, ['firebase'], JSON.stringify(report.missing));
  });
});
