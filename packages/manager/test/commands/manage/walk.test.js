/**
 * Brand loading + end-to-end manage tests over staged fixture brand
 * monorepos: target-dir→target mapping, root resolution from any depth, the full
 * workspace → update → testing loop, idempotent rerun, and hard failure on
 * an unloadable brand config (secret-shaped keys).
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, writeTree, ownEnv, applyEnv, changedEnvNames, captureConsole, escapeRegex, stubModule, withOrigin, SPAWN_TIMEOUT } = require('@omega.js/devkit/test');
const opener = require('@omega.js/devkit/open');
const { recordTools, NO_RECORDED_TOOLS } = require('@omega.js/devkit/test/recorded-tools');
const { replaceEnv } = require('@omega.js/devkit/test/replace-env');
const { generateKeyPairSync } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { parseEnv, stripVTControlCharacters } = require('node:util');

const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');
const { CI_FLAGS } = require('@omega.js/devkit/ci');
const { generatedEnvKeys, googleScopes, recordBrand, serializeEnv } = require('@omega.js/config');

// The machine registry is per-machine state: this file's fixtures write into a
// temp home, never the developer's ~/.omega.
require('../../lib/machine-floor.js');

const { resolveBrandRoot, loadBrand, discoverTargets } = require('../../../src/lib/brand.js');
const { runManage } = require('../../../src/manage.js');
const { CONSENT_REQUIRED } = require('../../../src/lib/google-auth.js');
const { SERVICE_ORDER, BOOT_SERVICES, DEFAULTS } = require('../../../src/config.js');
const manageCommand = require('../../../src/commands/manage.js');
const attachLogFile = require('@omega.js/devkit/attach-log-file');
const { throughWaits } = require('../../lib/cloud-fixture.js');
const { companyMachine } = require('../../lib/company-machine.js');
const {
  ZONE, RUM_SITES, fakeApi, cloudflareFetch, convergedResponses, forbidden, serverError,
} = require('../../lib/edge-fixture.js');
const { installedMachine } = require('../../lib/fake-claude.js');
const { openTtyPrompt } = require('../../lib/interactive.js');
const { liveSite } = require('../../lib/live-site.js');
const { toolProbe } = require('../../lib/tool-probe.js');
const { CREDENTIAL_NAMES } = require('../../lib/credential-names.js');
const { snapshot: snapshotTree } = require('../../lib/tree-snapshot.js');

// Fixture brands must never reach a real Cloudflare/Namecheap/Google account
// via shell-exported credentials: those services must skip in every e2e run
applyEnv(CREDENTIAL_NAMES);

// The workspace op reaches for `claude`. File-wide that is a fake machine that
// already has the plugin, so no walk below spawns the real one or touches ~/.claude.
replaceEnv(installedMachine().claudeOnPath());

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
  const root = mkTmp('omega-manager-brand-');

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

// ─── One vocabulary ───────────────────────────────────────────────────

/** A legacy brand: its surfaces still under apps/, the glob still apps/*. */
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

// The fixture brand's live addresses, all up: the walk ends in testing's live checks, which look for the
// tab icon and the logo of a brand that has one, its starter included
const LIVE = {
  'https://fixture-brand.test': 200,
  'https://fixture-brand.test/favicon.ico': 200,
  'https://fixture-brand.test/assets/images/brand/brandmark.png': 200,
  'https://api.fixture-brand.test/omega/health': { status: 200, body: {} },
};

// ─── A run over a Cloudflare zone ────────────────────────────────────────────

/**
 * The fixture brand with a Cloudflare token, over a zone that is config's in every
 * way but its cache rules, which are all missing. Cloudflare's address and the
 * brand's own are answered on this machine, through the real clients.
 */
async function stageZone(t, { responses = {}, refuse } = {}) {
  const root = stageBrand();
  const api = fakeApi({
    refuse,
    responses: {
      ...convergedResponses(loadBrand(root).config),
      'GET /zones': [ZONE],
      [`GET /zones?name=${ZONE.name}`]: [ZONE],
      'GET /zones/zone-1/rulesets/phases/http_request_cache_settings/entrypoint': { id: 'rs-cache', rules: [] },
      'PUT /zones/zone-1/rulesets/rs-cache': {},
      ...responses,
    },
  });
  const [cloudflare, site] = [cloudflareFetch(api), await liveSite(t, LIVE)];
  t.mock.method(global, 'fetch', (url, init) => (new URL(url).host === 'api.cloudflare.com' ? cloudflare(url, init) : site(url, init)));

  return { root, api, env: ownEnv({ CLOUDFLARE_TOKEN: 'cf-made-up' }) };
}

/** A command run from inside the brand, as the CLI runs it: what it answers is the exit code. */
async function commandFrom(root, run) {
  // The command finds its brand from the process's folder and tees the process's output, and neither has a seam
  const cwd = process.cwd();
  const restoreTee = attachLogFile.mark();
  try {
    process.chdir(root);
    return await run();
  } finally {
    restoreTee();
    process.chdir(cwd);
  }
}

const manageFrom = (root, options) => commandFrom(root, () => manageCommand(options));

/**
 * What `omega dev --full` hands the walk it starts with. The walk stands in and reports an error,
 * which ends the command there, ahead of every server it would start.
 */
async function devWalkOptions(root, env) {
  const devPath = require.resolve('../../../src/commands/dev.js');
  let asked;
  const unstub = stubModule(require.resolve('../../../src/manage.js'), {
    runManage: async (startDir, options) => {
      asked = { ...options, env: { ...options.env } };
      return { hasErrors: true };
    },
  });
  delete require.cache[devPath];
  try {
    const devCommand = require(devPath);
    await assert.rejects(commandFrom(root, () => devCommand({ full: true, env })), { message: /the manage cycle reported errors/ });
  } finally {
    unstub();
    delete require.cache[devPath];
  }
  return asked;
}

// ─── A brand on GitHub ───────────────────────────────────────────────────────

const SOURCE = 'fixture-org/fixture-brand-omega';

