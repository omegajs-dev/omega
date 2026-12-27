// Tests for src/lib/preflight.js: the gate run before any service. The keys a
// service is missing come from @omega.js/config's one function (names only,
// values NEVER printed); the scopes come from the row of Google's sign-in, checked
// against the token store's granted-scopes record. Plus the run/skip/strict
// verdicts, the walkthrough content, and the runManage wiring.

const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, applyEnv, captureConsole } = require('@omega.js/devkit/test');
const { replaceEnv } = require('@omega.js/devkit/test/replace-env');
const fs = require('node:fs');
const path = require('node:path');
const { stripVTControlCharacters } = require('node:util');
const jetpack = require('fs-jetpack');
const { withStreams } = require('@omega.js/devkit/test/prompt-streams');

// The machine registry is per-machine state: this file's fixtures write into a
// temp home, never the developer's ~/.omega.
require('../../lib/machine-floor.js');

const { envSchemaEntry, googleScopes, resolveCompany } = require('@omega.js/config');

const { REQUIRES, SERVICE_ORDER } = require('../../../src/config.js');
const { runPreflight, readTokenStore } = require('../../../src/lib/preflight.js');
const { runManage } = require('../../../src/manage.js');
const { googleTokenStorePath } = require('../../../src/lib/google-auth.js');
const { installedMachine } = require('../../lib/fake-claude.js');
const { CREDENTIAL_NAMES } = require('../../lib/credential-names.js');
const { missingPermissionsSaid } = require('../../lib/edge-fixture.js');

// Preflight checks must be deterministic regardless of the shell's exports
applyEnv(CREDENTIAL_NAMES);

// The workspace op reaches for `claude`. File-wide that is a fake machine that
// already has the plugin, so no walk below spawns the real one or touches ~/.claude.
replaceEnv(installedMachine().claudeOnPath());

const SECRET_VALUE = 'super-secret-preflight-value-never-printed';
const GOOGLE_CLIENT = { GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: SECRET_VALUE };

// The Google OAuth client is a cloud key, asked only once the project is a real one
const REAL_PROJECT = { cloud: { provider: 'firebase', config: { projectId: 'preflight-live' } } };

// A whole Google sign-in but for the AdSense box, which its owner left empty, and what is said of it
const ADSENSE_LEFT_EMPTY = { access_token: 'tok', scopes: googleScopes().filter((scope) => !scope.includes('adsense')), account_email: 'ops@example.test' };
const ADSENSE_LINE = 'The Google sign-in is missing the permission "View your AdSense data": without it omega cannot read the site\'s state in AdSense. ';

function stageTokenStore(tokens) {
  const root = mkTmp('omega-preflight-');
  if (tokens) {
    jetpack.write(googleTokenStorePath({ brandRoot: root, companyRoot: null }), JSON.stringify(tokens));
  }
  return root;
}

// ─── what each service is found missing ─────────────────────────────────────
//
// Real services on real configs: what a service needs and when lives in the
// env schema, and preflight asks the one function for the verb `manage`.

/**
 * One preflight run, its printed lines captured.
 * @param {import('node:test').TestContext} t - The case the console is captured for.
 * @param {string[]} services - The services to check.
 * @param {object} brandConfig - The brand config.
 * @param {object} [run] - { isTTY, brandRoot, company, options, vars (set over the suite's env) }.
 * @returns {{ findings: object[], gates: object, log: string }}
 */
function preflight(t, services, brandConfig, { isTTY = false, brandRoot = stageTokenStore(null), company, options = {}, vars = {} } = {}) {
  const lines = captureConsole(t);
  const result = withStreams(isTTY, () => runPreflight({ services, brandConfig, brandRoot, company, options: { ...options, env: ownEnv(vars) } }));
  return { ...result, log: lines.join('\n') };
}

