/**
 * Onboard wizard tests: non-interactive flag/derivation paths, the real
 * interactive wizard over fake TTY streams, fill-missing (never-overwrite)
 * semantics, dry-run, the company field, resume inside an existing
 * brand, the manage handoff, and the manage pins: workspace green on a fresh
 * scaffold, testing honestly nudging toward the update service.
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, run, ownEnv, applyEnv, captureConsole } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const JSON5 = require('json5');

// Before the source loads: no real npm install, dev stack or GitHub call
const { driveWizard, CONSOLE_METHODS } = require('../../lib/onboard-seams.js');
const { loadConfig } = require('@omega.js/config');
const { startRegistry } = require('@omega.js/devkit/test/loopback-registry');

const { runOnboard, deriveId, deriveUrl, deriveEmail } = require('../../../src/onboard.js');
const { runManage } = require('../../../src/manage.js');
const { buildScaffoldPlan } = require('../../../src/lib/scaffold.js');
const { companyMachine } = require('../../lib/company-machine.js');
const { openTtyPrompt } = require('../../lib/interactive.js');
const { createMachine } = require('../../lib/fake-claude.js');
const { liveSite } = require('../../lib/live-site.js');
const { toolProbe } = require('../../lib/tool-probe.js');
const { CREDENTIAL_NAMES } = require('../../lib/credential-names.js');

// Every scaffolded @omega.js/* spec is this exact number
const MANAGER_VERSION = require('../../../package.json').version;

// Fixture brands must never reach a real external account via shell-exported
// credentials: every service must skip in the manage pins and the handoff
// child process (which inherits this env)
applyEnv(['GH_TOKEN', ...CREDENTIAL_NAMES]);

function readConfig(root) {
  return JSON5.parse(fs.readFileSync(path.join(root, 'config', 'omega.json5'), 'utf8'));
}

// Stub the frameworks at the brand root so the update service finds every
// declared dep and never installs. A stub carries the family version, like a real
// install: the lockstep gate refuses a walk on anything else.
function stubFrameworks(root, names) {
  for (const name of names) {
    const dir = path.join(root, 'node_modules', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version: MANAGER_VERSION }));
  }
  // A real install links every framework's `omega` bin, which the derived target
  // scripts (`build: omega build`) call; the stub's answers every verb with success
  const bin = path.join(root, 'node_modules', '.bin', 'omega');
  jetpack.write(bin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
}

// ─── The Claude plugin offer ─────────────────────────────────────────────────

// `Claude` in an answer list is the install offer
const OFFER_FLAGS = { name: 'Offer Brand', url: 'https://offerbrand.com', targets: 'web', manage: false };
const WIZARD_ANSWERS = {
  'Company brand id': '\r',
  'Brand description': '\r',
  'Brand tagline': '\r',
  'Keep this account list?': '\r',
};

describe('onboard', () => {
  // ─── Derivation units ────────────────────────────────────────────────────────
  test('deriveId/deriveUrl: dir names → wizard defaults', () => {
    assert.strictEqual(deriveId('My Brand 2'), 'my-brand-2');
    assert.strictEqual(deriveId('acme-demo'), 'acme-demo');
    assert.strictEqual(deriveId('123-acme'), 'acme'); // ids start with a letter
    assert.strictEqual(deriveId('!!!'), null);

    assert.strictEqual(deriveUrl('acme-demo'), 'https://acmedemo.com'); // dashes drop out (omega-manager parity)
  });

  test('deriveEmail: a default Pages url derives no address, so the ask offers no support@<pages host>', () => {
    assert.strictEqual(deriveEmail('https://ian.github.io'), '');
  });

  test('deriveEmail: a typed url gives the address on its bare host, and one that holds no host gives none', () => {
    assert.strictEqual(deriveEmail('https://Acme.io/shop'), 'support@acme.io');
    assert.strictEqual(deriveEmail('https://exa mple.com'), '');
  });

  test('scaffold: a brand with no derived email writes no brand.contact block at all', () => {
    const plan = buildScaffoldPlan({
      id: 'pages-brand',
      name: 'Pages Brand',
      url: 'https://ian.github.io',
      email: deriveEmail('https://ian.github.io'),
      accountAdmins: [],
      targets: [{ name: 'web', type: 'web' }],
    });
    const config = JSON5.parse(plan.find((file) => file.path === 'config/omega.json5').contents);
    assert.strictEqual(config.brand.url, 'https://ian.github.io');
    assert.strictEqual('contact' in config.brand, false, 'no contact key, not an empty one');
  });

  // ─── Non-interactive (flags + derivation) ────────────────────────────────────
  test('fresh onboard initializes git with a first commit that honors .gitignore', async () => {
    const root = mkTmp('omega-onboard-');

    const report = await runOnboard(root, { id: 'gitful', manage: false });

    assert.strictEqual(report.git.initialized, true);
    assert.strictEqual(report.git.committed, true);
    assert.ok(fs.existsSync(path.join(root, '.git')), '.git exists');

    const count = run('git', ['-C', root, 'rev-list', '--count', 'HEAD']);
    assert.strictEqual(count.stdout.trim(), '1', 'exactly one commit');

    const tracked = run('git', ['-C', root, 'ls-files']).stdout;
    assert.ok(tracked.includes('config/omega.json5'), 'config committed');
    assert.ok(tracked.includes('package.json'), 'manifest committed');
    assert.ok(tracked.split('\n').includes('.gitattributes'), 'the content list is committed, so no later post brings it');
    assert.ok(!tracked.includes('.env'), '.env never committed (scaffolded .gitignore is live before the commit)');
  });

  test('onboard inside an existing work tree skips git init', async () => {
    const root = mkTmp('omega-onboard-');
    run('git', ['-C', root, 'init']);

    const report = await runOnboard(root, { id: 'nested', manage: false });

    assert.strictEqual(report.git.initialized, false);
    assert.strictEqual(report.git.reason, 'existing repository');
    const count = run('git', ['-C', root, 'rev-list', '--count', 'HEAD']);
    assert.notStrictEqual(count.stdout.trim(), '1', 'no commit was made on the existing repo');
  });

  test('non-interactive: full flags scaffold the complete brand monorepo', async () => {
    const root = mkTmp('omega-onboard-');

    const report = await runOnboard(root, {
      id: 'acme',
      name: 'Acme Inc',
      url: 'https://acme.io',
      description: 'Rockets and anvils',
      tagline: 'Beep beep',
      targets: 'web,backend,desktop',
      manage: false,
      execFn: toolProbe(),
    });

    assert.strictEqual(report.mode, 'fresh');
    assert.strictEqual(report.brandRoot, root);
    assert.strictEqual(report.valid, true);
    assert.deepStrictEqual(report.created.sort(), [
      '.env',
      '.env.development',
      '.env.production',
      '.env.testing',
      '.gitattributes',
      '.gitignore',
      'README.md',
      'config/omega.json5',
      'package.json',
      'targets/backend/package.json',
      'targets/desktop/package.json',
      'targets/web/package.json',
    ]);
    assert.deepStrictEqual(report.kept, []);

    const config = readConfig(root);
    assert.deepStrictEqual(config.brand, {
      id: 'acme',
      name: 'Acme Inc',
      description: 'Rockets and anvils',
      tagline: 'Beep beep',
      url: 'https://acme.io',
      contact: { email: 'support@acme.io' },
    });
    // No theme is written, since a line here would beat a company's; the brand still loads one
    assert.strictEqual(config.theme, undefined);
    assert.deepStrictEqual(loadConfig(root).config.theme, { id: 'classy', appearance: 'system' });
    // Socials seed EMPTY: every surface that reads the block (the footer
    // row, sameAs, the /<platform> shortlinks) shows what the brand DECLARED —
    // a seeded platform key would print a link to a profile nobody owns
    assert.deepStrictEqual(config.socials, {});
    assert.deepStrictEqual(Object.keys(config.targets), ['web', 'backend', 'desktop']);
    // Every entry declares its TYPE: the key is the name and the folder,
    // the type says which framework runs there
    assert.deepStrictEqual(config.targets, { web: { type: 'web' }, backend: { type: 'backend' }, desktop: { type: 'desktop' } });
    // Desktop target → the reverse-DNS bundle prefix seeds (derived from the url)
    assert.deepStrictEqual(config.certificates, { providers: { apple: { bundleIdPrefix: 'io.acme' } } });
    // `targets` is the LAST top-level key in the seeded config (canonical order)
    assert.strictEqual(Object.keys(config).at(-1), 'targets');

    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    assert.strictEqual(pkg.name, 'acme');
    assert.strictEqual(pkg.private, true);
    // npm's own word for closed-source commercial code. Every scaffolded
    // manifest states it, because a target's license field is what the Firefox
    // lane sends AMO when it creates the brand's listing (all-rights-reserved)
    assert.strictEqual(pkg.license, 'UNLICENSED');
    assert.deepStrictEqual(pkg.workspaces, ['targets/*']);
    // Brand-root verbs resolve the manager FROM the brand root (omega-bin):
    // the scaffold must declare it or nothing installs it outside the monorepo.
    // Exact pin, the manager's own version: the family ships lockstep
    assert.deepStrictEqual(pkg.devDependencies, { '@omega.js/manager': MANAGER_VERSION });
    // Scripts say `omega`, the ONE user-facing verb (npm scripts put
    // node_modules/.bin on PATH).
    // `npm start` boots the dev stack; the manage cycle is the NAMED verb
    assert.deepStrictEqual(pkg.scripts, {
      start: 'omega dev', dev: 'omega dev', manage: 'omega manage', deploy: 'omega deploy',
    });

    // README speaks `npx omega` too, the one bin a user-facing surface names
    const readmeText = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
    assert.ok(readmeText.includes('npx omega'));
    assert.ok(!readmeText.includes('omega-manager'), 'README names no other bin');

    const targetPkg = JSON.parse(fs.readFileSync(path.join(root, 'targets', 'web', 'package.json'), 'utf8'));
    assert.strictEqual(targetPkg.name, 'acme-web');

    // Every target, not just the root: the license travels with the manifest a
    // store reads it from
    for (const target of ['web', 'backend', 'desktop']) {
      const manifest = JSON.parse(fs.readFileSync(path.join(root, 'targets', target, 'package.json'), 'utf8'));
      assert.strictEqual(manifest.license, 'UNLICENSED', `targets/${target} states its license`);
    }

    // Seeds: a framework dep per target, RUNTIME for the backend (the stage
    // derives dist/package.json from that manifest) and dev for every other
    // target, plus a bootable demo-* cloud project and the starter catalog as
    // a comment
    assert.deepStrictEqual(targetPkg.devDependencies, { '@omega.js/web': MANAGER_VERSION });
    const backendPkg = JSON.parse(fs.readFileSync(path.join(root, 'targets', 'backend', 'package.json'), 'utf8'));
    assert.deepStrictEqual(backendPkg.dependencies, { '@omega.js/backend': MANAGER_VERSION });
    assert.strictEqual(backendPkg.devDependencies, undefined, 'backend framework is a runtime dep, not dev');
    assert.deepStrictEqual(config.cloud, { provider: 'firebase', config: { projectId: 'demo-acme' } });
    const rawConfig = fs.readFileSync(path.join(root, 'config', 'omega.json5'), 'utf8');
    assert.match(rawConfig, /\/\/ payment: \{/, 'starter catalog ships commented');
    assert.strictEqual(config.payment, undefined, 'catalog is a comment, not config');

    // The .env stub documents the credential entry points: external keys
    // commented out, omega-owned keys provisioned with generated secrets
    const env = fs.readFileSync(path.join(root, '.env'), 'utf8');
    assert.ok(env.includes('# CLOUDFLARE_TOKEN=""'));
    assert.ok(env.includes('# STRIPE_SECRET_KEY=""'));
    assert.match(env, /^OMEGA_ADMIN_KEY="[A-Za-z0-9_-]{43}"$/m);
    assert.match(env, /^OMEGA_WEBHOOK_KEY="[A-Za-z0-9_-]{43}"$/m);
    assert.match(env, /^OMEGA_NAMESPACE="[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"$/m);
    // The email signing key is minted here too: a brand that never gets one
    // crashes on its first order email
    assert.match(env, /^UNSUBSCRIBE_HMAC_KEY="[0-9a-f]{64}"$/m);
    assert.notStrictEqual(env.match(/^OMEGA_ADMIN_KEY=(.+)$/m)[1], env.match(/^OMEGA_WEBHOOK_KEY=(.+)$/m)[1]);
    const uncommented = env.split('\n').filter((line) => line.trim() && !line.trim().startsWith('#'));
    const generated = Object.keys(require('@omega.js/config').generatedEnvKeys());
    assert.ok(uncommented.every((line) => generated.some((key) => line.startsWith(`${key}=`))), 'only omega-generated keys are provisioned');

    const gitignore = fs.readFileSync(path.join(root, '.gitignore'), 'utf8');
    // logs/ is on the list because every verb writes one there.
    for (const entry of ['node_modules/', '.omega/', '.env', 'dist/', 'logs/']) {
      assert.ok(gitignore.includes(entry), `gitignore missing ${entry}`);
    }
    assert.ok(gitignore.startsWith('# ========== Default Values ==========\n'), 'the scaffold writes the marked file the workspace service heals');
    assert.ok(gitignore.endsWith('\n# ========== Custom Values ==========\n'), 'its Custom section is only its marker line');
  });

  test('non-interactive: everything derives from the directory name', async () => {
    const parent = mkTmp('omega-onboard-');
    const root = path.join(parent, 'sweet-saucy');
    fs.mkdirSync(root);

    const report = await runOnboard(root, { manage: false });

    assert.strictEqual(report.valid, true);
    const config = readConfig(root);
    assert.strictEqual(config.brand.id, 'sweet-saucy');
    assert.strictEqual(config.brand.name, 'Sweet Saucy');
    assert.strictEqual(config.brand.url, 'https://sweetsaucy.com');
    assert.strictEqual(config.brand.contact.email, 'support@sweetsaucy.com');
    // Optional fields stay OUT of the config instead of landing as empty strings
    assert.ok(!('description' in config.brand));
    assert.ok(!('tagline' in config.brand));
    // Target default: the website alone
    assert.deepStrictEqual(Object.keys(config.targets), ['web']);
  });

  test('non-interactive: --contactName is no flag: no person is written', async () => {
    const root = mkTmp('omega-onboard-');

    const report = await runOnboard(root, { id: 'flagged', url: 'https://flagged.test', contactName: 'Wile E. Coyote, CEO', manage: false });

    assert.strictEqual(report.valid, true);
    assert.deepStrictEqual(readConfig(root).brand.contact, { email: 'support@flagged.test' });
  });

  test('non-interactive: underivable id is a clear error, bad flag values throw', async () => {
    const parent = mkTmp('omega-onboard-');
    const root = path.join(parent, '№∆');
    fs.mkdirSync(root);

    await assert.rejects((() => runOnboard(root, { manage: false }))(), { message: /--id=<id>/ });
    await assert.rejects((() => runOnboard(root, { id: 'Bad_Id', manage: false }))(), { message: /Invalid brand id/ });
    await assert.rejects((() => runOnboard(root, { id: 'ok', url: 'ftp://x', manage: false }))(), { message: /Invalid brand url/ });
    await assert.rejects((() => runOnboard(root, { id: 'ok', targets: 'web,gopher', manage: false }))(), { message: /Unknown target\(s\): gopher/ });

    // Nothing was written by any failed attempt
    assert.deepStrictEqual(fs.readdirSync(root), []);
  });

  // ─── Interactive wizard (real prompts over fake TTY streams) ─────────────────
  test('interactive: the full wizard — typed id, accepted defaults, checkbox targets, manage declined', async () => {
    const root = mkTmp('omega-onboard-');
    const tty = openTtyPrompt();

    try {
      const run = runOnboard(root, {});

      await tty.answer('Brand ID:', 'wizard-brand\r');
      await tty.answer('Brand name:', '\r');                    // accept derived: Wizard Brand
      await tty.answer('Brand URL:', '\r');                     // accept derived: https://wizardbrand.com
      await tty.answer('Company brand id', '\r');               // blank → standalone, no company key
      await tty.answer('Brand description', 'A wizard-made brand\r');
      await tty.answer('Brand tagline', '\r');                  // empty → omitted
      await tty.answer('Targets (', '\r');                      // accept the checked default: web
      await tty.answer('Keep this account list?', '\r');        // inherit → nothing written
      await tty.answer('Run manage now?', 'n\r');

      const report = await run;

      assert.strictEqual(report.mode, 'fresh');
      assert.strictEqual(report.valid, true);
      assert.strictEqual(report.manageExitCode, null);

      const config = readConfig(root);
      assert.strictEqual(config.brand.id, 'wizard-brand');
      assert.strictEqual(config.brand.name, 'Wizard Brand');
      assert.strictEqual(config.brand.url, 'https://wizardbrand.com');
      assert.strictEqual(config.brand.description, 'A wizard-made brand');
      assert.ok(!('tagline' in config.brand));
      // No contact person is asked for, and none is written
      assert.ok(!tty.streams.getRendered().includes('Contact person'), 'the wizard asks for no contact person');
      assert.deepStrictEqual(config.brand.contact, { email: 'support@wizardbrand.com' });
      assert.deepStrictEqual(Object.keys(config.targets), ['web']);
      // Inherited account list stays unwritten — the source layer keeps owning it
      assert.ok(!('account' in config));
      // A blank company answer is the standalone brand: no key at all
      assert.ok(!('company' in config));
    } finally {
      tty.close();
    }
  });

  test('interactive: customizing the account list writes account.admins into the brand config', async () => {
    const root = mkTmp('omega-onboard-');
    const tty = openTtyPrompt();

    try {
      const run = runOnboard(root, { id: 'accounts-brand', name: 'Accounts Brand', url: 'https://accountsbrand.com', targets: 'web,backend', execFn: toolProbe() });

      await tty.answer('Company brand id', '\r');
      await tty.answer('Brand description', '\r');
      await tty.answer('Brand tagline', '\r');
      await tty.answer('Keep this account list?', 'n\r');
      await tty.answer('Account email', 'boss@{domain}\r');
      await tty.answer('Manage the Firebase Auth account', '\r');   // yes (default)
      await tty.answer('Sync the contact to marketing providers?', 'n\r');
      await tty.answer('Add another account?', '\r');               // no (default)
      await tty.answer('Run manage now?', 'n\r');

      const report = await run;
      assert.strictEqual(report.valid, true);

      const config = readConfig(root);
      assert.deepStrictEqual(config.account, {
        admins: [{ email: 'boss@{domain}', account: true, marketing: false }],
      });
    } finally {
      tty.close();
    }
  });

  test('interactive: dry-run never prompts, even with a TTY, and writes nothing', async () => {
    const parent = mkTmp('omega-onboard-');
    const root = path.join(parent, 'dry-brand');
    fs.mkdirSync(root);
    const tty = openTtyPrompt();

    try {
      // No tty.answer() calls — a prompt would hang this until the timeout
      const report = await runOnboard(root, { dryRun: true });

      assert.strictEqual(report.created.length, 0);
      assert.ok(report.planned.includes('config/omega.json5'));
      assert.deepStrictEqual(fs.readdirSync(root), []);
    } finally {
      tty.close();
    }
  });

  test('interactive: an env holding OMEGA_NON_INTERACTIVE=1 opens no prompt on a terminal, and the brand is written from its flags', async () => {
    const root = mkTmp('omega-onboard-');
    const tty = openTtyPrompt();

    try {
      // No tty.answer() calls: a prompt would hang this until the timeout
      const report = await runOnboard(root, { id: 'quiet-brand', env: ownEnv({ OMEGA_NON_INTERACTIVE: '1' }) });

      assert.strictEqual(report.valid, true);
      assert.strictEqual(readConfig(root).brand.id, 'quiet-brand');
      assert.strictEqual(tty.streams.getRendered(), '', 'nothing was asked');
    } finally {
      tty.close();
    }
  });

  // ─── Fill-missing semantics ──────────────────────────────────────────────────
  test('rerun converges: second onboard keeps every file, existing files are never overwritten', async () => {
    const root = mkTmp('omega-onboard-');
    const custom = '{\n  "name": "hand-tuned",\n  "private": true,\n  "workspaces": ["targets/*"]\n}\n';
    fs.writeFileSync(path.join(root, 'package.json'), custom);

    const first = await runOnboard(root, { id: 'keeper', manage: false });
    assert.deepStrictEqual(first.kept, ['package.json']);
    assert.strictEqual(fs.readFileSync(path.join(root, 'package.json'), 'utf8'), custom);

    const second = await runOnboard(root, { manage: false });
    assert.strictEqual(second.mode, 'resume');
    assert.strictEqual(second.created.length, 0);
    assert.strictEqual(second.kept.length, first.created.length + 1);
  });

  test('resume from inside an existing brand: answers come from its config, only gaps fill in', async () => {
    const root = mkTmp('omega-onboard-');
    fs.mkdirSync(path.join(root, 'config'));
    fs.writeFileSync(path.join(root, 'config', 'omega.json5'), `{
    brand: { id: 'existing', name: 'Existing Brand', url: 'https://existing.test' },
    targets: { web: { type: 'web' } },
  }`);
    fs.mkdirSync(path.join(root, 'targets', 'web'), { recursive: true });
    fs.writeFileSync(path.join(root, 'targets', 'web', 'package.json'), '{ "name": "existing-web" }\n');

    // From INSIDE the target dir — the brand root resolves by walk-up
    const report = await runOnboard(path.join(root, 'targets', 'web'), { manage: false });

    assert.strictEqual(report.mode, 'resume');
    assert.strictEqual(report.brandRoot, root);
    assert.deepStrictEqual(report.created.sort(), ['.env', '.env.development', '.env.production', '.env.testing', '.gitattributes', '.gitignore', 'README.md', 'package.json']);

    // Scaffolded files carry the EXISTING brand's identity, not derived guesses
    const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
    assert.ok(readme.startsWith('# Existing Brand'));
  });

  test('resume: a target NAMED admin scaffolds targets/admin around its declared type', async () => {
    const root = mkTmp('omega-onboard-');
    fs.mkdirSync(path.join(root, 'config'));
    fs.writeFileSync(path.join(root, 'config', 'omega.json5'), `{
    brand: { id: 'named', name: 'Named Brand', url: 'https://named.test' },
    targets: { web: { type: 'web' }, admin: { type: 'web' } },
  }`);

    const report = await runOnboard(root, { manage: false });

    assert.strictEqual(report.mode, 'resume');
    assert.ok(report.created.includes('targets/admin/package.json'), 'the NAME is the folder');

    // The TYPE picks the framework, so the admin target is a web target
    const adminPkg = JSON.parse(fs.readFileSync(path.join(root, 'targets', 'admin', 'package.json'), 'utf8'));
    assert.strictEqual(adminPkg.name, 'named-admin');
    assert.deepStrictEqual(adminPkg.devDependencies, { '@omega.js/web': MANAGER_VERSION });

    // README lists it by name, and the brand's own config is never rewritten
    const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
    assert.match(readme, /`targets\/admin\/`/);
    assert.deepStrictEqual(Object.keys(readConfig(root).targets), ['web', 'admin']);
  });

  // ─── The company field ────────────────────────────────────────────────
  test('company: the wizard asks ONE field, and the answer lands as the top-level key', async (t) => {
    const root = mkTmp('omega-onboard-');
    const { env } = companyMachine();
    const tty = openTtyPrompt();
    t.after(() => tty.close());

    const run = runOnboard(root, { id: 'acme', name: 'Acme', url: 'https://acme.com', targets: 'web', manage: false, env });

    await tty.answer('Company brand id', 'fixture-co\r');
    await tty.answer('Brand description', '\r');
    await tty.answer('Brand tagline', '\r');
    await tty.answer('Keep this account list?', '\r');

    const report = await run;

    assert.strictEqual(report.mode, 'fresh');
    assert.strictEqual(report.valid, true);

    // The one key, outside `brand`, and nothing else about the relationship
    const config = readConfig(root);
    assert.deepStrictEqual(config.company, { id: 'fixture-co' });
    assert.strictEqual(fs.existsSync(path.join(root, '.omega', 'company.json')), false, 'the stamp is retired');

    // The signing prefix comes from the COMPANY's domain, not the brand's
    assert.strictEqual(config.certificates?.providers?.apple?.bundleIdPrefix, undefined, 'no signing target, no prefix written');

    // Onboarding the same brand again converges and keeps the answer; Enter keeps the current targets
    const rerun = runOnboard(root, { manage: false, env });
    await tty.answer('Targets (', '\r');
    const again = await rerun;
    assert.strictEqual(again.mode, 'resume');
    assert.strictEqual(again.created.length, 0);
    assert.deepStrictEqual(readConfig(root).company, { id: 'fixture-co' });
  });

  test('company: what it answers is not written into a new brand, which loads it from there', async () => {
    const { env } = companyMachine(`{
  brand: { contact: { email: 'help@fixtureco.com' } },
  theme: { id: 'newsflash', appearance: 'dark' },
  cloud: { provider: 'firebase', config: { projectId: 'fixture-co-app' } },
  certificates: { providers: { apple: { bundleIdPrefix: 'com.holding' } } },
}`);
    const root = mkTmp('omega-onboard-');

    const report = await runOnboard(root, { id: 'acme', url: 'https://acme.io', company: 'fixture-co', targets: 'web,backend,desktop', manage: false, env, execFn: toolProbe() });

    assert.strictEqual(report.valid, true);
    const answers = (config) => ({
      contact: config.brand.contact,
      theme: config.theme,
      project: config.cloud?.config?.projectId,
      prefix: config.certificates?.providers?.apple?.bundleIdPrefix,
    });
    assert.deepStrictEqual(answers(readConfig(root)), { contact: undefined, theme: undefined, project: undefined, prefix: undefined });
    assert.deepStrictEqual(answers(loadConfig(root, undefined, { env }).config), {
      contact: { email: 'help@fixtureco.com' },
      theme: { id: 'newsflash', appearance: 'dark' },
      project: 'fixture-co-app',
      prefix: 'com.holding',
    });
  });

  test('company: the Apple prefix made from its address is saved in its file, so the next brand of it changes neither file for it', async () => {
    const { env, companyRoot } = companyMachine();
    const companyFile = path.join(companyRoot, 'config', 'omega.json5');
    const onboard = async (id, options = {}) => {
      const root = mkTmp('omega-onboard-');
      await runOnboard(root, { id, url: `https://${id}.io`, company: 'fixture-co', targets: 'desktop', manage: false, env, execFn: toolProbe(), ...options });
      return root;
    };
    const before = fs.readFileSync(companyFile, 'utf8');

    await onboard('planned', { dryRun: true });
    assert.strictEqual(fs.readFileSync(companyFile, 'utf8'), before, 'a dry run writes nothing');

    const first = await onboard('acme');
    const saved = fs.readFileSync(companyFile, 'utf8');
    assert.deepStrictEqual(JSON5.parse(saved).certificates, { providers: { apple: { bundleIdPrefix: 'com.fixtureco' } } });
    assert.strictEqual(readConfig(first).certificates, undefined);

    const second = await onboard('roadrunner');
    assert.strictEqual(fs.readFileSync(companyFile, 'utf8'), saved);
    assert.strictEqual(readConfig(second).certificates, undefined);
    assert.strictEqual(loadConfig(second, undefined, { env }).config.certificates.providers.apple.bundleIdPrefix, 'com.fixtureco');
  });

  test('company: one that is not on this machine may name an Apple prefix nobody can read here, so none is made', async () => {
    const root = mkTmp('omega-onboard-');

    const report = await runOnboard(root, { id: 'acme', url: 'https://acme.io', company: 'nowhere-co', targets: 'desktop', manage: false });

    assert.strictEqual(report.valid, true);
    assert.deepStrictEqual(readConfig(root).company, { id: 'nowhere-co' });
    assert.strictEqual(readConfig(root).certificates, undefined);
  });

  test('company: its admin accounts are the list the wizard shows, and it says whose they are', async (t) => {
    const { env } = companyMachine("{ account: { admins: [{ email: 'boss@holding.test', account: true, marketing: false }] } }");
    const lines = captureConsole(t, CONSOLE_METHODS);
    const tty = openTtyPrompt();
    t.after(() => tty.close());

    const run = runOnboard(mkTmp('omega-onboard-'), { id: 'acme', name: 'Acme', url: 'https://acme.io', company: 'fixture-co', targets: 'web', manage: false, env });
    await tty.answer('Brand description', '\r');
    // From here to the question, the only word of a company is whose the list is
    const from = [lines.length, tty.streams.getRendered().length];
    await tty.answer('Brand tagline', '\r');
    await tty.answer('Keep this account list?', '\r');
    const shown = [...lines.slice(from[0]), tty.streams.getRendered().slice(from[1])].join('\n');
    await run;

    assert.match(shown, /boss@holding\.test/);
    assert.match(shown, /company/i);
  });

  // ─── Manage pins ─────────────────────────────────────────────────────────────
  test('fresh scaffold runs the workspace service green', async () => {
    const root = mkTmp('omega-onboard-');
    await runOnboard(root, { id: 'green', targets: 'web,backend', manage: false, execFn: toolProbe() });

    const report = await runManage(root, { service: 'workspace', execFn: toolProbe() });

    assert.strictEqual(report.hasErrors, false);
    assert.strictEqual(report.results.workspace.status, 'success');
  });

  test('full manage on a fresh brand: services skip cleanly, testing honestly nudges toward the frameworks', async (t) => {
    const root = mkTmp('omega-onboard-');
    await runOnboard(root, { id: 'nudge', targets: 'web,backend', manage: false, execFn: toolProbe() });
    // Both declared frameworks stubbed (the backend's is a runtime dep on its
    // target manifest since the src/dist pillar) — mirrors a post-`mgr i local` brand
    stubFrameworks(root, ['@omega.js/web', '@omega.js/backend']);

    const fetch = await liveSite(t, { 'https://nudge.com': 200, 'https://api.nudge.com/omega/health': { status: 200, body: {} } });
    // `npm view` runs synchronously here, so no registry of this process could answer it
    const exec = () => { throw new Error('offline'); };

    const report = await runManage(root, { fetch, exec, execFn: toolProbe() });

    // The scaffold itself is sound…
    assert.strictEqual(report.results.workspace.status, 'success');
    assert.strictEqual(report.results.update.status, 'success');

    // …every external service skips (no credentials, no config)…
    for (const [service, result] of Object.entries(report.results)) {
      if (service !== 'testing') {
        assert.notStrictEqual(result.status, 'error', `${service} should not error on a fresh brand`);
      }
    }

    // …and testing names exactly what's missing: the targets' framework internals
    assert.strictEqual(report.hasErrors, true);
    assert.strictEqual(report.results.testing.status, 'error');
    assert.match(report.results.testing.error, /build output/);
    assert.match(report.results.testing.error, /firebase\.json/);
  });

  test('manage handoff: --manage spawns the real CLI in the new brand, on the run\'s own env', async (t) => {
    const registry = await startRegistry({ '@omega.js/web': { latest: MANAGER_VERSION, versions: [MANAGER_VERSION] } });
    t.after(registry.close);
    const parent = mkTmp('omega-onboard-');
    const root = path.join(parent, 'handoff-brand');
    fs.mkdirSync(root);
    stubFrameworks(root, ['@omega.js/web']);

    // localhost URL → the testing service's live checks fail fast (connection
    // refused, no DNS wait); the child's honest exit 1 comes back through
    const report = await runOnboard(root, {
      id: 'handoff-brand',
      url: 'https://localhost:9',
      targets: 'web',
      manage: true,
      env: registry.env,
    });

    assert.notStrictEqual(report.manageExitCode, null);
    assert.strictEqual(report.manageExitCode, 1); // testing: build output missing, the designed nudge
    assert.deepStrictEqual([...new Set(registry.requests.map(decodeURIComponent))], ['/@omega.js/web'], 'the child\'s npm asked the registry that env names');

    // The child actually ran manage: run output landed in .omega/runs/
    const runs = fs.readdirSync(path.join(root, '.omega', 'runs'));
    assert.strictEqual(runs.length, 1);
    const run = JSON.parse(fs.readFileSync(path.join(root, '.omega', 'runs', runs[0]), 'utf8'));
    assert.strictEqual(run.brandId, 'handoff-brand');
  });

  test('in a terminal with claude and no plugin, onboarding offers the install, and yes installs it for the user', async (t) => {
    const machine = createMachine({ published: MANAGER_VERSION });
    const tty = openTtyPrompt();
    t.after(() => tty.close());

    const { report, asked } = await driveWizard(tty, runOnboard(mkTmp('omega-onboard-'), { id: 'offer-yes', ...OFFER_FLAGS, env: machine.claudeOnPath() }), { ...WIZARD_ANSWERS, Claude: 'y\r' });

    assert.strictEqual(report.valid, true);
    assert.ok(asked.includes('Claude'), 'the install was offered');
    const { records, installed, settings } = machine.state();
    assert.deepStrictEqual([records.omega.source.source, records.omega.source.repo], ['github', 'omegajs-dev/omega']);
    assert.strictEqual(installed['omega@omega'][0].scope, 'user');
    assert.strictEqual(settings.enabledPlugins['omega@omega'], true);
  });

  test('under --yes in a terminal, the plugin is installed with no question', async (t) => {
    const machine = createMachine({ published: MANAGER_VERSION });
    const tty = openTtyPrompt();
    t.after(() => tty.close());

    const env = { ...machine.claudeOnPath(), OMEGA_YES: '1' };
    const { report, asked } = await driveWizard(tty, runOnboard(mkTmp('omega-onboard-'), { id: 'offer-approved', ...OFFER_FLAGS, env }), { ...WIZARD_ANSWERS, Claude: 'n\r' });

    assert.strictEqual(report.claudePlugin, 'installed');
    assert.strictEqual(machine.state().installed['omega@omega'][0].scope, 'user');
    assert.deepStrictEqual(asked.filter((question) => ['Keep this account list?', 'Claude'].includes(question)), []);
  });

  test('answering no to the plugin install offer changes nothing on the machine', async (t) => {
    const machine = createMachine({ published: MANAGER_VERSION });
    const tty = openTtyPrompt();
    t.after(() => tty.close());

    const { report, asked } = await driveWizard(tty, runOnboard(mkTmp('omega-onboard-'), { id: 'offer-no', ...OFFER_FLAGS, env: machine.claudeOnPath() }), { ...WIZARD_ANSWERS, Claude: 'n\r' });

    assert.strictEqual(report.valid, true);
    assert.ok(asked.includes('Claude'), 'the install was offered');
    assert.deepStrictEqual(machine.mutations(), []);
    assert.deepStrictEqual(machine.state(), { records: {}, settings: {}, installed: {} });
  });

  test('with no terminal, onboarding does not offer the plugin and installs nothing', async () => {
    const machine = createMachine({ published: MANAGER_VERSION });

    const report = await runOnboard(mkTmp('omega-onboard-'), { id: 'offer-headless', ...OFFER_FLAGS, env: machine.claudeOnPath() });

    assert.strictEqual(report.valid, true);
    assert.deepStrictEqual(machine.mutations(), []);
    assert.deepStrictEqual(machine.state().installed, {});
  });
});