/** The fixture brand with a repo on GitHub and one target, whose `config` lines are its config's own. */
function stageRepoBrand(target, config = '') {
  const root = stageBrand({
    targets: false,
    config: `{
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test', description: 'A fixture brand' },
  repo: { provider: 'github', owner: 'fixture-org' },
  targets: { ${target}: { type: '${target}' } },
  ${config}
}`,
  });
  const dir = path.join(root, 'targets', target);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), WEBSITE_PKG.replace('fixture-website', `fixture-${target}`));
  fs.writeFileSync(path.join(dir, 'build.js'), WEBSITE_BUILD);
  return withOrigin(root, `https://github.com/${SOURCE}.git`);
}

/**
 * A signed-in `gh` that shows the source repo of stageRepoBrand() as it should be, and takes each secret.
 * Its env is a developer's machine on every computer, with no key of omega's own: a CI runner has the keys already, so
 * no walk sends them there. `held` names the secrets the repo has.
 */
function signedInGh(held = []) {
  const signedIn = { stdout: 'HTTP/2.0 200 OK\r\nContent-Type: application/json; charset=utf-8\r\n\r\n{"login":"fixture-user"}\n' };
  const repo = { full_name: SOURCE, private: true, homepage: '', description: 'A fixture brand' };

  const { env: { PATH }, ran } = recordTools({
    gh: {
      'api user': signedIn,
      'api -i': signedIn,
      'api --include': signedIn,
      [`api repos/${SOURCE}`]: { stdout: `${JSON.stringify(repo)}\n` },
      'secret list': { stdout: JSON.stringify(held.map((name) => ({ name }))) },
      // It reads the value it is sent, or a sender still writing would fail
      'secret set': { stdin: true },
    },
  });

  return { env: { ...ownEnv([...CI_FLAGS, ...Object.keys(generatedEnvKeys()), 'OMEGA_EDGE_KEY']), PATH }, ran };
}

const PROJECT = 'fixture-live';
const ANALYTICS = 'https://analyticsadmin.googleapis.com';
const STREAM = 'properties/1/dataStreams/1';

/**
 * Google and the brand's API, as the real `analytics` and `account` steps of a brand with one backend ask them: its
 * stream is all the step wants of it, nobody has an account, and no backend is live to make one.
 */
const GOOGLE = Object.fromEntries(Object.entries({
  [`${ANALYTICS}/v1beta/properties/1`]: { name: 'properties/1' },
  [`${ANALYTICS}/v1beta/properties/1/dataStreams`]: { dataStreams: [{ name: STREAM, type: 'WEB_DATA_STREAM', displayName: 'Fixture Brand - Backend', webStreamData: { defaultUri: 'https://api.fixture-brand.test', measurementId: 'G-MADEUP' } }] },
  [`${ANALYTICS}/v1alpha/${STREAM}/enhancedMeasurementSettings`]: DEFAULTS.analytics.providers.google.enhancedMeasurement,
  [`${ANALYTICS}/v1beta/${STREAM}/measurementProtocolSecrets`]: { measurementProtocolSecrets: [{ name: `${STREAM}/measurementProtocolSecrets/1`, displayName: 'Secret', secretValue: 'madeupstreamsecret' }] },
  [`${ANALYTICS}/v1beta/properties/1/firebaseLinks`]: { firebaseLinks: [{ name: 'properties/1/firebaseLinks/1', project: `projects/${PROJECT}` }] },
  'https://oauth2.googleapis.com/token': { access_token: 'made-up-token', expires_in: 3600 },
  [`https://identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts:lookup`]: {},
  [`https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents:runQuery`]: [],
}).map(([url, body]) => [url, { status: 200, body }]).concat([['https://api.fixture-brand.test/omega/admin/users', 404]]));

// The `company/` folder of a company that is signed in at Google and shares one key, for companyMachine()
const COMPANY_SIGNED_IN = {
  'company/.env': 'GOOGLE_CLIENT_ID="made-up-id"\nGOOGLE_CLIENT_SECRET="made-up-secret"\nSHARED_KEY="made-up-shared"\n',
  'company/.omega/auth/google-tokens.json': JSON.stringify({ access_token: 'made-up-token', refresh_token: 'made-up', expiry: Date.now() + 3_600_000, scopes: googleScopes() }),
};

