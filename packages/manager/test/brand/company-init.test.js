/**
 * `omega company init`: the one command that creates a company's shared tree.
 * Real files in
 * temp dirs, no mocks: it refuses a brand that is not the company, it
 * scaffolds `company/` INSIDE the company brand with the shape the ONE
 * resolver reads (config layer, `.env`, gitignore, signing tree, templates),
 * a rerun is a byte-level no-op, and a brand naming the company really does
 * inherit through the REAL loader.
 *
 * Every fixture points OMEGA_HOME at its own temp home: a test must never
 * read or write the developer's real machine registry.
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, captureConsole } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
const { stripVTControlCharacters } = require('node:util');
const JSON5 = require('json5');
const jetpack = require('fs-jetpack');
const { loadConfig, recordBrand } = require('@omega.js/config');
const { parseArgv } = require('@omega.js/devkit/argv');
const { dryRunLine } = require('@omega.js/devkit/dry-run');

// The machine registry is per-machine state: this file's fixtures write into a
// temp home, never the developer's ~/.omega. Tests that need their own
// home still override it per test.
require('../lib/machine-floor.js');

const { runCompanyInit } = require('../../src/company-init.js');
const { loadBrand } = require('../../src/lib/brand.js');
const { DEFAULTS } = require('../../src/config.js');

const companyCommand = require('../../src/commands/company.js');

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Every file in a tree → relative path → { contents, mtimeMs }. */
function snapshot(root) {
  const snap = new Map();
  for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    snap.set(path.relative(root, file), {
      contents: fs.readFileSync(file, 'utf8'),
      mtimeMs: fs.statSync(file).mtimeMs,
    });
  }
  return snap;
}

/** An env whose machine registry sits in this test's own home under <dir>. */
const homeEnv = (dir) => ownEnv({ OMEGA_HOME: path.join(dir, 'home') });

/** A brand monorepo; `company` is the authored key, when it has one. */
function stageBrand(parentDir, dirName, company) {
  const root = path.join(parentDir, dirName);
  jetpack.write(path.join(root, 'package.json'), JSON.stringify({ name: dirName, private: true, workspaces: ['targets/*'] }, null, 2));
  jetpack.write(
    path.join(root, 'config', 'omega.json5'),
    `{\n  brand: { id: '${dirName}', name: '${dirName} brand', url: 'https://${dirName}.com' },\n`
    + `${company ? `  company: { id: '${company}' },\n` : ''}`
    + '  targets: { web: { type: \'web\' } },\n}\n',
  );
  return root;
}

