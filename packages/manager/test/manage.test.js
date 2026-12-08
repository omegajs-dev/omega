/**
 * Brand loading + end-to-end manage tests over staged fixture brand
 * monorepos: target-dir→target mapping, root resolution from any depth, the full
 * workspace → update → testing loop, idempotent rerun, and hard failure on
 * an unloadable brand config (secret-shaped keys).
 */
const assert = require('node:assert/strict');
const { describe, test, before, after } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { recordBrand } = require('@omega.js/config');

// The machine registry is per-machine state: this file's fixtures write into a
// temp home, never the developer's ~/.omega (#677).
require('@omega.js/devkit/test/temp-home');

const { resolveBrandRoot, loadBrand, discoverTargets } = require('../src/lib/brand.js');
const { runManage } = require('../src/manage.js');
const { CONSENT_REQUIRED } = require('../src/lib/google-auth.js');
const { SERVICE_ORDER, BOOT_SERVICES } = require('../src/config.js');
const { createMachine } = require('./lib/fake-claude.js');
const { toolProbe } = require('./lib/tool-probe.js');

// The workspace op reaches for `claude`. File-wide that is a fake machine that
// already has the plugin, so no walk below spawns the real one or touches ~/.claude.
const MANAGER_VERSION = require('../package.json').version;
let restoreClaude;

// Fixture brands must never reach a real Cloudflare/Namecheap/Google account
// via shell-exported credentials — those services must skip in every e2e run
delete process.env.CLOUDFLARE_TOKEN;
delete process.env.NAMECHEAP_USERNAME;
delete process.env.NAMECHEAP_API_KEY;
delete process.env.GOOGLE_CLIENT_ID;
delete process.env.GOOGLE_CLIENT_SECRET;
delete process.env.RECAPTCHA_SITE_KEY;
delete process.env.RECAPTCHA_SECRET_KEY;
delete process.env.META_ACCESS_TOKEN;
delete process.env.TIKTOK_ACCESS_TOKEN;
delete process.env.SENDGRID_API_KEY;
delete process.env.OMEGA_WEBHOOK_KEY;
delete process.env.BEEHIIV_API_KEY;
delete process.env.STRIPE_SECRET_KEY;
delete process.env.PAYPAL_CLIENT_SECRET;
delete process.env.CHARGEBEE_API_KEY;
delete process.env.SLAPFORM_SERVICE_ACCOUNT;
delete process.env.CHATSY_SERVICE_ACCOUNT;
delete process.env.REPLYIFY_SERVICE_ACCOUNT;
delete process.env.SERVER_SERVICE_ACCOUNT;
delete process.env.APPLE_API_ISSUER;
delete process.env.APPLE_API_KEY_ID;
delete process.env.APPLE_TEAM_ID;
delete process.env.CSC_KEY_PASSWORD;
delete process.env.APPLE_KEYCHAIN_PASSWORD;
delete process.env.ACCOUNT_PASSWORD_SEED;

// ─── Fixture staging ─────────────────────────────────────────────────────────

const BRAND_CONFIG = `{
  brand: {
    id: 'fixture-brand',
    name: 'Fixture Brand',
    url: 'https://fixture-brand.test',
  },
  targets: {
    web: { type: 'web' },
  },
}`;

// A website target with NO deps (install skips — no network in tests) whose
// build writes dist/index.html, mirroring a real web target's output.
const WEBSITE_PKG = JSON.stringify({
  name: 'fixture-website',
  private: true,
  scripts: { build: 'node build.js' },
}, null, 2);

const WEBSITE_BUILD = `const fs = require('node:fs');
const path = require('node:path');
fs.mkdirSync(path.join(__dirname, 'dist'), { recursive: true });
fs.writeFileSync(path.join(__dirname, 'dist', 'index.html'), '<!doctype html><title>fixture</title>');
`;