// A brand of a company, both real on disk: the parent carries the
// shared `company/` tree, whose `.env` is the tier every sub-brand inherits,
// and the machine registry is how the child's `company: { id }` resolves.
function stageCompanyBrand({ envFile = true } = {}) {
  const parentRoot = mkTmp('omega-preflight-company-');
  fs.mkdirSync(path.join(parentRoot, 'config'), { recursive: true });
  fs.writeFileSync(
    path.join(parentRoot, 'config', 'omega.json5'),
    JSON.stringify({ brand: { id: 'parent-brand', name: 'Parent', url: 'https://parent.test' } }),
  );
  fs.mkdirSync(path.join(parentRoot, 'company', 'config'), { recursive: true });
  fs.writeFileSync(path.join(parentRoot, 'company', 'config', 'omega.json5'), JSON.stringify({}));
  if (envFile) fs.writeFileSync(path.join(parentRoot, 'company', '.env'), 'SHARED="value"\n');
  fs.writeFileSync(
    path.join(process.env.OMEGA_HOME, 'brands.json'),
    JSON.stringify({ 'parent-brand': { root: parentRoot, name: 'Parent', url: 'https://parent.test' } }),
  );

  const root = mkTmp('omega-preflight-child-');
  fs.mkdirSync(path.join(root, 'config'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'config', 'omega.json5'),
    JSON.stringify({ brand: { id: 'child-brand', name: 'Child', url: 'https://child.test' }, company: { id: 'parent-brand' } }),
  );

  return {
    root,
    companyEnv: path.join(parentRoot, 'company', '.env'),
    companySignIn: path.join(parentRoot, 'company', '.omega', 'auth', 'google-tokens.json'),
  };
}

// ─── runManage wiring ───────────────────────────────────────────────────────

/** A brand on disk with one web target: `projectId` gives it a cloud project, `adsense` an AdSense client. */
function stageBrand({ projectId, adsense } = {}) {
  const root = mkTmp('omega-preflight-brand-');
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({
    name: 'preflight-brand',
    private: true,
    workspaces: ['targets/*'],
  }, null, 2));
  fs.mkdirSync(path.join(root, 'config'));
  const cloud = projectId ? `\n  cloud: { provider: 'firebase', config: { projectId: '${projectId}' } },` : '';
  const advertising = adsense ? `\n  advertising: { providers: { adsense: { client: '${adsense}' } } },` : '';
  fs.writeFileSync(path.join(root, 'config', 'omega.json5'), `{
  brand: {
    id: 'preflight-brand',
    name: 'Preflight Brand',
    url: 'https://preflight-brand.test',
  },${cloud}${advertising}
  targets: {
    web: { type: 'web' },
  },
}`);
  // A no-dep web target whose build writes dist/index.html: the update
  // service must pass so the loop provably continues PAST preflight skips
  fs.mkdirSync(path.join(root, 'targets', 'web'), { recursive: true });
  fs.writeFileSync(path.join(root, 'targets', 'web', 'package.json'), JSON.stringify({
    name: 'preflight-web',
    private: true,
    scripts: { build: 'node build.js' },
  }, null, 2));
  fs.writeFileSync(path.join(root, 'targets', 'web', 'build.js'), `const fs = require('node:fs');
const path = require('node:path');
fs.mkdirSync(path.join(__dirname, 'dist'), { recursive: true });
fs.writeFileSync(path.join(__dirname, 'dist', 'index.html'), '<!doctype html><title>preflight</title>');
`);
  return root;
}