describe('company-init', () => {
  // ─── init ────────────────────────────────────────────────────────────────────
  test('company init: one command scaffolds the tree inside the company brand', (t) => {
    const dir = mkTmp('omega-company-init-');
    captureConsole(t, ['log', 'error']);
    const root = stageBrand(dir, 'fixture-co', 'self');

    const result = runCompanyInit(root, { env: homeEnv(dir) });

    assert.strictEqual(result.brandRoot, root);
    assert.strictEqual(result.companyDir, path.join(root, 'company'));
    assert.deepStrictEqual(result.created.sort(), [
      '.env',
      '.gitignore',
      'README.md',
      path.join('config', 'omega.json5'),
    ].sort());
    assert.deepStrictEqual(result.kept, []);

    // The config LAYER: brand-agnostic placeholders only, no brand, no targets,
    // nothing about the parent brand the tree sits inside
    const config = JSON5.parse(fs.readFileSync(path.join(root, 'company', 'config', 'omega.json5'), 'utf8'));
    assert.deepStrictEqual(config, {});

    // The .env carries placeholders only: the same canonical shape a brand .env
    // has, and not one key set
    const env = fs.readFileSync(path.join(root, 'company', '.env'), 'utf8');
    assert.match(env, /^# APPLE_API_ISSUER=""$/m, 'the canonical groups render as commented placeholders');
    assert.strictEqual(env.split('\n').filter((line) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(line)).length, 0, 'not one key is set');

    // The unshareable half can never be committed, whatever the root file says
    const entries = fs.readFileSync(path.join(root, 'company', '.gitignore'), 'utf8')
      .split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
    assert.deepStrictEqual(entries, ['.env', '.env.*', '.omega/']);
    assert.strictEqual(fs.readFileSync(path.join(root, 'company', '.gitignore'), 'utf8'), require('../../src/lib/gitignore.js').renderCompanyGitignore(), 'the marked file the workspace service heals');

    // The signing tree and the shared templates have an obvious home from minute one
    for (const relative of ['.omega/certificates/apple/certificates', '.omega/certificates/apple/csr', 'assets/templates']) {
      assert.strictEqual(jetpack.exists(path.join(root, 'company', relative)), 'dir', `${relative} is scaffolded`);
    }

    // The README says where each shared key file and the backend code go, so a path that moves without it misleads
    const readme = fs.readFileSync(path.join(root, 'company', 'README.md'), 'utf8');
    for (const place of ['.omega/certificates/apple/', 'AuthKey_<APPLE_API_KEY_ID>.p8', '.omega/auth/google-tokens.json', '.omega/secrets/', 'targets/backend/src/']) {
      assert.ok(readme.includes(place), `the README names ${place}`);
    }
  });

  test('company init: refuses a brand that is not the company', (t) => {
    const dir = mkTmp('omega-company-init-');
    captureConsole(t, ['log', 'error']);
    const env = homeEnv(dir);

    const standalone = stageBrand(dir, 'plain-brand');
    assert.throws(() => runCompanyInit(standalone, { env }), { message: /Set company: \{ id: "self" \} in config\/omega\.json5 first/ });
    assert.strictEqual(jetpack.exists(path.join(standalone, 'company')), false, 'nothing was written');

    const child = stageBrand(dir, 'child-brand', 'fixture-co');
    assert.throws(() => runCompanyInit(child, { env }), { message: /Set company: \{ id: "self" \}/ });

    assert.throws(() => runCompanyInit(mkTmp('omega-company-bare-'), { env }), { message: /No brand found at or above/ });
  });

  test('company init: a rerun fills gaps only, not one byte rewritten', (t) => {
    const dir = mkTmp('omega-company-init-');
    captureConsole(t, ['log', 'error']);
    const root = stageBrand(dir, 'fixture-co', 'self');
    const env = homeEnv(dir);
    runCompanyInit(root, { env });

    // The operator's own edits (and their own files) must survive a rerun
    const layerPath = path.join(root, 'company', 'config', 'omega.json5');
    fs.writeFileSync(layerPath, '{ monitoring: { providers: { sentry: { org: "fixture-co" } } } }\n');
    jetpack.write(path.join(root, 'company', '.omega', 'certificates', 'apple', 'AuthKey_ABC123.p8'), 'not-a-real-key');
    const before = snapshot(root);

    const result = runCompanyInit(root, { env });

    assert.deepStrictEqual(result.created, [],'nothing was created the second time');
    assert.strictEqual(result.kept.length, 4, 'every scaffolded file was kept');
    assert.deepStrictEqual(result.dirs, [], 'the tree already existed');
    assert.deepStrictEqual(snapshot(root), before, 'a rerun is a byte-level (and mtime-level) no-op');
  });

  test('company init: a missing piece is refilled without touching the rest', (t) => {
    const dir = mkTmp('omega-company-init-');
    captureConsole(t, ['log', 'error']);
    const root = stageBrand(dir, 'fixture-co', 'self');
    const env = homeEnv(dir);
    runCompanyInit(root, { env });

    jetpack.remove(path.join(root, 'company', '.env'));
    jetpack.remove(path.join(root, 'company', '.omega'));
    const before = snapshot(root);

    const result = runCompanyInit(root, { env });

    assert.deepStrictEqual(result.created, ['.env']);
    assert.deepStrictEqual(result.dirs, ['.omega/certificates/apple/certificates', '.omega/certificates/apple/csr']);
    for (const [file, state] of before) {
      assert.deepStrictEqual(snapshot(root).get(file), state, `${file} was left alone`);
    }
  });

  test('company init --dry-run: every file and folder it would create is named, and nothing is written', async (t) => {
    const dir = mkTmp('omega-company-init-');
    const lines = captureConsole(t, ['log', 'error']);
    const root = stageBrand(dir, 'fixture-co', 'self');
    // One folder of the tree stands already, so the plan leaves it out
    jetpack.dir(path.join(root, 'company', 'assets', 'templates'));
    const cwd = process.cwd();
    process.chdir(root);
    t.after(() => process.chdir(cwd));

    const code = await companyCommand({ ...parseArgv(['company', 'init', '--dry-run']), env: homeEnv(dir) });

    assert.strictEqual(code, undefined, lines.join('\n'));
    assert.deepStrictEqual(jetpack.list(path.join(root, 'company')), ['assets'], 'only what stood there');
    const planned = lines.map((line) => stripVTControlCharacters(line).trim()).filter((line) => line.startsWith(dryRunLine('')));
    assert.deepStrictEqual(planned.sort(), [
      'config/omega.json5', '.gitignore', '.env', 'README.md',
      '.omega/certificates/apple/certificates/', '.omega/certificates/apple/csr/',
    ].map((file) => dryRunLine(`create ${file}`)).sort());
    assert.doesNotMatch(lines.join('\n'), /Next steps/, 'steps on a tree that is not there');
  });

  test('company init: what it scaffolds is what a brand of the company inherits', (t) => {
    const dir = mkTmp('omega-company-init-');
    captureConsole(t, ['log', 'error']);
    const companyBrand = stageBrand(dir, 'fixture-co', 'self');
    const child = stageBrand(dir, 'child-brand', 'fixture-co');

    const env = homeEnv(dir);
    runCompanyInit(companyBrand, { env });

    // The operator fills the layer the command just created
    fs.writeFileSync(
      path.join(companyBrand, 'company', 'config', 'omega.json5'),
      '{ monitoring: { providers: { sentry: { org: "fixture-co" } } } }\n',
    );
    fs.writeFileSync(path.join(companyBrand, 'company', '.env'), 'SENDGRID_API_KEY="company"\n');

    // The registry line the company brand's own run writes
    recordBrand({ id: 'fixture-co', root: companyBrand, name: 'fixture-co brand', url: 'https://fixture-co.com' }, { env });

    const viaManager = loadBrand(child, { env }).config;
    const direct = loadConfig(child, undefined, { defaults: DEFAULTS, env }).config;

    assert.strictEqual(viaManager.monitoring.providers.sentry.org, 'fixture-co', 'the company layer fills the gap');
    assert.strictEqual(viaManager.brand.name, 'child-brand brand', 'the brand still wins over the company default');
    assert.strictEqual(direct.company.name, 'fixture-co brand', "the child's company section carries the parent's facts");
  });

  // ─── The verb ────────────────────────────────────────────────────────────────
  test('company: the CLI verb runs init in the cwd and names its surface otherwise', async (t) => {
    const dir = mkTmp('omega-company-init-');
    const lines = captureConsole(t, ['log', 'error']);
    const root = stageBrand(dir, 'fixture-co', 'self');
    const cwd = process.cwd();

    process.chdir(root);
    t.after(() => process.chdir(cwd));

    const env = homeEnv(dir);
    assert.strictEqual(await companyCommand({ _: ['company', 'init'], env }), undefined, 'init succeeds');
    assert.strictEqual(jetpack.exists(path.join(root, 'company', 'config', 'omega.json5')), 'file', '`omega company init` scaffolds the brand it runs in');

    lines.length = 0;
    const code = await companyCommand({ _: ['company', 'adopt'], env });
    const text = lines.join('\n');
    assert.match(text, /Unknown company command/);
    assert.match(text, /init/);
    assert.strictEqual(code, 1, 'an unknown subcommand fails loudly');
  });
});