function stageBrand({ config = BRAND_CONFIG, targets = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-manager-brand-'));

  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({
    name: 'fixture-brand',
    private: true,
    workspaces: ['targets/*'],
  }, null, 2));

  fs.mkdirSync(path.join(root, 'config'));
  fs.writeFileSync(path.join(root, 'config', 'omega.json5'), config);

  if (targets) {
    const web = path.join(root, 'targets', 'web');
    fs.mkdirSync(web, { recursive: true });
    fs.writeFileSync(path.join(web, 'package.json'), WEBSITE_PKG);
    fs.writeFileSync(path.join(web, 'build.js'), WEBSITE_BUILD);
  }

  return root;
}

// ─── One vocabulary (#443) ───────────────────────────────────────────────────

/** A pre-#443 brand: its surfaces still under apps/, the glob still apps/*. */
function stageLegacyBrand() {
  const root = stageBrand();

  fs.renameSync(path.join(root, 'targets'), path.join(root, 'apps'));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({
    name: 'fixture-brand',
    private: true,
    workspaces: ['apps/*'],
  }, null, 2));

  return root;
}

// ─── End-to-end manage ───────────────────────────────────────────────────────

// Testing's live checks read fetch/retryDelayMs from runManage options — a
// canned 200 keeps the full loop network-free (the fixture URL never resolves)
const FAKE_FETCH_200 = { fetch: async () => ({ status: 200, json: async () => ({}) }), retryDelayMs: 0 };

// ─── Lanes (#228) ────────────────────────────────────────────────────────────

/** captureLog for an async run (the walk + its printed walkthrough/summary). */
async function captureLogAsync(fn) {
  const lines = [];
  const original = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  try {
    await fn();
  } finally {
    console.log = original;
  }
  return lines.join('\n');
}