/** Put a service account of the brand's project at its place, its key a real one, since the steps sign with it. */
function writeServiceAccount(root) {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  const file = path.join(root, '.omega', 'secrets', 'service-account.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ project_id: PROJECT, client_email: `suite@${PROJECT}.iam.gserviceaccount.com`, private_key: privateKey }));
}

/** Stub every service but these for the case <t>: each of the others would ask for keys of its own. */
function walkOnly(t, services) {
  for (const name of SERVICE_ORDER.filter((service) => !services.includes(service))) {
    t.after(stubModule(require.resolve(`../../../src/services/${name}/index.js`), { run: async () => ({ status: 'success' }) }));
  }
}

/** The services of the brand's one run file. */
function runServices(root) {
  const runs = path.join(root, '.omega', 'runs');
  const [file, ...others] = fs.readdirSync(runs);
  assert.deepStrictEqual(others, []);
  return JSON.parse(fs.readFileSync(path.join(runs, file), 'utf8')).services;
}

// ─── Lanes ────────────────────────────────────────────────────────────

describe('manage', () => {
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
    const outer = mkTmp('omega-manager-outer-');
    const brandRoot = path.join(outer, 'targets', 'my-brand');
    fs.mkdirSync(path.join(brandRoot, 'config'), { recursive: true });
    fs.writeFileSync(path.join(brandRoot, 'config', 'omega.json5'), BRAND_CONFIG);
    const web = path.join(brandRoot, 'targets', 'web');
    fs.mkdirSync(web, { recursive: true });

    assert.strictEqual(resolveBrandRoot(brandRoot), brandRoot);
    assert.strictEqual(resolveBrandRoot(web), brandRoot);
  });

  test('resolveBrandRoot: null outside any brand', () => {
    const empty = mkTmp('omega-manager-empty-');
    assert.strictEqual(resolveBrandRoot(empty), null);
  });

  // ─── Target dir → target mapping ─────────────────────────────────────────────
  test('discoverTargets: the brand\'s own declaration types the dir, whatever the dir is named', () => {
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

  test('loadBrand: a slash at the end of brand.url stays out of { domain }', () => {
    const root = stageBrand({
      config: `{
      brand: { id: 'fixture-brand', name: 'Fixture', url: 'https://example.com/', contact: { email: 'support@{ domain }' } },
      targets: { web: { type: 'web' } },
    }`,
    });

    assert.strictEqual(loadBrand(root).config.brand.contact.email, 'support@example.com');
  });

  test('a brand whose targets sit under apps/ discovers none, and the walk stops at the structure check', async () => {
    const root = stageLegacyBrand();
    const before = snapshotTree(path.join(root, 'apps'));

    assert.deepStrictEqual(discoverTargets(root), []);

    const report = await runManage(root, { execFn: toolProbe() });

    assert.strictEqual(report.results.workspace.status, 'error');
    assert.match(report.results.workspace.error, /workspaces must include "targets\/\*"/);
    assert.match(report.results.workspace.error, /declared target "web" has no dir, create targets\/web\//);
    assert.deepStrictEqual(snapshotTree(path.join(root, 'apps')), before, 'nothing under apps/ moves');
  });

  // A key living only in an overlay must be visible to the walk, or the mint lane
  // would write a second value over it. The overlay is PINNED to production:
  // manage reconciles real infrastructure, so the shell's own environment never
  // decides which key is judged.
  test('runManage: the env chain reads the brand .env.production overlay, whatever the shell says', async (t) => {
    const root = stageBrand();

    fs.writeFileSync(path.join(root, '.env'), 'FIXTURE_OVERLAY_KEY="from-the-base"\n');
    fs.writeFileSync(path.join(root, '.env.development'), 'FIXTURE_OVERLAY_KEY="from-the-development-overlay"\n');
    fs.writeFileSync(path.join(root, '.env.production'), 'FIXTURE_OVERLAY_KEY="from-the-production-overlay"\n');

    const env = ownEnv({ FIXTURE_OVERLAY_KEY: undefined, OMEGA_ENVIRONMENT: undefined, ENVIRONMENT: 'development' });
    await runManage(root, { fetch: await liveSite(t, LIVE), env });

    assert.strictEqual(env.FIXTURE_OVERLAY_KEY, 'from-the-production-overlay', 'the manage lane pins production: a development shell never swaps the overlay');
  });

  test("runManage: a target's build folds its own cascade: the walk's load never bakes the company's secret or another target's key", async () => {
    const GA = 'GOOGLE_ANALYTICS_SECRET';
    const root = stageBrand({ config: BRAND_CONFIG.replace('targets:', "company: { id: 'fold-co' },\n  targets:") });
    const web = path.join(root, 'targets', 'web');
    const parentRoot = mkTmp('omega-manager-walk-company-');
    fs.mkdirSync(path.join(parentRoot, 'config'));
    fs.writeFileSync(path.join(parentRoot, 'config', 'omega.json5'), "{ brand: { id: 'fold-co' }, company: { id: 'self' } }");
    fs.mkdirSync(path.join(parentRoot, 'company'));
    fs.writeFileSync(path.join(parentRoot, 'company', '.env'), `${GA}="company-made-up"\n`);
    fs.writeFileSync(path.join(root, '.env'), `${GA}_WEB="brand-made-up"\nCHROME_CLIENT_ID="chrome-made-up"\n`);

    // The target's `omega` on its npm-script PATH, folding as the web CLI does on boot
    const pkg = JSON.parse(WEBSITE_PKG);
    fs.writeFileSync(path.join(web, 'package.json'), JSON.stringify({ ...pkg, scripts: { build: 'omega build' } }));
    const bin = path.join(web, 'node_modules', '.bin', 'omega');
    fs.mkdirSync(path.dirname(bin), { recursive: true });
    fs.writeFileSync(bin, `#!/usr/bin/env node
require(${JSON.stringify(require.resolve('@omega.js/config'))}).loadEnv(process.cwd(), { target: 'web' });
require('node:fs').writeFileSync('held.json', JSON.stringify([process.env.${GA} || null, process.env.CHROME_CLIENT_ID || null]));
`, { mode: 0o755 });

    const env = ownEnv({ OMEGA_HOME: mkTmp('omega-manager-walk-home-'), [GA]: undefined, [`${GA}_WEB`]: undefined, CHROME_CLIENT_ID: undefined });
    recordBrand({ id: 'fold-co', root: parentRoot, name: 'Fold Co', url: 'https://fold-co.test' }, { env });

    const report = await runManage(root, { service: 'update', env, execFn: toolProbe() });

    assert.strictEqual(report.hasErrors, false);
    assert.strictEqual(env.CHROME_CLIENT_ID, 'chrome-made-up', "the walk's load landed in its own env");
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(web, 'held.json'), 'utf8')), ['brand-made-up', null]);
  });

  // Google's own client and the sign-in made with it both sit in the company's folder, and the brand has neither
  test('runManage: a brand of a company asks Google with the company\'s sign-in, and holds none itself', async (t) => {
    captureConsole(t);
    const { mock } = t.mock.method(global, 'fetch', async () => Response.json({
      siteEntry: [{ siteUrl: 'sc-domain:fixture-brand.test', permissionLevel: 'siteOwner' }],
      sitemap: [{ path: 'https://fixture-brand.test/sitemap.xml' }],
    }));
    const root = stageBrand({
      config: BRAND_CONFIG.replace('targets:', "company: { id: 'sign-in-co' },\n  cloud: { provider: 'firebase', config: { projectId: 'fixture-live' } },\n  targets:"),
    });
    const parentRoot = writeTree({
      'config/omega.json5': "{ brand: { id: 'sign-in-co' }, company: { id: 'self' } }",
      'company/.env': 'GOOGLE_CLIENT_ID="made-up-id"\nGOOGLE_CLIENT_SECRET="made-up-secret"\n',
      'company/.omega/auth/google-tokens.json': JSON.stringify({ access_token: 'company-token', refresh_token: 'r', expiry: Date.now() + 3_600_000, scopes: googleScopes() }),
    }, 'omega-manager-walk-company-');
    const env = ownEnv({ OMEGA_HOME: mkTmp('omega-manager-walk-home-'), OMEGA_NON_INTERACTIVE: '1' });
    recordBrand({ id: 'sign-in-co', root: parentRoot, name: 'Sign In Co', url: 'https://sign-in-co.test' }, { env });

    await runManage(root, { service: 'search', env, execFn: toolProbe() });

    const askedWith = new Set(mock.calls.map(({ arguments: [, init] }) => init.headers.Authorization));
    assert.deepStrictEqual([...askedWith], ['Bearer company-token']);
    assert.ok(!fs.existsSync(path.join(root, '.omega', 'auth')), 'nothing of the sign-in is written in the brand');
  });

  test('runManage: a key the workspace service mints is in env for the later update service and in the brand .env, never in process.env', async (t) => {
    const root = stageBrand({ config: BRAND_CONFIG.replace("web: { type: 'web' },", "web: { type: 'web' }, backend: { type: 'backend' },") });
    const backend = path.join(root, 'targets', 'backend');
    // The update service runs this build: it reads the key the walk wrote to the brand .env
    fs.mkdirSync(backend);
    fs.writeFileSync(path.join(backend, 'package.json'), JSON.stringify({ name: 'fixture-backend', private: true, scripts: { build: 'node build.js' } }));
    fs.writeFileSync(path.join(backend, 'build.js'), `${WEBSITE_BUILD}fs.writeFileSync(path.join(__dirname, 'dist', 'key.txt'), process.env.OMEGA_WEBHOOK_KEY || '');\n`);
    const env = ownEnv(Object.keys(generatedEnvKeys()));
    const before = { ...process.env };

    const report = await runManage(root, { fetch: await liveSite(t, LIVE), env, execFn: toolProbe(), continueOnError: true });

    assert.strictEqual(report.results.update.status, 'success');
    const written = parseEnv(fs.readFileSync(path.join(root, '.env'), 'utf8')).OMEGA_WEBHOOK_KEY;
    assert.ok(written, 'the brand .env holds the minted key');
    assert.ok(env.OMEGA_WEBHOOK_KEY === written, 'the env handed in holds it');
    assert.ok(fs.readFileSync(path.join(backend, 'dist', 'key.txt'), 'utf8') === written, 'the later service read it');
    assert.ok(!('OMEGA_WEBHOOK_KEY' in process.env), 'process.env has no such name');
    assert.deepStrictEqual(changedEnvNames(before), []);
  });

  test('runManage: full loop — workspace, update (build), testing all pass; run output + gitignore written', async (t) => {
    const root = stageBrand();

    const report = await runManage(root, { fetch: await liveSite(t, LIVE) });

    assert.strictEqual(report.hasErrors, false);
    assert.strictEqual(report.results.workspace.status, 'success');
    // No repo block configured (its presence is the switch) → clean skip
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
    // config, so the env skip names the secret half alone)
    assert.strictEqual(report.results.captcha.status, 'skipped');
    assert.match(report.results.captcha.reason, /RECAPTCHA_SECRET_KEY/);
    // No analytics providers configured → clean skip
    assert.strictEqual(report.results.analytics.status, 'skipped');
    assert.match(report.results.analytics.reason, /no analytics providers/);
    // No Google credentials in the environment → clean skip
    assert.strictEqual(report.results.search.status, 'skipped');
    assert.match(report.results.search.reason, /GOOGLE_CLIENT_ID/);
    // No advertising provider authored → clean skip. Through the REAL
    // pipeline, so this proves the DEFAULTS merge doesn't resurrect the entry
    assert.strictEqual(report.results.advertising.status, 'skipped');
    assert.match(report.results.advertising.reason, /no advertising\.providers\.adsense/);
    // No monitor CHOSEN → clean skip. The role-level switch is a schema default
    // so `monitoring.enabled` is always present; the pick still is not —
    // a default under `providers.sentry` would opt every brand in.
    assert.strictEqual(report.results.monitoring.status, 'skipped');
    assert.match(report.results.monitoring.reason, /no monitoring\.providers entry/);
    // No SendGrid API key in the environment → clean skip
    assert.strictEqual(report.results.campaigns.status, 'skipped');
    assert.match(report.results.campaigns.reason, /SENDGRID_API_KEY/);
    // Web-only fixture → the newsletter list has no backend to fill it, so no Beehiiv key is asked for
    assert.strictEqual(report.results.newsletter.status, 'skipped');
    assert.deepStrictEqual(report.results.newsletter.missingEnv || [], []);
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
    // Fixture has no logo → the step gives it a starter and makes the rest from it
    assert.strictEqual(report.results.assets.status, 'success');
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

  test('runManage: the company brand itself, with no logo and no company folder yet, still gets its starter', async () => {
    const root = stageBrand({ config: BRAND_CONFIG.replace('targets:', "company: { id: 'self' },\n  targets:") });

    const report = await runManage(root, { service: 'assets' });

    assert.strictEqual(report.results.assets.status, 'success');
    assert.ok(fs.existsSync(path.join(root, 'assets', 'logo', 'brandmark.svg')));
  });

  for (const [what, name, named] of [
    ['whose brand.font is found nowhere', "name: 'Fixture Brand', font: 'Missing-Font',", /Missing-Font/],
    ['and no brand.name', '', /brand\.name/],
  ]) {
    test(`runManage: a brand with no logo ${what} fails at assets, which names it, and gets no logo`, async () => {
      const root = stageBrand({ config: BRAND_CONFIG.replace("name: 'Fixture Brand',", name) });

      const report = await runManage(root, { service: 'assets' });

      assert.strictEqual(report.results.assets.status, 'error');
      assert.match(report.results.assets.error, named);
      assert.ok(!fs.existsSync(path.join(root, 'assets', 'logo', 'brandmark.svg')));
    });
  }

  test('runManage: rerun is idempotent — same statuses, single gitignore entry', async (t) => {
    const root = stageBrand();

    await runManage(root, { fetch: await liveSite(t, LIVE) });
    const second = await runManage(root, { fetch: await liveSite(t, LIVE) });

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

  test('runManage: a service run() that hits a consent gate warns — the walk continues, the report stays clean', async (t) => {
    const root = stageBrand();

    // A dead Google grant surfaces as the coded throw from inside the service,
    // past preflight (which only knows what the token store RECORDS).
    const unstubService = stubModule(require.resolve('../../../src/services/repo/index.js'), {
      run: async () => {
        throw errorWithCode('Google consent required (scopes: webmasters), run the service once interactively to grant it', CONSENT_REQUIRED);
      },
    });

    let report;
    try {
      report = await runManage(root, { fetch: await liveSite(t, LIVE) });
    } finally {
      unstubService();
    }

    assert.strictEqual(report.results.repo.status, 'warned', 'a pending human gate is not a failure');
    assert.match(report.results.repo.output.auth.needsInteractive, /Google consent required/);
    assert.strictEqual(report.results.testing.status, 'success', 'the walk ran on to the last service');
    assert.strictEqual(report.hasErrors, false, 'so the dev boot reading this report still starts the stack');
  });

  // ─── Changes at an outside service ───────────────────────────────────────────
  test('omega manage: a write a service refuses fails its step and the command, and every later step and service still runs', async (t) => {
    const { root, api, env } = await stageZone(t, { refuse: forbidden });
    const lines = captureConsole(t, ['log', 'warn', 'error']);

    const code = await manageFrom(root, { env });

    assert.strictEqual(code, 1);
    const services = runServices(root);
    const statusOf = (name) => services.find(({ service }) => service === name).status;
    assert.strictEqual(statusOf('edge'), 'error');
    assert.ok(api.call('GET', '/zones/zone-1/workers/routes'), 'the last step of the service ran');
    assert.strictEqual(services.at(-1).service, SERVICE_ORDER.at(-1));
    assert.strictEqual(statusOf('update'), 'success');

    // All that follows the last service's one step is the summary
    const printed = stripVTControlCharacters(lines.join('\n'));
    const summary = printed.slice(printed.lastIndexOf('→ target-checks'));
    assert.match(summary, /cache-rules/);
    assert.match(summary, /Authentication error/);
    assert.match(summary, /Changes: 1 failed/);
  });

  for (const [label, options, status, writes] of [['made', {}, 'made', 1], ['would make', { dryRun: true }, 'planned', 0]]) {
    test(`runManage: the summary counts the changes a run ${label}, and the run file lists each with its step`, async (t) => {
      const { root, api, env } = await stageZone(t);
      const lines = captureConsole(t);

      const report = await runManage(root, { service: 'edge', env, ...options });

      assert.strictEqual(report.hasErrors, false);
      assert.strictEqual(api.mutations().length, writes);
      const [edge] = runServices(root);
      assert.deepStrictEqual(edge.changes.map((change) => [change.operation, change.status]), [['cache-rules', status]]);
      assert.ok(edge.changes[0].what, 'and what it was');
      assert.match(stripVTControlCharacters(lines.join('\n')), new RegExp(`Changes: 1 ${status}`));
    });
  }

  test('runManage: a read that fails stops its service and the run there, and --continue-on-error goes past it', async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);
    const { root, api, env } = await stageZone(t, { responses: { [`GET ${RUM_SITES}/list`]: serverError } });

    const stopped = await runManage(root, { env });

    assert.strictEqual(stopped.results.edge.status, 'error');
    assert.strictEqual(api.call('GET', '/zones/zone-1/workers/routes'), undefined, 'the step after it never ran');
    assert.strictEqual(stopped.results.update, undefined, 'nor did a later service');

    const past = await runManage(root, { env, continueOnError: true });

    assert.strictEqual(past.hasErrors, true);
    assert.strictEqual(past.results.edge.status, 'error');
    assert.strictEqual(past.results.testing.status, 'success');
  });

  test('config: the boot lane is the local slice — file work only, and every entry is a real service', () => {
    assert.deepStrictEqual([...BOOT_SERVICES], ['workspace', 'assets'], 'network/rebuild services stay out: a dev boot waits on this list');
    for (const service of BOOT_SERVICES) {
      assert.ok(SERVICE_ORDER.includes(service), `${service} is not in SERVICE_ORDER — a rename orphaned the lane list`);
    }
  });

  test('runManage: lane boot walks exactly the boot services, in SERVICE_ORDER order', async () => {
    const root = stageBrand();

    const report = await runManage(root, { lane: 'boot' });

    assert.deepStrictEqual(Object.keys(report.results), ['workspace', 'assets'], 'the slow lane (cloud, disperse, update, account and the rest) never runs at boot');
    assert.strictEqual(report.hasErrors, false);
  });

  /** The fixture brand with a manual registrar, over a zone Cloudflare gives its nameservers at look `assignedAtLook`: never, by default. */
  async function stageBareZone(t, { assignedAtLook = Infinity } = {}) {
    const asked = `GET /zones?name=${ZONE.name}`;
    let looks = 0;
    const stage = await stageZone(t, {
      responses: {
        [asked]: () => {
          looks += 1;
          return [looks < assignedAtLook ? { ...ZONE, status: 'initializing', name_servers: [] } : { ...ZONE, name_servers: ['abe.ns.cloudflare.com'] }];
        },
      },
    });
    fs.writeFileSync(path.join(stage.root, 'config', 'omega.json5'), BRAND_CONFIG.replace('targets:', 'domain: { providers: { squarespace: {} } },\n  targets:'));

    return { ...stage, looks: () => looks };
  }

  for (const [what, optionsOf] of [
    ['a dry run', async (root, env) => ({ dryRun: true, env })],
    ['the whole walk inside `omega dev --full`', devWalkOptions],
  ]) {
    test(`runManage: ${what} waits for nothing: it looks once, warns and goes on`, async (t) => {
      captureConsole(t, ['log', 'warn', 'error']);
      const { root, env, looks } = await stageBareZone(t);
      const options = await optionsOf(root, env);

      const report = await throughWaits(t, () => runManage(root, { ...options, service: 'domain' }));

      assert.strictEqual(report.results.domain.status, 'warned');
      assert.strictEqual(report.hasErrors, false);
      assert.strictEqual(looks(), 1);
    });
  }

  test('runManage: the headless switch alone, as `omega pipeline` sets it, stops no wait', async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);
    const { root, env, looks } = await stageBareZone(t, { assignedAtLook: 3 });

    const report = await throughWaits(t, () => runManage(root, { service: 'domain', env: { ...env, OMEGA_NON_INTERACTIVE: '1' } }));

    assert.strictEqual(report.results.domain.status, 'success', JSON.stringify(report.results.domain.warned));
    assert.strictEqual(looks(), 3);
  });

  // ─── The keys go to GitHub after the last step that makes one ─────────
  test('omega manage: a new brand with a desktop target and no signing key is walked to its end and ends well, and publishing and disperse name each key it owes', { skip: NO_RECORDED_TOOLS }, async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);
    const root = stageRepoBrand('desktop');
    const { env, ran } = signedInGh();

    const report = await runManage(root, { fetch: await liveSite(t, LIVE), env: { ...env, OMEGA_NON_INTERACTIVE: '1' }, execFn: toolProbe() });

    assert.strictEqual(report.results.repo.status, 'success');
    const [last, { error }] = Object.entries(report.results).at(-1);
    assert.strictEqual(last, 'testing', `it stopped at ${last}: ${error}`);
    assert.strictEqual(report.hasErrors, false, 'so the command ends with 0');
    for (const { status, warned } of [report.results.publishing, report.results.disperse]) {
      assert.strictEqual(status, 'warned');
      const reasons = warned.map(({ reason }) => reason).join('\n');
      for (const key of ['WIN_EV_TOKEN_PATH', 'WIN_CSC_KEY_PASSWORD', 'SNAPCRAFT_STORE_CREDENTIALS']) assert.ok(reasons.includes(key), reasons);
    }
    assert.deepStrictEqual(ran().filter((command) => command.startsWith('gh secret set')), []);
  });

  test('omega manage: a captcha secret typed in this run is among the keys it sends to GitHub', { skip: NO_RECORDED_TOOLS }, async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);
    const root = stageRepoBrand('backend', "captcha: { providers: { recaptcha: { siteKey: 'made-up-site-key', domainsConfirmed: ['fixture-brand.test'] } } },");
    // What a backend's keys are not sent without
    fs.writeFileSync(path.join(root, '.env'), ['OMEGA_ADMIN_KEY', 'OMEGA_WEBHOOK_KEY', 'OMEGA_NAMESPACE', 'UNSUBSCRIBE_HMAC_KEY'].map((key) => `${key}="made-up"\n`).join(''));
    // The order of the walk is what this is about
    walkOnly(t, ['repo', 'captcha', 'disperse']);
    // Google's answer to a check of a good secret with a token that is none
    t.mock.method(global, 'fetch', async () => Response.json({ success: false, 'error-codes': ['invalid-input-response'] }));
    t.mock.method(opener, 'openExternal', async () => true);
    const { env, ran } = signedInGh();
    const tty = openTtyPrompt();
    t.after(() => tty.close());

    const run = runManage(root, { env, execFn: toolProbe() });
    await tty.answer('Set up now?', '\r', SPAWN_TIMEOUT);
    await tty.answer('Press Enter to open', '\r');
    await tty.answer('Paste RECAPTCHA_SECRET_KEY:', 'typed-in-this-run\r');
    const report = await run;

    assert.strictEqual(report.hasErrors, false);
    assert.strictEqual(report.results.disperse.status, 'success');
    assert.ok(ran().some((command) => command.startsWith(`gh secret set RECAPTCHA_SECRET_KEY --repo ${SOURCE}`)), ran().map((command) => command.split(' ').slice(0, 4).join(' ')).join('\n'));
  });

  // Its `.env` stays on the computer that made it, so the keys at GitHub are the only other copy
  test('omega manage: a fresh copy of a brand, whose .env this very run makes, deletes no key GitHub holds, says why, and ends well', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);
    const root = stageRepoBrand('backend');
    walkOnly(t, ['workspace', 'repo', 'disperse']);
    const { env, ran } = signedInGh(['OPENAI_API_KEY', 'STRIPE_SECRET_KEY']);

    const report = await runManage(root, { env: { ...env, OMEGA_NON_INTERACTIVE: '1' }, execFn: toolProbe() });

    const made = Object.entries(parseEnv(fs.readFileSync(path.join(root, '.env'), 'utf8'))).filter(([, value]) => value).map(([name]) => name);
    assert.deepStrictEqual(made.sort(), Object.keys(generatedEnvKeys()).sort(), 'the run made omega\'s own keys, and no other');
    assert.deepStrictEqual(ran().filter((command) => command.startsWith('gh secret delete')), []);
    assert.ok(lines.some((line) => ['.env', 'OPENAI_API_KEY', 'STRIPE_SECRET_KEY'].every((word) => line.includes(word))), lines.join('\n'));
    assert.strictEqual(report.hasErrors, false);
  });

  // The first writes its key ahead of the send and the second behind it, for the next walk to find
  for (const [service, key] of [['analytics', 'GOOGLE_ANALYTICS_SECRET_BACKEND'], ['account', 'ACCOUNT_PASSWORD_SEED']]) {
    test(`omega manage, twice over a fresh copy of a brand of a company: the real ${service} step writes ${key} into the .env, and neither walk deletes a key GitHub holds`, { skip: NO_RECORDED_TOOLS }, async (t) => {
      const lines = captureConsole(t, ['log', 'warn', 'error']);
      const root = stageRepoBrand('backend', `company: { id: 'fixture-co' }, cloud: { provider: 'firebase', config: { projectId: '${PROJECT}' } }, analytics: { providers: { google: { propertyId: '1' } } },`);
      const { env: own, ran } = signedInGh(['MY_OWN_KEY', 'SHARED_KEY']);
      const { env } = companyMachine('{}', { base: own, files: COMPANY_SIGNED_IN });
      // The cloud step brings it on the way
      writeServiceAccount(root);
      walkOnly(t, ['workspace', 'repo', service, 'disperse']);
      t.mock.method(global, 'fetch', await liveSite(t, GOOGLE));

      for (const walk of ['first', 'second']) {
        const from = lines.length;
        await runManage(root, { env: { ...env, OMEGA_NON_INTERACTIVE: '1' }, execFn: toolProbe(), continueOnError: true });

        const said = lines.slice(from);
        assert.deepStrictEqual(ran().filter((command) => command.startsWith('gh secret delete')), [], `the ${walk} walk`);
        assert.ok(said.some((line) => line.includes('MY_OWN_KEY')), `the ${walk} walk names the key at stake:\n${said.join('\n')}`);
      }

      assert.ok(parseEnv(fs.readFileSync(path.join(root, '.env'), 'utf8'))[key], `the step wrote its key:\n${lines.join('\n')}`);
    });
  }

  describe('a computer whose .env lacks the edge key and one other key that GitHub holds, with no Cloudflare token and no terminal', { skip: NO_RECORDED_TOOLS }, () => {
    const VALUES = Object.fromEntries([...Object.keys(generatedEnvKeys()), 'MY_KEY'].map((name) => [name, `made-up-${name.toLowerCase()}`]));

    /** `omega manage` there, whole or as `options` ask, over the services that have to do with the key: its report, what it deleted and each line. */
    async function manageThere(t, options) {
      const lines = captureConsole(t, ['log', 'warn', 'error']);
      const root = stageRepoBrand('backend', "cloud: { provider: 'firebase', config: { projectId: 'fixture-live' } },");
      fs.writeFileSync(path.join(root, '.env'), serializeEnv(VALUES));
      walkOnly(t, ['repo', 'edge', 'disperse']);
      const { env, ran } = signedInGh([...Object.keys(VALUES), 'OLD_KEY', 'OMEGA_EDGE_KEY']);

      const report = await runManage(root, { ...options, env: { ...env, OMEGA_NON_INTERACTIVE: '1' }, execFn: toolProbe() });
      return { report, lines, deleted: ran().filter((command) => command.startsWith('gh secret delete ')) };
    }

    for (const [which, options] of [['a whole omega manage', {}], ['omega manage --service=disperse', { service: 'disperse' }]]) {
      test(`${which} leaves the edge key at GitHub, says how to drop it by hand, deletes the other one, and shows no value`, async (t) => {
        const { report, lines, deleted } = await manageThere(t, options);

        assert.ok(['skipped', undefined].includes(report.results.edge?.status), 'the edge step brought no key');
        assert.deepStrictEqual(deleted, [`gh secret delete OLD_KEY --repo ${SOURCE}`]);
        assert.ok(lines.some((line) => line.includes(`gh secret delete OMEGA_EDGE_KEY --repo ${SOURCE}`)), lines.join('\n'));
        assert.deepStrictEqual(Object.values(VALUES).filter((value) => lines.some((line) => line.includes(value))), []);
        assert.strictEqual(report.hasErrors, false);
      });
    }
  });

  test('runManage: an unknown lane throws instead of silently walking everything', async () => {
    const root = stageBrand();

    await assert.rejects((() => runManage(root, { lane: 'quick' }))(), { message: 'Unknown lane "quick" (lanes: boot)' });
  });

  test('runManage: --service still wins over a lane (the more specific ask)', async () => {
    const root = stageBrand();

    const report = await runManage(root, { service: 'workspace', lane: 'boot' });

    assert.deepStrictEqual(Object.keys(report.results), ['workspace']);
  });

  test('runManage: on a boot lane, preflight still names what MANAGE owes, without walking or failing it', async (t) => {
    const root = stageBrand();

    const lines = captureConsole(t);
    const report = await runManage(root, { lane: 'boot' });
    const log = lines.join('\n');

    // The full setup's gaps are still reported…
    assert.match(log, /⚑ Preflight/);
    assert.match(log, /edge: missing CLOUDFLARE_TOKEN/);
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

  test('a backend missing the Firebase CLI gets the line once, and the walk goes on', async (t) => {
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

    const lines = captureConsole(t, ['log', 'warn', 'error']);
    const report = await runManage(root, { fetch: await liveSite(t, LIVE), execFn });
    const output = lines.join('\n');

    assert.strictEqual(output.split(line).length - 1, 1, `the line prints once: ${output}`);
    assert.strictEqual(Object.keys(report.results).pop(), SERVICE_ORDER.at(-1), 'the walk ran on to the last service');
  });

  for (const [which, targets, files, named] of [
    ['one backend of each kind, no folder of either made yet,', "api: { type: 'backend' }, server: { type: 'backend', projectType: 'custom' }", {}, ['api: java', 'api: firebase']],
    ['a backend that its own file makes a server', "api: { type: 'backend' }", { 'targets/api/config/omega.json5': "{ projectType: 'custom' }" }, []],
  ]) {
    test(`omega manage: with no machine tool here, a brand with ${which} is told of ${named.length > 0 ? 'Java and the Firebase CLI for the Firebase one alone' : 'none'}`, async (t) => {
      const root = writeTree({
        'config/omega.json5': `{ brand: { id: 'fixture-brand', name: 'Fixture' }, targets: { ${targets} } }`,
        ...files,
      }, 'omega-manager-tools-');
      const lines = captureConsole(t, ['log', 'warn', 'error']);

      // The service that steps aside at once: the tools are named ahead of every one
      await runManage(root, { service: 'migrations', execFn: toolProbe('java', 'firebase') });

      const told = lines.map((line) => /(\S+) is not installed \(the (\S+) target needs it/.exec(line)).filter(Boolean);
      assert.deepStrictEqual(told.map(([, tool, target]) => `${target}: ${tool}`), named, lines.join('\n'));
    });
  }

  // membership is a fact of the brand, so the header states it on EVERY
  // run: the id and where the company is, or that there is none.
  test('runManage: the header always states the company: none, here, or not on this machine', async (t) => {
    const lines = captureConsole(t);
    const companyLine = () => lines.filter((line) => line.includes('Company:')).pop();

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
    assert.match(companyLine(), new RegExp(`Company:\\s+fixture-co \\(${escapeRegex(parent)}\\)$`));
  });

  test('runManage: a company answered during a run counts from there on: each later step has its config, its keys and its folder', async (t) => {
    const { env, companyRoot } = companyMachine("{ payment: { currency: 'EUR' } }", {
      files: { 'company/.env': 'OMEGA_WEBHOOK_KEY="company-made-up"\n' },
      base: ownEnv(Object.keys(generatedEnvKeys())),
    });
    const root = stageBrand();
    const seen = [];
    // The one other service of a boot walk that has anything to run
    t.after(stubModule(require.resolve('../../../src/services/assets/index.js'), {
      run: async (context) => {
        seen.push([context.companyRoot, context.brandConfig.payment.currency, context.options.env.OMEGA_WEBHOOK_KEY]);
        return { status: 'success' };
      },
    }));
    const tty = openTtyPrompt();
    t.after(() => tty.close());

    const run = runManage(root, { lane: 'boot', env });
    // Answered once: a second ask would hang the run
    await tty.answer('Company brand id', 'fixture-co\r');
    const report = await run;

    assert.strictEqual(report.hasErrors, false);
    assert.deepStrictEqual(seen, [[companyRoot, 'EUR', 'company-made-up']]);
    // The rest of the workspace step had the company too, or it would have made the brand a key of its own
    assert.strictEqual(parseEnv(fs.readFileSync(path.join(root, '.env'), 'utf8')).OMEGA_WEBHOOK_KEY, undefined);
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

  // ─── The migration lane ───────────────────────────────────────────────

  /** A brand with no backend, a .env and a state file holding a retired section beside its deploy record. */
  function stageMigrationBrand() {
    const root = stageBrand();
    fs.writeFileSync(path.join(root, '.env'), 'FIXTURE_KEY="kept"\n');
    fs.mkdirSync(path.join(root, '.omega'));
    fs.writeFileSync(path.join(root, '.omega', 'state.json'), JSON.stringify({ edge: { zoneId: 'zone-abc' }, deploy: { web: { version: '1.0.0' } } }, null, 2));
    return root;
  }

  /** The brand files a walk could write, as their text. */
  const brandFiles = (root) => Object.fromEntries(['config/omega.json5', '.env', '.omega/state.json'].map((rel) => [rel, fs.readFileSync(path.join(root, rel), 'utf8')]));

  test('runManage: --migration=<name> walks the migrations service alone, and its audit writes nothing', async () => {
    const root = stageMigrationBrand();
    const before = brandFiles(root);

    const report = await runManage(root, { migration: 'users' });

    assert.deepStrictEqual(Object.keys(report.results), ['migrations']);
    assert.strictEqual(report.results.migrations.status, 'skipped');
    assert.strictEqual(report.results.migrations.reason, 'no backend target');
    assert.strictEqual(report.hasErrors, false);
    assert.deepStrictEqual(brandFiles(root), before);

    const runsDir = path.join(root, '.omega', 'runs');
    const run = JSON.parse(fs.readFileSync(path.join(runsDir, fs.readdirSync(runsDir)[0]), 'utf8'));
    assert.deepStrictEqual(run.services.map((s) => s.service), ['migrations']);
  });

  test('runManage: bare --migration walks the migrations service alone, and leaves the state file as it was', async () => {
    const root = stageMigrationBrand();
    const before = brandFiles(root);

    const report = await runManage(root, { migration: true });

    assert.deepStrictEqual(Object.keys(report.results), ['migrations']);
    assert.deepStrictEqual(brandFiles(root), before);
  });

  test('runManage: --execute widens no walk: --migration still runs the migrations service alone', async () => {
    const report = await runManage(stageMigrationBrand(), { migration: 'users', execute: true });

    assert.deepStrictEqual(Object.keys(report.results), ['migrations']);
  });

  test('runManage: --service=migrations with --migration is the same ask', async () => {
    const report = await runManage(stageMigrationBrand(), { migration: 'users', service: 'migrations' });

    assert.deepStrictEqual(Object.keys(report.results), ['migrations']);
    assert.strictEqual(report.results.migrations.reason, 'no backend target');
  });

  test('runManage: --migration with another --service is refused before any service runs', async () => {
    const root = stageMigrationBrand();

    await assert.rejects(runManage(root, { migration: 'users', service: 'edge' }), { message: '--migration runs the migrations service alone; drop --service=edge' });
    assert.ok(!fs.existsSync(path.join(root, '.omega', 'runs')), 'no run record: no service ran');
  });

  test('runManage: a refused option pair or lane is refused before any brand is looked for', async () => {
    const empty = mkTmp('manage-no-brand-');

    await assert.rejects(runManage(empty, { migration: 'users', service: 'edge' }), { message: '--migration runs the migrations service alone; drop --service=edge' });
    await assert.rejects(runManage(empty, { lane: 'full' }), { message: 'Unknown lane "full" (lanes: boot)' });
  });

  test('runManage: --strict with --migration judges the migrations service alone, so edge\'s missing token fails nothing', async (t) => {
    const lines = captureConsole(t);
    const report = await runManage(stageMigrationBrand(), { migration: 'users', strict: true });
    const log = lines.join('\n');

    assert.doesNotMatch(log, /⚑ Preflight/, 'the walkthrough never names a service this run does not walk');
    assert.doesNotMatch(log, /edge: missing CLOUDFLARE_TOKEN/);
    assert.strictEqual(report.hasErrors, false);
  });

  test('runManage: dry-run reports what update would do without building, and leaves the machine\'s brand list alone', async () => {
    const root = stageBrand();
    const home = mkTmp('omega-manager-walk-home-');

    const report = await runManage(root, { dryRun: true, env: ownEnv({ OMEGA_HOME: home }) });

    assert.strictEqual(fs.existsSync(path.join(home, 'brands.json')), false);
    assert.strictEqual(report.results.update.status, 'success');
    const webSteps = report.results.update.output.results.web.steps;
    assert.strictEqual(webSteps[0].skipped, true);
    assert.ok(!fs.existsSync(path.join(root, 'targets', 'web', 'dist')));
    // testing then honestly reports the missing build output
    assert.strictEqual(report.results.testing.status, 'error');
  });
});