describe('preflight', () => {
  test('preflight: edge turned off, no finding', (t) => {
    const { findings, gates } = preflight(t, ['edge'], { edge: { providers: { cloudflare: { enabled: false } } } });
    assert.strictEqual(findings.length, 0);
    assert.strictEqual(gates.edge, undefined);
  });

  // The advertising gate is the client id alone. A config still carrying the
  // deleted `enabled` key must not silence the preflight ask for the account the
  // service still manages.
  test('preflight: the advertising ask is client presence, not a second switch', (t) => {
    const withClient = preflight(t, ['advertising'], { ...REAL_PROJECT, advertising: { providers: { adsense: { client: 'ca-pub-1', enabled: false } } } });
    assert.ok(withClient.gates.advertising, 'a configured client id asks for its credentials');
    assert.deepStrictEqual([...withClient.gates.advertising.missingEnv].sort(), ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET']);

    const noClient = preflight(t, ['advertising'], { ...REAL_PROJECT, advertising: { providers: { adsense: {} } } });
    assert.strictEqual(noClient.gates.advertising, undefined, 'no client id, nothing to ask for');
  });

  test('preflight: missing env, a finding naming the exact vars', (t) => {
    const { gates } = preflight(t, ['edge'], {});
    assert.deepStrictEqual(gates.edge.missingEnv, ['CLOUDFLARE_TOKEN']);
    assert.strictEqual(gates.edge.needsInteractive, undefined, 'a missing secret is no consent gap');
  });

  test('preflight: env present, no finding', (t) => {
    const { findings, gates } = preflight(t, ['edge'], {}, { vars: { CLOUDFLARE_TOKEN: SECRET_VALUE } });
    assert.strictEqual(findings.length, 0);
    assert.deepStrictEqual(gates, {});
  });

  test('preflight: namecheap creds only for namecheap brands', (t) => {
    const squarespace = preflight(t, ['domain'], { domain: { providers: { squarespace: {} } } });
    assert.deepStrictEqual(squarespace.gates.domain.missingEnv, ['CLOUDFLARE_TOKEN']);

    const namecheap = preflight(t, ['domain'], { domain: { providers: { namecheap: {} } } });
    assert.deepStrictEqual([...namecheap.gates.domain.missingEnv].sort(), ['CLOUDFLARE_TOKEN', 'NAMECHEAP_API_KEY', 'NAMECHEAP_USERNAME']);

    // No provider chosen: the service skips itself and preflight stays quiet
    assert.strictEqual(preflight(t, ['domain'], {}).gates.domain, undefined);
  });

  test('preflight: scopes, no token store is a consent gap with no missing env', (t) => {
    const { gates } = preflight(t, ['search'], REAL_PROJECT, { vars: GOOGLE_CLIENT });
    assert.match(gates.search.needsInteractive, /Google consent/);
    assert.deepStrictEqual(gates.search.missingEnv, []);
  });

  test('preflight: scopes, a store missing a required scope names it, a sufficient one is clean', (t) => {
    const partial = stageTokenStore({ access_token: 'tok', scopes: ['https://www.googleapis.com/auth/webmasters'], account_email: 'ops@example.test' });
    const narrow = preflight(t, ['search'], REAL_PROJECT, { brandRoot: partial, vars: GOOGLE_CLIENT });
    assert.match(narrow.gates.search.needsInteractive, /siteverification/);

    const full = stageTokenStore({
      access_token: 'tok',
      scopes: ['https://www.googleapis.com/auth/webmasters', 'https://www.googleapis.com/auth/siteverification'],
      account_email: 'ops@example.test',
    });
    assert.deepStrictEqual(preflight(t, ['search'], REAL_PROJECT, { brandRoot: full, vars: GOOGLE_CLIENT }).gates, {});
  });

  test('preflight: a sign-in that grants nothing leaves each Google service missing the scopes it needs, and no other service any', (t) => {
    const missing = {
      cloud: ['firebase', 'cloud-platform', 'cloud-billing', 'userinfo.email'],
      analytics: ['analytics.edit'],
      search: ['webmasters', 'siteverification'],
      advertising: ['adsense.readonly'],
    };
    const brandConfig = { ...REAL_PROJECT, analytics: { providers: { google: { propertyId: '123456' } } }, advertising: { providers: { adsense: { client: 'ca-pub-1' } } } };
    const brandRoot = stageTokenStore({ access_token: 'tok', scopes: [] });

    const { findings } = preflight(t, SERVICE_ORDER, brandConfig, { brandRoot, vars: GOOGLE_CLIENT });

    const found = findings.filter((finding) => finding.missingScopes.length > 0)
      .map(({ service, missingScopes }) => [service, missingScopes.map((scope) => scope.replace('https://www.googleapis.com/auth/', '')).sort()]);
    assert.deepStrictEqual(Object.fromEntries(found), Object.fromEntries(Object.entries(missing).map(([service, scopes]) => [service, scopes.sort()])));
  });

  test('preflight: a box left empty at the sign-in is named by its line, for the one service that needs it', (t) => {
    const brandConfig = { ...REAL_PROJECT, analytics: { providers: { google: { propertyId: '123456' } } }, advertising: { providers: { adsense: { client: 'ca-pub-1' } } } };

    const { gates, log } = preflight(t, ['cloud', 'analytics', 'search', 'advertising'], brandConfig, { brandRoot: stageTokenStore(ADSENSE_LEFT_EMPTY), vars: GOOGLE_CLIENT });

    assert.deepStrictEqual(Object.keys(gates), ['advertising']);
    const said = stripVTControlCharacters(log);
    assert.ok(said.includes(ADSENSE_LINE), said);
    assert.strictEqual(said.split('is missing the permission').length - 1, 1, said);
  });

  test('preflight: readTokenStore, a real store round-trips and a pre-tracking store grants nothing', () => {
    const root = stageTokenStore({ access_token: 'tok', scopes: ['a', 'b'], account_email: 'me@example.test' });
    const store = readTokenStore({ brandRoot: root, companyRoot: null });
    assert.strictEqual(store.exists, true);
    assert.deepStrictEqual(store.scopes, ['a', 'b']);
    assert.strictEqual(store.accountEmail, 'me@example.test');

    const legacyRoot = stageTokenStore({ access_token: 'tok' }); // no scopes array
    assert.deepStrictEqual(readTokenStore({ brandRoot: legacyRoot, companyRoot: null }).scopes, []);

    assert.strictEqual(readTokenStore({ brandRoot: stageTokenStore(null), companyRoot: null }).exists, false);
  });

  test('preflight: with no terminal, the company\'s sign-in is the brand\'s consent, and an access it lacks names the company\'s file', (t) => {
    const { root, companySignIn } = stageCompanyBrand();
    const company = resolveCompany(root);
    const asBrand = () => preflight(t, ['search'], REAL_PROJECT, { brandRoot: root, company, vars: GOOGLE_CLIENT });

    jetpack.write(companySignIn, { access_token: 'tok', scopes: ['https://www.googleapis.com/auth/webmasters', 'https://www.googleapis.com/auth/siteverification'] });
    assert.deepStrictEqual(asBrand().gates, {});

    jetpack.write(companySignIn, { access_token: 'tok', scopes: ['https://www.googleapis.com/auth/webmasters'] });
    const { gates, log } = asBrand();
    assert.match(gates.search.needsInteractive, /siteverification/);
    assert.ok(log.includes(companySignIn), log);
  });

  // ─── runPreflight: verdicts ─────────────────────────────────────────────────
  test('preflight verdicts: non-interactive missing env, skip with missingEnv', (t) => {
    const { gates, log } = preflight(t, ['edge'], {});

    assert.match(log, /Preflight/);
    assert.strictEqual(gates.edge.action, 'skip');
    assert.match(gates.edge.reason, /CLOUDFLARE_TOKEN/);
    assert.match(gates.edge.reason, /^preflight: /);
    assert.deepStrictEqual(gates.edge.missingEnv, ['CLOUDFLARE_TOKEN']);
  });

  test('preflight verdicts: interactive and a pasted key, run (the paste flow fixes it mid-run)', (t) => {
    assert.strictEqual(preflight(t, ['edge'], {}, { isTTY: true }).gates.edge.action, 'run');
  });

  test('preflight verdicts: interactive but a key nobody pastes, still skip (no flow collects it)', (t) => {
    // The Google OAuth client is set up by hand in the Cloud console, never pasted mid-run
    assert.strictEqual(preflight(t, ['search'], REAL_PROJECT, { isTTY: true }).gates.search.action, 'skip');
  });

  test('preflight verdicts: --strict is an error, even interactive', (t) => {
    assert.strictEqual(preflight(t, ['edge'], {}, { isTTY: true, options: { strict: true } }).gates.edge.action, 'error');
  });

  test('preflight verdicts: a consent/scope gap carries the ⚑ pending marker; a missing-secret gap does not', (t) => {
    const { gates } = preflight(t, ['search', 'edge'], REAL_PROJECT, { vars: GOOGLE_CLIENT });

    assert.match(gates.search.needsInteractive, /Google consent/, 'the summary ⚑ section reads this field; without it the skip is a nameless count');
    assert.strictEqual(gates.edge.needsInteractive, undefined, 'a missing secret already rides the 🔑 section; double-listing is noise');

    // A store that exists but lacks the scope is the same pending human step
    const narrowStore = stageTokenStore({ access_token: 'a', refresh_token: 'r', scopes: ['https://www.googleapis.com/auth/firebase'] });
    const narrow = preflight(t, ['search'], REAL_PROJECT, { brandRoot: narrowStore, vars: GOOGLE_CLIENT });
    assert.match(narrow.gates.search.needsInteractive, /webmasters/, 'and it names the scopes to re-consent');
  });

  test('preflight verdicts: nothing missing, no gates and nothing printed', (t) => {
    const { findings, gates, log } = preflight(t, ['edge'], {}, { vars: { CLOUDFLARE_TOKEN: SECRET_VALUE } });
    assert.strictEqual(findings.length, 0);
    assert.deepStrictEqual(gates, {});
    assert.strictEqual(log, '');
  });

  // ─── Walkthrough content ───────────────────────────────────────
  test('preflight walkthrough: what/which/why/fix/rerun', (t) => {
    const { log } = preflight(t, ['edge'], {});

    assert.match(log, /Preflight/);                                            // the consolidated header
    assert.match(log, /edge/);                                                 // which service
    assert.match(log, /reconciles the zone, DNS records/);                     // why it matters
    assert.match(log, /CLOUDFLARE_TOKEN=<value>/);                             // the exact .env line
    assert.match(log, /https:\/\/dash\.cloudflare\.com\/profile\/api-tokens/); // where the value comes from
    assert.ok(log.includes(envSchemaEntry('CLOUDFLARE_TOKEN').hint), log);     // the row's own hint
    assert.match(log, /npm run manage -- --service=edge/);                     // the rerun verb
  });

  test('preflight walkthrough: a present var is not nagged, and env VALUES never appear', (t) => {
    const { log } = preflight(t, ['domain'], { domain: { providers: { namecheap: {} } } }, { vars: { CLOUDFLARE_TOKEN: SECRET_VALUE } });

    assert.match(log, /NAMECHEAP_API_KEY=<value>/);
    assert.ok(!log.includes('CLOUDFLARE_TOKEN=<value>'), 'present vars are not nagged');
    assert.ok(!log.includes(SECRET_VALUE), 'values NEVER print');
  });

  test('preflight walkthrough: a company brand is sent to the COMPANY .env', (t) => {
    const { root, companyEnv } = stageCompanyBrand();
    const company = resolveCompany(root);
    assert.strictEqual(company.id, 'parent-brand', 'the fixture resolves a company');

    const { gates, log } = preflight(t, ['edge'], {}, { brandRoot: root, company });

    // One shape for every service the walkthrough prints: the key belongs in
    // the company file each sub-brand inherits, and the brand file is the
    // override, not the home.
    assert.match(log, /CLOUDFLARE_TOKEN=<value>/);
    assert.ok(log.includes(companyEnv), `the fix line names the company .env: ${log}`);
    assert.match(log, /brand \.env overrides it/);
    assert.ok(gates.edge.reason.includes(companyEnv), `the skip reason says it too: ${gates.edge.reason}`);
  });

  test('preflight walkthrough: the company .env is named even before it exists', (t) => {
    // The file a first-time company brand has yet to create is still the file
    // the key belongs in, so the line names the path rather than falling back.
    const { root, companyEnv } = stageCompanyBrand({ envFile: false });

    const { log } = preflight(t, ['edge'], {}, { brandRoot: root, company: resolveCompany(root) });

    assert.ok(log.includes(companyEnv), `the fix line names the file to create: ${log}`);
  });

  test('preflight walkthrough: a company brand is sent to its OWN .env for a key of its own', (t) => {
    const { root, companyEnv } = stageCompanyBrand();
    const brandConfig = { ...REAL_PROJECT, marketing: { campaigns: { providers: { sendgrid: {} } } }, targets: { backend: { type: 'backend' } } };

    const { gates, log } = preflight(t, ['campaigns'], brandConfig, { brandRoot: root, company: resolveCompany(root) });

    assert.deepStrictEqual(gates.campaigns.missingEnv, ['SENDGRID_API_KEY']);
    assert.match(log, /SENDGRID_API_KEY=<value>/);
    for (const text of [log, gates.campaigns.reason]) {
      assert.match(text, /brand \.env/);
      assert.ok(!text.includes(companyEnv), `a company key would turn the mail on for every brand of it: ${text}`);
    }
  });

  test('preflight walkthrough: a standalone brand keeps the brand .env line', (t) => {
    const root = stageTokenStore(null);

    const { log } = preflight(t, ['edge'], {}, { brandRoot: root, company: resolveCompany(root) });

    assert.match(log, /to the brand \.env/);
    assert.ok(!log.includes('company'), `no company, no company line: ${log}`);
  });

  test('preflight walkthrough: scope gap names the acting identity + both remedies', (t) => {
    const root = stageTokenStore({ access_token: 'tok', scopes: ['https://www.googleapis.com/auth/webmasters'], account_email: 'ops@example.test' });

    const { log } = preflight(t, ['search'], REAL_PROJECT, { brandRoot: root, vars: GOOGLE_CLIENT });

    assert.match(log, /search/);
    assert.match(log, /scope:siteverification/);           // what's missing, short form
    assert.match(log, /ops@example\.test/);                // acting identity
    assert.match(log, /google-tokens\.json/);              // the token store path
    assert.match(log, /re-consent/);                       // remedy 1
    assert.match(log, /delete the token store/);           // remedy 2, the alternative
    assert.ok(!log.includes(SECRET_VALUE));
  });

  // ─── Registry sanity ────────────────────────────────────────────────────────
  test('preflight registry: every REQUIRES key is a real service', () => {
    for (const serviceName of Object.keys(REQUIRES)) {
      assert.ok(SERVICE_ORDER.includes(serviceName), `${serviceName} is not in SERVICE_ORDER`);
    }
  });

  test('runManage: preflight-failing service skips with the walkthrough reason and missingEnv', async () => {
    const root = stageBrand();
    const report = await withStreams(false, () => runManage(root, { service: 'edge' }));

    assert.strictEqual(report.hasErrors, false);
    assert.strictEqual(report.results.edge.status, 'skipped');
    assert.match(report.results.edge.reason, /^preflight: /);
    assert.match(report.results.edge.reason, /CLOUDFLARE_TOKEN/);
    assert.deepStrictEqual(report.results.edge.missingEnv, ['CLOUDFLARE_TOKEN']);
  });

  test('runManage: --strict turns the preflight failure into a hard error', async () => {
    const root = stageBrand();
    const report = await withStreams(false, () => runManage(root, { service: 'edge', strict: true }));

    assert.strictEqual(report.hasErrors, true);
    assert.strictEqual(report.results.edge.status, 'error');
    assert.match(report.results.edge.error, /^preflight: /);
    assert.match(report.results.edge.error, /CLOUDFLARE_TOKEN/);
  });

  test('runManage: a consent-gated preflight skip is NAMED in the ⚑ pending list, with its rerun hint', async (t) => {
    const root = stageBrand({ projectId: 'preflight-live' });

    const lines = captureConsole(t);
    await withStreams(false, () => runManage(root, { service: 'search' }));
    const log = lines.join('\n');

    assert.match(log, /⚑ Skipped, needs an interactive run/,'a consent gap belongs in the pending aggregate, not only in the walkthrough scroll-back');
    assert.match(log, /search\/preflight/, 'the ⚑ line names the service');
    assert.match(log, /npm run manage -- --service=search/);
  });

  test('runManage: with nobody to answer, a box left empty is named before the first service, and the summary lists it and is a warning', async (t) => {
    const root = stageBrand({ projectId: 'preflight-live', adsense: 'ca-pub-0000000000000000' });
    jetpack.write(googleTokenStorePath({ brandRoot: root, companyRoot: null }), ADSENSE_LEFT_EMPTY);
    const lines = captureConsole(t);

    await withStreams(false, () => runManage(root, { service: 'advertising', env: ownEnv(GOOGLE_CLIENT) }));

    const printed = stripVTControlCharacters(lines.join('\n'));
    const [before] = printed.split('[ADVERTISING]');
    assert.ok(before.includes(ADSENSE_LINE), before);
    assert.strictEqual(missingPermissionsSaid(lines).split(ADSENSE_LINE).length - 1, 1, printed);
    assert.match(printed, /⚠ Summary/);
  });

  test('runManage: the cycle continues past preflight skips (absorb, never crash)', async () => {
    const root = stageBrand();
    const report = await withStreams(false, () => runManage(root, {}));

    // edge (and friends) skipped by preflight…
    assert.strictEqual(report.results.edge.status, 'skipped');
    assert.match(report.results.edge.reason, /^preflight: /);
    // …while later services still ran — the loop never stopped
    assert.ok(report.results.testing, 'testing service should still have run');
    assert.ok(report.results.workspace, 'workspace service should still have run');
  });
});
