/**
 * Testing service tests: the per-target local checks and the live ones, asked
 * over real HTTP of a server on this machine (live-site.js), their waits between
 * tries real too. Only `exec` is recorded, since npm and gh reach the network.
 * Holds the all-green pass set, the retries, the framework-version states, the
 * gates, the working tree and GitHub Actions outcomes, and a dry run that asks nobody.
 */
const assert = require('node:assert/strict');
const { describe, test, captureConsole, freePort, ownEnv } = require('@omega.js/devkit/test');
const { join } = require('node:path');
const jetpack = require('fs-jetpack');

// The machine registry is per-machine state: this file's fixtures write into a
// temp home, never the developer's ~/.omega.
require('../../lib/machine-floor.js');

const { SERVICE_ORDER, OPERATIONS } = require('../../../src/config.js');
const { compareVersions, installedVersion, parseWorkingTree } = require('../../../src/services/testing/lib/checks.js');
const {
  HOMEPAGE, GIT_CMD, stageBrand, seedDeployRecord, brandConfig: ownBrand, stageWebTarget, stageBackendTarget, fakeExec, runService,
} = require('../../lib/testing-fixtures.js');
const { DOMAIN, ZONE, fakeApi, cloudflareFetch } = require('../../lib/edge-fixture.js');
const { apiRecord, turnedAway } = require('../../lib/edge-walk.js');
const { liveSite, throughCloudflare, HANG_UP } = require('../../lib/live-site.js');

// A brand with its DNS elsewhere has no edge key, so its live backend is asked for its health alone
const EDGE_OFF = { providers: { cloudflare: { enabled: false } } };
const brandConfig = (overrides) => ownBrand({ edge: EDGE_OFF, ...overrides });
const VISITOR_CHECK = 'backend: visitor addresses';

const API_URL = 'https://api.fixture-brand.test/omega/health';
// A brand with no domain of its own: brand.url is its GitHub Pages address
const PAGES_URL = 'https://dreamr-design.github.io/dreamr-web';
const PAGES_REASON = 'brand.url is the hosting provider\'s default address (dreamr-design.github.io): no domain to manage';
const GH_CMD = 'gh run list --repo sandbox-org/fixture-brand-omega --limit 1 --json status,conclusion,name';