describe('manage', () => {
  before(() => {
    restoreClaude = createMachine({
      marketplaces: { omega: { source: 'github', repo: 'Omega-JS-Stack/omega' } },
      installed: { 'omega@omega': MANAGER_VERSION },
      published: MANAGER_VERSION,
    }).activate();
  });
  after(() => restoreClaude());

  // ─── Brand root resolution ───────────────────────────────────────────────────
  test('resolveBrandRoot: from the root, from inside a target, from a nested dir', () => {
    const root = stageBrand();
    const nested = path.join(root, 'targets', 'web', 'src', 'deep');
    fs.mkdirSync(nested, { recursive: true });

    assert.strictEqual(resolveBrandRoot(root), root);
    assert.strictEqual(resolveBrandRoot(path.join(root, 'targets', 'web')), root);
    assert.strictEqual(resolveBrandRoot(nested), root);
  });

  test('resolveBrandRoot: a target\'s own config dir never masquerades as the brand root', () => {
    const root = stageBrand();
    // Give the target its own config/omega.json5 — resolution from inside it must
    // still climb to the BRAND root
    const targetConfig = path.join(root, 'targets', 'web', 'config');
    fs.mkdirSync(targetConfig, { recursive: true });
    fs.writeFileSync(path.join(targetConfig, 'omega.json5'), `{ targets: { web: { type: 'web' } } }`);

    assert.strictEqual(resolveBrandRoot(path.join(root, 'targets', 'web')), root);
  });

  test('resolveBrandRoot: a brand nested in a parent workspace\'s targets/ dir still resolves (sandbox-brand case)', () => {
    // {outer}/targets/my-brand/{config,targets/web}: no config above my-brand,
    // so my-brand is the brand root even though it sits under a targets/ dir
    const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-manager-outer-'));
    const brandRoot = path.join(outer, 'targets', 'my-brand');
    fs.mkdirSync(path.join(brandRoot, 'config'), { recursive: true });
    fs.writeFileSync(path.join(brandRoot, 'config', 'omega.json5'), BRAND_CONFIG);
    const web = path.join(brandRoot, 'targets', 'web');
    fs.mkdirSync(web, { recursive: true });

    assert.strictEqual(resolveBrandRoot(brandRoot), brandRoot);
    assert.strictEqual(resolveBrandRoot(web), brandRoot);
  });

  test('resolveBrandRoot: null outside any brand', () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-manager-empty-'));
    assert.strictEqual(resolveBrandRoot(empty), null);
  });

  // ─── Target dir → target mapping ─────────────────────────────────────────────
  test('discoverTargets: the brand\'s own declaration types the dir, whatever the dir is named (#886)', () => {
    const root = stageBrand({
      config: `{
      brand: { id: 'fixture-brand', name: 'Fixture', url: 'https://fixture-brand.test' },
      targets: { web: { type: 'web' }, docs: { type: 'web' } },
    }`,
    });
    fs.mkdirSync(path.join(root, 'targets', 'docs'), { recursive: true });

    const byName = Object.fromEntries(discoverTargets(root).map((entry) => [entry.name, entry.target]));
    assert.strictEqual(byName.web, 'web');
    assert.strictEqual(byName.docs, 'web', 'a second web-typed target needs no naming convention');
  });

  test('loadBrand: a dir the brand never declares maps via its own config, and nothing else is unmapped', () => {
    const root = stageBrand();

    // targets/api declares targets.backend in its target-root config/omega.json5
    // (ONE authored location for every target since the src/dist pillar —
    // functions/config is staged output now) and the brand file never names it
    const apiConfig = path.join(root, 'targets', 'api', 'config');
    fs.mkdirSync(apiConfig, { recursive: true });
    fs.writeFileSync(path.join(apiConfig, 'omega.json5'), `{ targets: { backend: { type: 'backend' } } }`);

    const brand = loadBrand(root);
    assert.strictEqual(brand.id, 'fixture-brand');
    assert.deepStrictEqual(brand.enabledTargets, ['web']);

    const byName = Object.fromEntries(brand.targets.map((entry) => [entry.name, entry.target]));
    assert.strictEqual(byName.web, 'web');
    assert.strictEqual(byName.api, 'backend');
  });

  test('loadBrand: config load failure lands in configError, never throws', () => {
    const root = stageBrand({
      config: `{ brand: { id: 'x', name: 'X' }, connections: { clientSecret: 'oops' }, targets: { web: { type: 'web' } } }`,
    });

    const brand = loadBrand(root);
    assert.match(brand.configError, /Secret-shaped keys/);
    assert.deepStrictEqual(brand.enabledTargets, []);
  });

  test('loadBrand: templates { domain } from brand.url', () => {
    const root = stageBrand({
      config: `{
      brand: { id: 'fixture-brand', name: 'Fixture', url: 'https://fixture-brand.test', contact: { email: 'support@{ domain }' } },
      targets: { web: { type: 'web' } },
    }`,
    });

    const brand = loadBrand(root);
    assert.strictEqual(brand.config.brand.contact.email, 'support@fixture-brand.test');
  });

  test('discoverTargets: a brand still on apps/ fails LOUD with the migration pointer, never a zero-target walk', () => {
    const root = stageLegacyBrand();

    assert.throws(() => discoverTargets(root), { message: /still carries apps\/ instead of targets\/ \(#443\)/ });
    assert.throws(() => loadBrand(root), { message: /--migration=targets-rename --execute/ });
  });

  test('runManage: --migration=targets-rename runs the rename ALONE — the one brand discovery refuses to walk', async () => {
    const root = stageLegacyBrand();

    const audit = await runManage(root, { migration: 'targets-rename' });
    assert.strictEqual(audit.hasErrors, false);
    assert.strictEqual(audit.results.migrations.output.targetsRename.audit, true);
    assert.ok(fs.existsSync(path.join(root, 'apps', 'web')), 'the default run moved nothing');

    const report = await runManage(root, { migration: 'targets-rename', execute: true });
    assert.strictEqual(report.hasErrors, false);
    assert.ok(!fs.existsSync(path.join(root, 'apps')), 'apps/ is gone');
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).workspaces, ['targets/*']);

    // …and the brand the migration fixed now loads like any other
    assert.deepStrictEqual(loadBrand(root).targets.map((entry) => entry.name), ['web']);
  });

  // #586 — the manage walk judges every key on the RESOLVED cascade (it mints a
  // missing one into the brand .env), so a value that lives only in an
  // environment overlay has to be visible to it. Without the overlay in the
  // chain, `.env.production` would read as absent and the mint lane would write
  // a second value over the top of it.
  //
  // The overlay it reads is PINNED to production: manage reconciles real
  // infrastructure with production credentials, so the shell's incidental
  // environment never decides which key the walk judges.
  test('runManage: the env chain reads the brand .env.production overlay, whatever the shell says', async () => {
    const root = stageBrand();
    const saved = { ENVIRONMENT: process.env.ENVIRONMENT, OMEGA_ENVIRONMENT: process.env.OMEGA_ENVIRONMENT };

    fs.writeFileSync(path.join(root, '.env'), 'FIXTURE_OVERLAY_KEY="from-the-base"\n');
    fs.writeFileSync(path.join(root, '.env.development'), 'FIXTURE_OVERLAY_KEY="from-the-development-overlay"\n');
    fs.writeFileSync(path.join(root, '.env.production'), 'FIXTURE_OVERLAY_KEY="from-the-production-overlay"\n');

    try {
      delete process.env.FIXTURE_OVERLAY_KEY;
      delete process.env.OMEGA_ENVIRONMENT;
      process.env.ENVIRONMENT = 'development';

      await runManage(root, { ...FAKE_FETCH_200 });

      assert.strictEqual(process.env.FIXTURE_OVERLAY_KEY, 'from-the-production-overlay', 'the manage lane pins production — a development shell never swaps the overlay');
    } finally {
      delete process.env.FIXTURE_OVERLAY_KEY;
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('runManage: full loop — workspace, update (build), testing all pass; run output + gitignore written', async () => {
    const root = stageBrand();

    const report = await runManage(root, { ...FAKE_FETCH_200 });

    assert.strictEqual(report.hasErrors, false);
    assert.strictEqual(report.results.workspace.status, 'success');
    // No repo block configured (its presence is the switch, #883) → clean skip
    assert.strictEqual(report.results.repo.status, 'skipped');
    assert.match(report.results.repo.reason, /repo\.owner/);
    // No CLOUDFLARE_TOKEN in the environment → clean skip
    assert.strictEqual(report.results.edge.status, 'skipped');
    assert.match(report.results.edge.reason, /CLOUDFLARE_TOKEN/);
    // No domain.providers registrar configured → clean skip
    assert.strictEqual(report.results.domain.status, 'skipped');
    assert.match(report.results.domain.reason, /domain\.providers/);
    // No project id means "not yet chosen", so cloud still asks for its Google
    // client keys; none in the environment → clean skip naming them
    assert.strictEqual(report.results.cloud.status, 'skipped');
    assert.match(report.results.cloud.reason, /GOOGLE_CLIENT_ID/);
    // No reCAPTCHA secret in the environment → clean skip (the site key is
    // config now, #893, so the env skip names the secret half alone)
    assert.strictEqual(report.results.captcha.status, 'skipped');
    assert.match(report.results.captcha.reason, /RECAPTCHA_SECRET_KEY/);
    // No analytics providers configured → clean skip
    assert.strictEqual(report.results.analytics.status, 'skipped');
    assert.match(report.results.analytics.reason, /no analytics providers/);
    // No Google credentials in the environment → clean skip
    assert.strictEqual(report.results.search.status, 'skipped');
    assert.match(report.results.search.reason, /GOOGLE_CLIENT_ID/);
    // No advertising provider authored → clean skip (wave-5 F10: through the
    // REAL pipeline — proves the DEFAULTS merge doesn't resurrect the entry)
    assert.strictEqual(report.results.advertising.status, 'skipped');
    assert.match(report.results.advertising.reason, /no advertising\.providers\.adsense/);
    // No monitor CHOSEN → clean skip. The role-level switch is a schema default
    // (#478) so `monitoring.enabled` is always present; the pick still is not —
    // a default under `providers.sentry` would opt every brand in.
    assert.strictEqual(report.results.monitoring.status, 'skipped');
    assert.match(report.results.monitoring.reason, /no monitoring\.providers entry/);
    // No SendGrid API key in the environment → clean skip
    assert.strictEqual(report.results.campaigns.status, 'skipped');
    assert.match(report.results.campaigns.reason, /SENDGRID_API_KEY/);
    // No Beehiiv API key in the environment → clean skip
    assert.strictEqual(report.results.newsletter.status, 'skipped');
    assert.match(report.results.newsletter.reason, /BEEHIIV_API_KEY/);
    // Fixture has no priced products → clean skip before any provider check
    assert.strictEqual(report.results.payment.status, 'skipped');
    assert.match(report.results.payment.reason, /no paid products/);
    // No forms.providers.slapform.formId configured → clean skip
    assert.strictEqual(report.results.forms.status, 'skipped');
    assert.match(report.results.forms.reason, /forms\.providers\.slapform\.formId/);
    // No inbound.chat.providers.chatsy.agentId configured → clean skip
    assert.strictEqual(report.results.chat.status, 'skipped');
    assert.match(report.results.chat.reason, /inbound\.chat\.providers\.chatsy\.agentId/);
    // Web-only fixture → the email agent has no backend to answer for
    assert.strictEqual(report.results.email.status, 'skipped');
    assert.match(report.results.email.reason, /no backend target/);
    // No company-server service account → clean skip
    assert.strictEqual(report.results.server.status, 'skipped');
    assert.match(report.results.server.reason, /SERVER_SERVICE_ACCOUNT/);
    // Fixture has no logo sources → clean skip with guidance
    assert.strictEqual(report.results.assets.status, 'skipped');
    assert.match(report.results.assets.reason, /brandmark\.svg/);
    // Web-only fixture → no desktop/mobile target to sign for
    assert.strictEqual(report.results.certificates.status, 'skipped');
    assert.match(report.results.certificates.reason, /no desktop or mobile target/);
    // No OpenAI key in the environment and no TTY to paste it → clean skip
    // naming it alone: the Anthropic key is asked only with a backend target
    assert.strictEqual(report.results.ai.status, 'skipped');
    assert.match(report.results.ai.reason, /OPENAI_API_KEY/);
    assert.doesNotMatch(report.results.ai.reason, /ANTHROPIC_API_KEY/);
    // No parasite SEO content configured → clean skip with sidecar guidance
    assert.strictEqual(report.results.seo.status, 'skipped');
    assert.match(report.results.seo.reason, /no SEO content configured/);
    assert.strictEqual(report.results.update.status, 'success');
    // Web-only fixture → no backend whose Firebase Auth accounts to manage
    assert.strictEqual(report.results.account.status, 'skipped');
    assert.match(report.results.account.reason, /no backend target/);
    // Data migrations never run without the explicit --migration flag
    assert.strictEqual(report.results.migrations.status, 'skipped');
    assert.match(report.results.migrations.reason, /--migration flag not set/);
    assert.strictEqual(report.results.testing.status, 'success');

    // The build actually produced the site
    assert.ok(fs.existsSync(path.join(root, 'targets', 'web', 'dist', 'index.html')));

    // Install was resolution-gated and skipped (fixture has no deps) — no stray
    // node_modules materialized
    const rootSteps = report.results.update.output.results.root.steps;
    assert.strictEqual(rootSteps[0].phase, 'install');
    assert.strictEqual(rootSteps[0].skipped, true);
    assert.ok(!fs.existsSync(path.join(root, 'node_modules')));

    // Transient run output landed in .omega/runs/
    const runsDir = path.join(root, '.omega', 'runs');
    assert.strictEqual(fs.readdirSync(runsDir).length, 1);
    const run = JSON.parse(fs.readFileSync(path.join(runsDir, fs.readdirSync(runsDir)[0]), 'utf8'));
    assert.strictEqual(run.brandId, 'fixture-brand');
    assert.deepStrictEqual(run.services.map((s) => s.service), ['workspace', 'repo', 'edge', 'domain', 'cloud', 'captcha', 'analytics', 'search', 'advertising', 'monitoring', 'campaigns', 'newsletter', 'payment', 'forms', 'chat', 'email', 'server', 'directory', 'assets', 'certificates', 'publishing', 'ai', 'disperse', 'seo', 'update', 'account', 'migrations', 'bookmark', 'testing']);

    // .omega/ got gitignored
    const gitignore = fs.readFileSync(path.join(root, '.gitignore'), 'utf8');
    assert.ok(gitignore.includes('.omega/'));
  });

  test('runManage: rerun is idempotent — same statuses, single gitignore entry', async () => {
    const root = stageBrand();

    await runManage(root, { ...FAKE_FETCH_200 });
    const second = await runManage(root, { ...FAKE_FETCH_200 });

    assert.strictEqual(second.hasErrors, false);
    assert.strictEqual(second.results.workspace.status, 'success');
    assert.strictEqual(second.results.testing.status, 'success');

    const gitignore = fs.readFileSync(path.join(root, '.gitignore'), 'utf8');
    const entries = gitignore.split('\n').filter((line) => line.trim() === '.omega/');
    assert.strictEqual(entries.length, 1);
  });

  test('runManage: a service that ran carries its wall time, in the report and the run record', async () => {
    const root = stageBrand();

    const report = await runManage(root, { service: 'workspace' });

    assert.strictEqual(typeof report.results.workspace.durationMs, 'number');
    assert.ok(report.results.workspace.durationMs >= 0);

    const runsDir = path.join(root, '.omega', 'runs');
    const run = JSON.parse(fs.readFileSync(path.join(runsDir, fs.readdirSync(runsDir)[0]), 'utf8'));
    assert.strictEqual(typeof run.services[0].durationMs, 'number');
  });

  test('runManage: a service run() that hits a consent gate warns — the walk continues, the report stays clean (#228)', async () => {
    const root = stageBrand();

    // A dead Google grant surfaces as the coded throw from inside the service,
    // past preflight (which only knows what the token store RECORDS).
    const servicePath = require.resolve('../src/services/repo/index.js');
    const original = require.cache[servicePath];
    require.cache[servicePath] = {
      id: servicePath,
      filename: servicePath,
      path: path.dirname(servicePath),
      loaded: true,
      exports: {
        run: async () => {
          const error = new Error('Google consent required (scopes: webmasters) — run the service once interactively to grant it');
          error.code = CONSENT_REQUIRED;
          throw error;
        },
      },
    };

    let report;
    try {
      report = await runManage(root, { ...FAKE_FETCH_200 });
    } finally {
      if (original) {
        require.cache[servicePath] = original;
      } else {
        delete require.cache[servicePath];
      }
    }

    assert.strictEqual(report.results.repo.status, 'warned', 'a pending human gate is not a failure');
    assert.match(report.results.repo.output.auth.needsInteractive, /Google consent required/);
    assert.strictEqual(report.results.testing.status, 'success', 'the walk ran on to the last service');
    assert.strictEqual(report.hasErrors, false, 'so the dev boot reading this report still starts the stack');
  });

  test('config: the boot lane is the local slice — file work only, and every entry is a real service', () => {
    assert.deepStrictEqual([...BOOT_SERVICES], ['workspace', 'assets', 'disperse'], 'network/rebuild services stay out — a dev boot waits on this list');
    for (const service of BOOT_SERVICES) {
      assert.ok(SERVICE_ORDER.includes(service), `${service} is not in SERVICE_ORDER — a rename orphaned the lane list`);
    }
  });

  test('runManage: lane boot walks exactly the boot services, in SERVICE_ORDER order (#228)', async () => {
    const root = stageBrand();

    const report = await runManage(root, { lane: 'boot' });

    assert.deepStrictEqual(Object.keys(report.results), ['workspace', 'assets', 'disperse'], 'the slow lane (cloud, campaigns, update, account…) never runs at boot');
    assert.strictEqual(report.hasErrors, false);
  });

  test('runManage: an unknown lane throws instead of silently walking everything', async () => {
    const root = stageBrand();

    await assert.rejects((() => runManage(root, { lane: 'quick' }))(), { message: /Unknown lane/ });
  });

  test('runManage: --service still wins over a lane (the more specific ask)', async () => {
    const root = stageBrand();

    const report = await runManage(root, { service: 'workspace', lane: 'boot' });

    assert.deepStrictEqual(Object.keys(report.results), ['workspace']);
  });

  test('runManage: on a boot lane, preflight still names what MANAGE owes — without walking or failing it (#228)', async () => {
    const root = stageBrand();

    let report;
    const log = await captureLogAsync(async () => {
      report = await runManage(root, { lane: 'boot' });
    });

    // The full setup's gaps are still reported…
    assert.match(log, /⚑ Preflight/);
    assert.match(log, /edge — missing CLOUDFLARE_TOKEN/);
    // …but a manage-lane finding never becomes a result of THIS run
    assert.strictEqual(report.results.edge, undefined, 'an unwalked service records nothing');
    assert.strictEqual(report.hasErrors, false, 'and never fails the boot');
  });

  test('runManage: unloadable brand config fails the workspace service and stops the run', async () => {
    const root = stageBrand({
      config: `{ brand: { id: 'x', name: 'X' }, connections: { clientSecret: 'oops' }, targets: { web: { type: 'web' } } }`,
    });

    const report = await runManage(root, {});

    assert.strictEqual(report.hasErrors, true);
    assert.strictEqual(report.results.workspace.status, 'error');
    assert.match(report.results.workspace.error, /Secret-shaped keys/);
    // stopOnError: update/testing never ran
    assert.strictEqual(report.results.update, undefined);
    assert.strictEqual(report.results.testing, undefined);
  });

  test('runManage: a target with no type walks to the workspace report instead of throwing', async () => {
    const root = stageBrand({
      config: `{ brand: { id: 'fixture-brand', name: 'Fixture' }, targets: { web: {} } }`,
    });

    const report = await runManage(root, { execFn: toolProbe() });

    assert.strictEqual(report.results.workspace.status, 'error');
    assert.match(report.results.workspace.error, /targets\.web must declare a type/);
  });

  test('runManage: enabled target with no dir is a structure error naming the dir to create', async () => {
    const root = stageBrand({
      config: `{
      brand: { id: 'fixture-brand', name: 'Fixture', url: 'https://fixture-brand.test' },
      targets: { web: { type: 'web' }, backend: { type: 'backend' } },
    }`,
    });

    const report = await runManage(root, { execFn: toolProbe() }); // every machine tool probe passes

    assert.strictEqual(report.hasErrors, true);
    assert.match(report.results.workspace.error, /create targets\/backend\//);
  });

  test('#1032 case 8: a backend missing the Firebase CLI gets the line once, and the walk goes on', async () => {
    const { missingMachineTools, machineToolLine } = require('@omega.js/devkit/machine-tools');
    // The probe seam (options.execFn): only the Firebase CLI's probe fails
    const execFn = toolProbe('firebase');
    const line = machineToolLine(missingMachineTools([{ name: 'backend', type: 'backend' }], { platform: process.platform, execFn })[0]);
    const root = stageBrand({
      config: `{
      brand: { id: 'fixture-brand', name: 'Fixture', url: 'https://fixture-brand.test' },
      targets: { web: { type: 'web' }, backend: { type: 'backend' } },
    }`,
    });
    fs.mkdirSync(path.join(root, 'targets', 'backend'));
    fs.writeFileSync(path.join(root, 'targets', 'backend', 'package.json'), JSON.stringify({ name: 'fixture-backend', private: true }));

    let report;
    const lines = [];
    const methods = ['log', 'warn', 'error'];
    const originals = methods.map((method) => console[method]);
    methods.forEach((method) => { console[method] = (...args) => lines.push(args.join(' ')); });
    try {
      report = await runManage(root, { ...FAKE_FETCH_200, execFn });
    } finally {
      methods.forEach((method, i) => { console[method] = originals[i]; });
    }
    const output = lines.join('\n');

    assert.strictEqual(output.split(line).length - 1, 1, `the line prints once: ${output}`);
    assert.strictEqual(Object.keys(report.results).pop(), SERVICE_ORDER.at(-1), 'the walk ran on to the last service');
  });

  // #677: membership is a fact of the brand, so the header states it on EVERY
  // run: the id and where the company is, or that there is none.
  test('runManage: the header always states the company: none, here, or not on this machine', async () => {
    const lines = [];
    const log = console.log;
    console.log = (...args) => lines.push(args.join(' '));
    const companyLine = () => lines.filter((line) => line.includes('Company:')).pop();

    try {
      const standalone = stageBrand();
      await runManage(standalone, { service: 'workspace' });
      assert.match(companyLine(), /Company:\s+none$/);

      const orphan = stageBrand({
        config: `{ brand: { id: 'fixture-brand' }, company: { id: 'nowhere-co' }, targets: { web: { type: 'web' } } }`,
      });
      await runManage(orphan, { service: 'workspace' });
      assert.match(companyLine(), /Company:\s+nowhere-co \(not on this machine\)$/);

      const parent = stageBrand();
      recordBrand({ id: 'fixture-co', root: parent, name: 'Fixture Co', url: 'https://fixture-co.test' });
      const child = stageBrand({
        config: `{ brand: { id: 'fixture-brand' }, company: { id: 'fixture-co' }, targets: { web: { type: 'web' } } }`,
      });
      await runManage(child, { service: 'workspace' });
      assert.match(companyLine(), new RegExp(`Company:\\s+fixture-co \\(${parent.replace(/\//g, '\\/')}\\)$`));
    } finally {
      console.log = log;
    }
  });

  test('runManage: disabled brand is skipped whole', async () => {
    const root = stageBrand({
      config: `{ enabled: false, brand: { id: 'fixture-brand', name: 'Fixture' }, targets: { web: { type: 'web' } } }`,
    });

    const report = await runManage(root, {});
    assert.strictEqual(report.skipped, true);
    assert.strictEqual(report.hasErrors, false);
  });

  test('runManage: --service runs exactly one service; unknown service throws', async () => {
    const root = stageBrand();

    const report = await runManage(root, { service: 'workspace' });
    assert.deepStrictEqual(Object.keys(report.results), ['workspace']);

    await assert.rejects((() => runManage(root, { service: 'nope' }))(), { message: /Unknown service/ });
  });

  test('runManage: dry-run reports what update would do without building', async () => {
    const root = stageBrand();

    const report = await runManage(root, { dryRun: true });

    assert.strictEqual(report.results.update.status, 'success');
    const webSteps = report.results.update.output.results.web.steps;
    assert.strictEqual(webSteps[0].skipped, true);
    assert.ok(!fs.existsSync(path.join(root, 'targets', 'web', 'dist')));
    // testing then honestly reports the missing build output
    assert.strictEqual(report.results.testing.status, 'error');
  });
});