describe('testing', () => {
  // ─── Registry / lib units ────────────────────────────────────────────────────
  test('testing: last in SERVICE_ORDER, with the target-checks operation', () => {
    assert.strictEqual(SERVICE_ORDER[SERVICE_ORDER.length - 1], 'testing');
    assert.deepStrictEqual(OPERATIONS.testing, [{ name: 'target-checks', ensure: true }]);
  });

  test('compareVersions: numeric x.y.z ordering', () => {
    assert.strictEqual(compareVersions('1.2.3', '1.2.3'), 0);
    assert.strictEqual(compareVersions('1.2.3', '1.10.0'), -1);
    assert.strictEqual(compareVersions('2.0.0', '1.99.99'), 1);
  });

  test('installedVersion: resolves through the node_modules climb, null when absent', () => {
    const root = stageBrand();
    const entry = stageWebTarget(root, { installed: '1.4.2' });

    // From a nested dir inside the target, the climb still finds it
    assert.strictEqual(installedVersion(join(entry.path, 'dist'), '@omega.js/web'), '1.4.2');
    assert.strictEqual(installedVersion(entry.path, 'no-such-package'), null);
  });

  // ─── Full stack all-green ────────────────────────────────────────────────────
  test('testing: web + backend all green — exact pass set, single npm view per package, one fetch per URL', async (t) => {
    const root = stageBrand();
    const targets = [
      stageWebTarget(root, { declared: '^1.0.0', installed: '1.0.0' }),
      stageBackendTarget(root, { installed: '5.9.0' }),
    ];
    const fetch = await liveSite(t, {
      [HOMEPAGE]: 200,
      [API_URL]: { status: 200, body: { status: 'healthy', backendVersion: '5.9.0' } },
    });
    const exec = fakeExec({
      'npm view @omega.js/web version': '1.0.0\n',
      'npm view @omega.js/backend version': '5.9.0\n',
      [GIT_CMD]: '',
    });

    const report = await runService(brandConfig(), { root, targets, fetch, exec });

    assert.strictEqual(report.status, 'success');
    assert.deepStrictEqual(report.output, {
      results: {
        passed: [
          'web: package.json',
          'web: build output',
          'web: @omega.js/web',
          'web: homepage',
          'backend: package.json',
          'backend: firebase.json',
          'backend: staged dist/',
          'backend: @omega.js/backend',
          'backend: API health',
          'backend: deployed backend',
          'working tree',
        ],
        warned: [],
        failed: [],
      },
      counts: { passed: 11, warned: 0, failed: 0 },
    });

    // One fetch per URL, one npm view per package (deployed check hits the
    // cache), git scoped to the brand root
    assert.deepStrictEqual(fetch.calls, [HOMEPAGE, API_URL]);
    assert.deepStrictEqual(exec.calls, [
      ['npm view @omega.js/web version', null],
      ['npm view @omega.js/backend version', null],
      [GIT_CMD, root],
    ]);
  });

  // ─── Framework version states ────────────────────────────────────────────────
  test('testing: outdated framework → warned with the version delta', async (t) => {
    const root = stageBrand();
    const targets = [stageWebTarget(root, { declared: '^1.0.0', installed: '1.0.0' })];
    const fetch = await liveSite(t, { [HOMEPAGE]: 200 });
    const exec = fakeExec({ 'npm view @omega.js/web version': '1.2.0\n', [GIT_CMD]: '' });

    const report = await runService(brandConfig(), { root, targets, fetch, exec });

    assert.strictEqual(report.status, 'warned');
    assert.deepStrictEqual(report.output.results.warned, [
      { name: 'web: @omega.js/web', warning: 'outdated (1.0.0 → 1.2.0)' },
    ]);
  });

  test('testing: unpublished framework (npm view fails) dims out — no warning, no pass entry', async (t) => {
    const root = stageBrand();
    const targets = [stageWebTarget(root, { declared: '^1.0.0', installed: '1.0.0' })];
    const fetch = await liveSite(t, { [HOMEPAGE]: 200 });
    const exec = fakeExec({
      'npm view @omega.js/web version': new Error('404 Not Found - @omega.js/web'),
      [GIT_CMD]: '',
    });

    const report = await runService(brandConfig(), { root, targets, fetch, exec });

    assert.strictEqual(report.status, 'success');
    assert.ok(!report.output.results.passed.includes('web: @omega.js/web'));
    assert.deepStrictEqual(report.output.results.warned, []);
  });

  test('testing: framework declared via file: but not installed → dim note, npm never consulted', async (t) => {
    const root = stageBrand();
    const targets = [stageWebTarget(root, { declared: 'file:../../packages/web' })];
    const fetch = await liveSite(t, { [HOMEPAGE]: 200 });
    const exec = fakeExec({ [GIT_CMD]: '' });

    const report = await runService(brandConfig(), { root, targets, fetch, exec });

    assert.strictEqual(report.status, 'success');
    assert.deepStrictEqual(exec.calls, [[GIT_CMD, root]]);
  });

  // ─── Homepage ────────────────────────────────────────────────────────────────
  test('testing: homepage network error on a DEPLOYED brand retries 3× then fails the service', async (t) => {
    const root = stageBrand();
    seedDeployRecord(root, 'web');
    const targets = [stageWebTarget(root)];
    const fetch = await liveSite(t, { [HOMEPAGE]: HANG_UP });
    const exec = fakeExec({ [GIT_CMD]: '' });

    const report = await runService(brandConfig(), { root, targets, fetch, exec });

    assert.strictEqual(report.status, 'error');
    assert.deepStrictEqual(fetch.calls, [HOMEPAGE, HOMEPAGE, HOMEPAGE]);
    assert.deepStrictEqual(report.output.results.failed, [
      { name: 'web: homepage', error: `${HOMEPAGE} → other side closed` },
    ]);
    assert.match(report.error, /web: homepage/);
  });

  test('testing: a name with two addresses that both refuse still says why', async () => {
    const root = stageBrand();
    seedDeployRecord(root, 'web');
    const targets = [stageWebTarget(root)];
    const closed = `http://localhost:${await freePort()}`;

    const report = await runService(brandConfig(), { root, targets, fetch: () => fetch(closed), exec: fakeExec({ [GIT_CMD]: '' }) });

    // A computer that gives localhost one address says "connect ECONNREFUSED <address>"
    assert.deepStrictEqual(report.output.results.failed.map(({ error }) => error.replace(/ → .*ECONNREFUSED.*$/, ' → refused')), [`${HOMEPAGE} → refused`]);
  });

  test('testing: homepage 500 then 200 — non-2xx retries and recovers', async (t) => {
    const root = stageBrand();
    const targets = [stageWebTarget(root)];
    const fetch = await liveSite(t, { [HOMEPAGE]: [500, 200] });
    const exec = fakeExec({ [GIT_CMD]: '' });

    const report = await runService(brandConfig(), { root, targets, fetch, exec });

    assert.strictEqual(report.status, 'success');
    assert.deepStrictEqual(fetch.calls, [HOMEPAGE, HOMEPAGE]);
    assert.ok(report.output.results.passed.includes('web: homepage'));
  });

  // ─── API health ──────────────────────────────────────────────────────────────
  test('testing: shared Firebase project → API health dims out, zero fetches', async (t) => {
    const root = stageBrand();
    const targets = [stageBackendTarget(root)];
    const fetch = await liveSite(t, {});
    const exec = fakeExec({ 'npm view @omega.js/backend version': '5.9.0\n', [GIT_CMD]: '' });

    const report = await runService(brandConfig({ cloud: { shared: true }, targets: { backend: { type: 'backend' } } }), { root, targets, fetch, exec });

    assert.strictEqual(report.status, 'success');
    assert.deepStrictEqual(fetch.calls, []);
  });

  test('testing: a brand on a default Pages host probes its API at the project\'s Cloud Functions address', async (t) => {
    const root = stageBrand();
    const targets = [stageBackendTarget(root, { installed: '5.9.0' })];
    const healthUrl = 'https://us-central1-dreamr-app.cloudfunctions.net/omega_api/omega/health';
    const fetch = await liveSite(t, { [healthUrl]: { status: 200, body: { status: 'healthy', backendVersion: '5.9.0' } } });
    const exec = fakeExec({ 'npm view @omega.js/backend version': '5.9.0\n', [GIT_CMD]: '' });
    const config = brandConfig({
      brand: { id: 'fixture-brand', name: 'Fixture Brand', url: PAGES_URL },
      cloud: { config: { projectId: 'dreamr-app' } },
      targets: { backend: { type: 'backend' } },
    });

    const report = await runService(config, { root, targets, fetch, exec });

    assert.deepStrictEqual(fetch.calls, [healthUrl]);
    assert.ok(report.output.results.passed.includes('backend: API health'));
  });

  test('testing: a brand on a default Pages host with no project id skips the API health with the one reason, zero fetches', async (t) => {
    const root = stageBrand();
    const targets = [stageBackendTarget(root, { installed: '5.9.0' })];
    const fetch = await liveSite(t, {});
    const exec = fakeExec({ 'npm view @omega.js/backend version': '5.9.0\n', [GIT_CMD]: '' });
    const config = brandConfig({
      brand: { id: 'fixture-brand', name: 'Fixture Brand', url: PAGES_URL },
      targets: { backend: { type: 'backend' } },
    });

    // The dimmed checks are the report's console lines, not its result object
    const lines = captureConsole(t);
    await runService(config, { root, targets, fetch, exec });

    assert.deepStrictEqual(fetch.calls, []);
    assert.strictEqual(lines.some((line) => line.includes(PAGES_REASON)), true, 'the skip names the default-address reason');
  });

  test('testing: deployed backend older than npm latest → warned', async (t) => {
    const root = stageBrand();
    const targets = [stageBackendTarget(root, { installed: '5.9.0' })];
    const fetch = await liveSite(t, { [API_URL]: { status: 200, body: { backendVersion: '5.0.0' } } });
    const exec = fakeExec({ 'npm view @omega.js/backend version': '5.9.0\n', [GIT_CMD]: '' });

    const report = await runService(brandConfig({ targets: { backend: { type: 'backend' } } }), { root, targets, fetch, exec });

    assert.strictEqual(report.status, 'warned');
    assert.deepStrictEqual(report.output.results.warned, [
      { name: 'backend: deployed backend', warning: 'outdated (5.0.0 → 5.9.0)' },
    ]);
  });

  test('testing: API returning 503 on a DEPLOYED brand retries 3× then fails', async (t) => {
    const root = stageBrand();
    seedDeployRecord(root, 'backend');
    const targets = [stageBackendTarget(root, { installed: null })];
    const fetch = await liveSite(t, { [API_URL]: 503 });
    const exec = fakeExec({ 'npm view @omega.js/backend version': '5.9.0\n', [GIT_CMD]: '' });

    const report = await runService(brandConfig({ targets: { backend: { type: 'backend' } } }), { root, targets, fetch, exec });

    assert.strictEqual(report.status, 'error');
    assert.deepStrictEqual(fetch.calls, [API_URL, API_URL, API_URL]);
    assert.deepStrictEqual(report.output.results.failed, [
      { name: 'backend: API health', error: `${API_URL} → 503` },
    ]);
  });

  /**
   * What the API health check fails with on a brand that can have an edge key.
   * @param {import('node:test').TestContext} t - The case
   * @param {string} body - The words its API answers under a 403
   * @param {{ proxied?: boolean, recorded?: string[] }} [brand] - Whether the answer comes through Cloudflare, and
   *   the targets this computer has a deploy record of
   * @returns {Promise<string>}
   */
  async function healthFailure(t, body, { proxied = true, recorded = [] } = {}) {
    const root = stageBrand();
    seedDeployRecord(root, ...recorded);
    const site = await liveSite(t, { [API_URL]: { status: 403, body } });
    const exec = fakeExec({ 'npm view @omega.js/backend version': '5.9.0\n', [GIT_CMD]: '' });

    const report = await runService(
      ownBrand({ cloud: { config: { projectId: 'fixture-live' } }, targets: { backend: { type: 'backend' } } }),
      { root, targets: [stageBackendTarget(root)], fetch: proxied ? throughCloudflare(site) : site, exec },
    );

    const { failed } = report.output.results;
    assert.deepStrictEqual([report.status, failed.map(({ name }) => name)], ['error', ['backend: API health']]);

    return failed[0].error;
  }

  // The backend's own words show that it is live, on a computer with no record of a deploy too
  const { body: TURNED_AWAY } = turnedAway(`api.${DOMAIN}`);

  test('testing: a live backend that turns away what comes through Cloudflare → API health fails, blaming the key', async (t) => {
    assert.strictEqual(
      await healthFailure(t, TURNED_AWAY),
      'the API turns everybody away, since Cloudflare does not send the key of the live backend: run npx omega manage, then npx omega deploy',
    );
  });

  test('testing: a live backend that turns away what never came through Cloudflare → API health fails, naming the DNS record and what to do', async (t) => {
    const error = await healthFailure(t, TURNED_AWAY, { proxied: false });

    assert.ok(error.includes(`the DNS record of api.${DOMAIN} is not behind Cloudflare`), error);
    assert.match(error, /npx omega/);
    assert.ok(!error.includes('does not send the key'), error);
  });

  test('testing: a 403 of somebody else\'s on a DEPLOYED brand → API health fails with the status', async (t) => {
    assert.strictEqual(await healthFailure(t, 'error code: 1020', { recorded: ['backend'] }), `${API_URL} → 403`);
  });

  // ─── The key of the brand's zone ─────────────────────────────────────────────

  /**
   * What the service said of a brand's visitor addresses: the checks of that name, and each line.
   * @param {import('node:test').TestContext} t - The case
   * @param {string} edgeKey - What its live backend tells an admin
   * @param {{ config?: object, proxied?: boolean }} [brand] - More config, and whether its API's DNS record is behind Cloudflare
   */
  async function visitorAddresses(t, edgeKey, { config = {}, proxied = true } = {}) {
    const root = stageBrand();
    const env = ownEnv({ OMEGA_ADMIN_KEY: 'made-up-admin-key', CLOUDFLARE_TOKEN: 'cfut_made-up' });
    const answer = ({ headers }) => ({
      status: 200,
      body: { status: 'healthy', backendVersion: '5.9.0', ...(headers['omega-admin-key'] === env.OMEGA_ADMIN_KEY && { edgeKey }) },
    });
    const site = await liveSite(t, { [API_URL]: answer });
    // Whether a host is behind Cloudflare shows in two places: the headers it puts on each answer, and its own list of records
    const fetch = proxied ? throughCloudflare(site) : site;
    const cloudflare = fakeApi({ responses: { 'GET /zones': [ZONE], [`GET /zones?name=${DOMAIN}`]: [ZONE], 'GET /zones/zone-1/dns_records': [apiRecord(DOMAIN, proxied)] } });
    // The Cloudflare client calls the global fetch, which has no seam
    t.mock.method(globalThis, 'fetch', cloudflareFetch(cloudflare));
    const exec = fakeExec({ 'npm view @omega.js/backend version': '5.9.0\n', [GIT_CMD]: '' });
    const lines = captureConsole(t);

    const report = await runService(
      ownBrand({ cloud: { config: { projectId: 'fixture-live' } }, targets: { backend: { type: 'backend' } }, ...config }),
      { root, targets: [stageBackendTarget(root)], fetch, exec, options: { env } },
    );
    const { passed, warned, failed } = report.output.results;

    return {
      status: report.status,
      passed: passed.filter((name) => name === VISITOR_CHECK),
      warned: warned.filter(({ name }) => name === VISITOR_CHECK),
      failed,
      lines: lines.filter((line) => line.includes('visitor addresses')),
    };
  }

  test('testing: the live backend\'s key and the zone\'s are one → visitor addresses passes', async (t) => {
    const { status, passed, warned, failed } = await visitorAddresses(t, 'valid');

    assert.deepStrictEqual({ status, passed, warned, failed }, { status: 'success', passed: [VISITOR_CHECK], warned: [], failed: [] });
  });

  for (const [edgeKey, warning] of [
    ['none', 'the live backend has no key: run npx omega manage, then npx omega deploy'],
    ['missing', 'the key at Cloudflare and the one of the live backend differ: run npx omega manage, then npx omega deploy'],
  ]) {
    test(`testing: a live backend that answers "${edgeKey}" → visitor addresses warns with what to run`, async (t) => {
      const { status, passed, warned, failed } = await visitorAddresses(t, edgeKey);

      assert.deepStrictEqual({ status, passed, warned, failed }, { status: 'warned', passed: [], warned: [{ name: VISITOR_CHECK, warning }], failed: [] });
    });
  }

  test('testing: a brand whose edge service is off has no key, so nothing is said of visitor addresses', async (t) => {
    const { status, passed, warned, lines } = await visitorAddresses(t, 'none', { config: { edge: EDGE_OFF } });

    assert.deepStrictEqual({ status, passed, warned, lines }, { status: 'success', passed: [], warned: [], lines: [] });
  });

  for (const [edgeKey, holds] of [['missing', 'a key that does not fit'], ['none', 'no key']]) {
    test(`testing: a live backend with ${holds} whose API is DNS alone → visitor addresses is a note that names the DNS record`, async (t) => {
      const { status, passed, warned, lines } = await visitorAddresses(t, edgeKey, { proxied: false });

      assert.deepStrictEqual({ status, passed, warned }, { status: 'success', passed: [], warned: [] });
      assert.strictEqual(lines.length, 1, lines.join('\n'));
      assert.ok(lines[0].includes(`the DNS record of api.${DOMAIN} is not behind Cloudflare`), lines[0]);
    });
  }

  // ─── Never-deployed vs deployed-but-down ─────────────────
  test('testing: never-deployed brand — live misses NUDGE (warned), never error', async (t) => {
    const root = stageBrand();
    const targets = [stageWebTarget(root), stageBackendTarget(root)];
    const fetch = await liveSite(t, { [HOMEPAGE]: HANG_UP, [API_URL]: HANG_UP });
    const exec = fakeExec({ 'npm view @omega.js/backend version': '5.9.0\n', [GIT_CMD]: '' });

    const report = await runService(brandConfig(), { root, targets, fetch, exec });

    assert.strictEqual(report.status, 'warned');
    assert.deepStrictEqual(report.output.results.failed, []);
    const nudges = report.output.results.warned.filter((w) => /not deployed yet/.test(w.warning));
    assert.deepStrictEqual(nudges.map((w) => w.name), ['web: homepage', 'backend: API health']);
    assert.match(nudges[0].warning, /omega deploy/);
  });

  test('testing: record-less brand with a LIVE site passes and ADOPTS the deploy record', async (t) => {
    const root = stageBrand();
    const targets = [stageWebTarget(root)];
    const fetch = await liveSite(t, { [HOMEPAGE]: 200 });
    const exec = fakeExec({ [GIT_CMD]: '' });

    const report = await runService(brandConfig(), { root, targets, fetch, exec });

    assert.strictEqual(report.status, 'success');
    const records = jetpack.read(join(root, '.omega', 'state.json'), 'json').deploy;
    assert.strictEqual(records.web.adopted, true, 'live hit on a record-less brand writes the record (fresh clones self-heal)');
  });

  test('testing: no brand.url → homepage and API health warn, zero fetches', async (t) => {
    const root = stageBrand();
    const targets = [stageWebTarget(root), stageBackendTarget(root)];
    const fetch = await liveSite(t, {});
    const exec = fakeExec({ 'npm view @omega.js/backend version': '5.9.0\n', [GIT_CMD]: '' });

    const config = brandConfig();
    delete config.brand.url;
    const report = await runService(config, { root, targets, fetch, exec });

    assert.strictEqual(report.status, 'warned');
    assert.deepStrictEqual(fetch.calls, []);
    assert.deepStrictEqual(report.output.results.warned.map((w) => w.name), [
      'web: homepage',
      'backend: API health',
    ]);
  });

  // ─── Repo-level checks ───────────────────────────────────────────────────────
  test('testing: dirty working tree → warned with the file count', async (t) => {
    const root = stageBrand();
    const targets = [stageWebTarget(root)];
    const fetch = await liveSite(t, { [HOMEPAGE]: 200 });
    const exec = fakeExec({ [GIT_CMD]: ' M src/a.js\n?? notes.txt\n' });

    const report = await runService(brandConfig(), { root, targets, fetch, exec });

    assert.strictEqual(report.status, 'warned');
    assert.deepStrictEqual(report.output.results.warned, [
      { name: 'working tree', warning: '2 uncommitted files' },
    ]);
  });

  test('testing: porcelain paths parse intact — first line keeps its leading status space', () => {
    // A whole-stdout trim would strip the first line's leading status column,
    // and the fixed-offset slice would then cut into the path.
    const files = parseWorkingTree(' M targets/omega-brand/config/omega.json5\n?? notes.txt\nA  src/new.js\n');

    assert.deepStrictEqual(files, [
      { status: 'M', file: 'targets/omega-brand/config/omega.json5' },
      { status: '??', file: 'notes.txt' },
      { status: 'A', file: 'src/new.js' },
    ]);
  });

  test('testing: not a git repository → working tree check silently absent', async (t) => {
    const root = stageBrand();
    const targets = [stageWebTarget(root)];
    const fetch = await liveSite(t, { [HOMEPAGE]: 200 });
    const exec = fakeExec({ [GIT_CMD]: new Error('fatal: not a git repository') });

    const report = await runService(brandConfig(), { root, targets, fetch, exec });

    assert.strictEqual(report.status, 'success');
    const names = [
      ...report.output.results.passed,
      ...report.output.results.warned.map((w) => w.name),
      ...report.output.results.failed.map((f) => f.name),
    ];
    assert.ok(!names.includes('working tree'));
  });

  test('testing: GitHub Actions success, the exact gh command on `<brand.id>-omega`', async (t) => {
    const root = stageBrand();
    const targets = [stageWebTarget(root)];
    const fetch = await liveSite(t, { [HOMEPAGE]: 200 });
    const exec = fakeExec({
      [GIT_CMD]: '',
      [GH_CMD]: '[{"status":"completed","conclusion":"success","name":"Build"}]',
    });

    const report = await runService(brandConfig({ repo: { provider: 'github', owner: 'sandbox-org' } }), { root, targets, fetch, exec });

    assert.strictEqual(report.status, 'success');
    assert.ok(report.output.results.passed.includes('GitHub Actions'));
    assert.ok(exec.calls.some(([cmd]) => cmd === GH_CMD));
  });

  test('testing: the run list reads the brand\'s OWN owner, whichever it is', async (t) => {
    const root = stageBrand();
    const targets = [stageWebTarget(root)];
    const fetch = await liveSite(t, { [HOMEPAGE]: 200 });
    const cmd = 'gh run list --repo Acme-Org/fixture-brand-omega --limit 1 --json status,conclusion,name';
    const exec = fakeExec({
      [GIT_CMD]: '',
      [cmd]: '[{"status":"completed","conclusion":"success","name":"Build"}]',
    });

    const report = await runService(
      brandConfig({ repo: { provider: 'github', owner: 'Acme-Org' } }),
      { root, targets, fetch, exec },
    );

    assert.strictEqual(report.status, 'success');
    assert.ok(exec.calls.some(([c]) => c === cmd));
  });

  test('testing: failed GitHub Actions run → error', async (t) => {
    const root = stageBrand();
    const targets = [stageWebTarget(root)];
    const fetch = await liveSite(t, { [HOMEPAGE]: 200 });
    const exec = fakeExec({
      [GIT_CMD]: '',
      [GH_CMD]: '[{"status":"completed","conclusion":"failure","name":"Build"}]',
    });

    const report = await runService(brandConfig({ repo: { provider: 'github', owner: 'sandbox-org' } }), { root, targets, fetch, exec });

    assert.strictEqual(report.status, 'error');
    assert.deepStrictEqual(report.output.results.failed, [
      { name: 'GitHub Actions', error: 'Build → failure' },
    ]);
  });

  test('testing: in-progress GitHub Actions run → warned; gh unavailable → dim, still success', async (t) => {
    const root = stageBrand();
    const targets = [stageWebTarget(root)];

    const inProgress = await runService(brandConfig({ repo: { provider: 'github', owner: 'sandbox-org' } }), {
      root,
      targets,
      fetch: await liveSite(t, { [HOMEPAGE]: 200 }),
      exec: fakeExec({ [GIT_CMD]: '', [GH_CMD]: '[{"status":"in_progress","conclusion":null,"name":"Build"}]' }),
    });
    assert.strictEqual(inProgress.status, 'warned');
    assert.deepStrictEqual(inProgress.output.results.warned, [
      { name: 'GitHub Actions', warning: 'Build → in progress' },
    ]);

    const unavailable = await runService(brandConfig({ repo: { provider: 'github', owner: 'sandbox-org' } }), {
      root,
      targets,
      fetch: await liveSite(t, { [HOMEPAGE]: 200 }),
      exec: fakeExec({ [GIT_CMD]: '', [GH_CMD]: new Error('gh: command not found') }),
    });
    assert.strictEqual(unavailable.status, 'success');
  });

  // ─── Dry run / local failures ────────────────────────────────────────────────
  test('testing: dry-run — zero network, local checks still run', async (t) => {
    const root = stageBrand();
    const targets = [
      stageWebTarget(root, { declared: '^1.0.0', installed: '1.0.0' }),
      stageBackendTarget(root),
    ];
    const fetch = await liveSite(t, {});
    const exec = fakeExec({ [GIT_CMD]: '' });

    const report = await runService(
      brandConfig({ repo: { provider: 'github', owner: 'sandbox-org' } }),
      { root, targets, fetch, exec, options: { dryRun: true } },
    );

    assert.strictEqual(report.status, 'success');
    // No fetches; the only subprocess is the local git status
    assert.deepStrictEqual(fetch.calls, []);
    assert.deepStrictEqual(exec.calls, [[GIT_CMD, root]]);
    assert.deepStrictEqual(report.output.results.passed, [
      'web: package.json',
      'web: build output',
      'backend: package.json',
      'backend: firebase.json',
      'backend: staged dist/',
      'working tree',
    ]);
  });

  test('testing: missing build output → honest error naming the update service', async (t) => {
    const root = stageBrand();
    const targets = [stageWebTarget(root, { dist: false })];
    const fetch = await liveSite(t, { [HOMEPAGE]: 200 });
    const exec = fakeExec({ [GIT_CMD]: '' });

    const report = await runService(brandConfig(), { root, targets, fetch, exec });

    assert.strictEqual(report.status, 'error');
    assert.deepStrictEqual(report.output.results.failed, [
      { name: 'web: build output', error: 'dist/index.html missing: run the update service' },
    ]);
  });

  // ─── Recorded reason ────────────────────────────────────────────────────────
  test('testing: the recorded reason carries every warned check\'s name AND its warning', async (t) => {
    const root = stageBrand();
    const targets = [stageWebTarget(root, { declared: '^1.0.0', installed: '1.0.0' })];
    const fetch = await liveSite(t, { [HOMEPAGE]: 200 });
    const exec = fakeExec({
      'npm view @omega.js/web version': '1.2.0\n',
      [GIT_CMD]: ' M src/a.js\n?? notes.txt\n',
    });

    const report = await runService(brandConfig(), { root, targets, fetch, exec });

    assert.strictEqual(report.status, 'warned');
    assert.deepStrictEqual(report.warned, [
      {
        operation: 'target-checks',
        reason: 'web: @omega.js/web: outdated (1.0.0 → 1.2.0); working tree: 2 uncommitted files',
      },
    ]);
  });
});
