/**
 * Testing service tests — per-target local checks and live checks against
 * recording fetch/exec fakes (injected via options, the same seam runManage
 * exposes), with the check pipeline, retry loop, and version comparison
 * real. Proves the all-green pass set, retry pins on network errors and
 * non-2xx statuses, the framework-version states (up to date / outdated /
 * unpublished / not installed), the shared-Firebase and no-URL gates,
 * working-tree and GitHub Actions outcomes, the dry-run zero-network
 * guarantee, and the honest error on missing build output.
 */
const { describe, test, expect } = require('@omega.js/devkit/test');
const { join } = require('node:path');
const jetpack = require('fs-jetpack');

// The machine registry is per-machine state: this file's fixtures write into a
// temp home, never the developer's ~/.omega (#677).
require('@omega.js/devkit/test/temp-home');

const { SERVICE_ORDER, OPERATIONS } = require('../src/config.js');
const { compareVersions, installedVersion, parseWorkingTree } = require('../src/services/testing/lib/checks.js');
const {
  HOMEPAGE, GIT_CMD, stageBrand, seedDeployRecord, brandConfig, stageWebTarget, stageBackendTarget, fakeFetch, fakeExec, runService,
} = require('./lib/testing-fixtures.js');

const API_URL = 'https://api.fixture-brand.test/omega/health';
// A brand with no domain of its own: brand.url is its GitHub Pages address
const PAGES_URL = 'https://dreamr-design.github.io/dreamr-web';
const PAGES_REASON = 'brand.url is the hosting provider\'s default address (dreamr-design.github.io): no domain to manage';
const GH_CMD = 'gh run list --repo sandbox-org/fixture-brand-omega --limit 1 --json status,conclusion,name';

describe('testing', () => {
  // ─── Registry / lib units ────────────────────────────────────────────────────
  test('testing: last in SERVICE_ORDER, with the target-checks operation', () => {
    expect(SERVICE_ORDER[SERVICE_ORDER.length - 1]).toBe('testing');
    expect(OPERATIONS.testing).toStrictEqual([{ name: 'target-checks', ensure: true }]);
  });

  test('compareVersions: numeric x.y.z ordering', () => {
    expect(compareVersions('1.2.3', '1.2.3')).toBe(0);
    expect(compareVersions('1.2.3', '1.10.0')).toBe(-1);
    expect(compareVersions('2.0.0', '1.99.99')).toBe(1);
  });

  test('installedVersion: resolves through the node_modules climb, null when absent', () => {
    const root = stageBrand();
    const entry = stageWebTarget(root, { installed: '1.4.2' });

    // From a nested dir inside the target, the climb still finds it
    expect(installedVersion(join(entry.path, 'dist'), '@omega.js/web')).toBe('1.4.2');
    expect(installedVersion(entry.path, 'no-such-package')).toBe(null);
  });

  // ─── Full stack all-green ────────────────────────────────────────────────────
  test('testing: web + backend all green — exact pass set, single npm view per package, one fetch per URL', async () => {
    const root = stageBrand();
    const targets = [
      stageWebTarget(root, { declared: '^1.0.0', installed: '1.0.0' }),
      stageBackendTarget(root, { installed: '5.9.0' }),
    ];
    const fetch = fakeFetch({
      [HOMEPAGE]: { status: 200 },
      [API_URL]: { status: 200, body: { status: 'healthy', backendVersion: '5.9.0' } },
    });
    const exec = fakeExec({
      'npm view @omega.js/web version': '1.0.0\n',
      'npm view @omega.js/backend version': '5.9.0\n',
      [GIT_CMD]: '',
    });

    const report = await runService(brandConfig(), { root, targets, fetch, exec });

    expect(report.status).toBe('success');
    expect(report.output).toStrictEqual({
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
    expect(fetch.calls).toStrictEqual([HOMEPAGE, API_URL]);
    expect(exec.calls).toStrictEqual([
      ['npm view @omega.js/web version', null],
      ['npm view @omega.js/backend version', null],
      [GIT_CMD, root],
    ]);
  });

  // ─── Framework version states ────────────────────────────────────────────────
  test('testing: outdated framework → warned with the version delta', async () => {
    const root = stageBrand();
    const targets = [stageWebTarget(root, { declared: '^1.0.0', installed: '1.0.0' })];
    const fetch = fakeFetch({ [HOMEPAGE]: { status: 200 } });
    const exec = fakeExec({ 'npm view @omega.js/web version': '1.2.0\n', [GIT_CMD]: '' });

    const report = await runService(brandConfig(), { root, targets, fetch, exec });

    expect(report.status).toBe('warned');
    expect(report.output.results.warned).toStrictEqual([
      { name: 'web: @omega.js/web', warning: 'outdated (1.0.0 → 1.2.0)' },
    ]);
  });

  test('testing: unpublished framework (npm view fails) dims out — no warning, no pass entry', async () => {
    const root = stageBrand();
    const targets = [stageWebTarget(root, { declared: '^1.0.0', installed: '1.0.0' })];
    const fetch = fakeFetch({ [HOMEPAGE]: { status: 200 } });
    const exec = fakeExec({
      'npm view @omega.js/web version': new Error('404 Not Found - @omega.js/web'),
      [GIT_CMD]: '',
    });

    const report = await runService(brandConfig(), { root, targets, fetch, exec });

    expect(report.status).toBe('success');
    expect(!report.output.results.passed.includes('web: @omega.js/web')).toBeTruthy();
    expect(report.output.results.warned).toStrictEqual([]);
  });

  test('testing: framework declared via file: but not installed → dim note, npm never consulted', async () => {
    const root = stageBrand();
    const targets = [stageWebTarget(root, { declared: 'file:../../packages/web' })];
    const fetch = fakeFetch({ [HOMEPAGE]: { status: 200 } });
    const exec = fakeExec({ [GIT_CMD]: '' });

    const report = await runService(brandConfig(), { root, targets, fetch, exec });

    expect(report.status).toBe('success');
    expect(exec.calls).toStrictEqual([[GIT_CMD, root]]);
  });

  // ─── Homepage ────────────────────────────────────────────────────────────────
  test('testing: homepage network error on a DEPLOYED brand retries 3× then fails the service', async () => {
    const root = stageBrand();
    seedDeployRecord(root, 'web');
    const targets = [stageWebTarget(root)];
    const fetch = fakeFetch({ [HOMEPAGE]: new Error('getaddrinfo ENOTFOUND fixture-brand.test') });
    const exec = fakeExec({ [GIT_CMD]: '' });

    const report = await runService(brandConfig(), { root, targets, fetch, exec });

    expect(report.status).toBe('error');
    expect(fetch.calls).toStrictEqual([HOMEPAGE, HOMEPAGE, HOMEPAGE]);
    expect(report.output.results.failed).toStrictEqual([
      { name: 'web: homepage', error: `${HOMEPAGE} → getaddrinfo ENOTFOUND fixture-brand.test` },
    ]);
    expect(report.error).toMatch(/web: homepage/);
  });

  test('testing: homepage 500 then 200 — non-2xx retries and recovers', async () => {
    const root = stageBrand();
    const targets = [stageWebTarget(root)];
    const fetch = fakeFetch({ [HOMEPAGE]: [{ status: 500 }, { status: 200 }] });
    const exec = fakeExec({ [GIT_CMD]: '' });

    const report = await runService(brandConfig(), { root, targets, fetch, exec });

    expect(report.status).toBe('success');
    expect(fetch.calls).toStrictEqual([HOMEPAGE, HOMEPAGE]);
    expect(report.output.results.passed.includes('web: homepage')).toBeTruthy();
  });

  // ─── API health ──────────────────────────────────────────────────────────────
  test('testing: shared Firebase project → API health dims out, zero fetches', async () => {
    const root = stageBrand();
    const targets = [stageBackendTarget(root)];
    const fetch = fakeFetch({});
    const exec = fakeExec({ 'npm view @omega.js/backend version': '5.9.0\n', [GIT_CMD]: '' });

    const report = await runService(brandConfig({ cloud: { shared: true }, targets: { backend: { type: 'backend' } } }), { root, targets, fetch, exec });

    expect(report.status).toBe('success');
    expect(fetch.calls).toStrictEqual([]);
  });

  test('testing: a brand on a default Pages host probes its API at the project\'s Cloud Functions address', async () => {
    const root = stageBrand();
    const targets = [stageBackendTarget(root, { installed: '5.9.0' })];
    const healthUrl = 'https://us-central1-dreamr-app.cloudfunctions.net/omega_api/omega/health';
    const fetch = fakeFetch({ [healthUrl]: { status: 200, body: { status: 'healthy', backendVersion: '5.9.0' } } });
    const exec = fakeExec({ 'npm view @omega.js/backend version': '5.9.0\n', [GIT_CMD]: '' });
    const config = brandConfig({
      brand: { id: 'fixture-brand', name: 'Fixture Brand', url: PAGES_URL },
      cloud: { config: { projectId: 'dreamr-app' } },
      targets: { backend: { type: 'backend' } },
    });

    const report = await runService(config, { root, targets, fetch, exec });

    expect(fetch.calls).toStrictEqual([healthUrl]);
    expect(report.output.results.passed).toContain('backend: API health');
  });

  test('testing: a brand on a default Pages host with no project id skips the API health with the one reason, zero fetches', async () => {
    const root = stageBrand();
    const targets = [stageBackendTarget(root, { installed: '5.9.0' })];
    const fetch = fakeFetch({});
    const exec = fakeExec({ 'npm view @omega.js/backend version': '5.9.0\n', [GIT_CMD]: '' });
    const config = brandConfig({
      brand: { id: 'fixture-brand', name: 'Fixture Brand', url: PAGES_URL },
      targets: { backend: { type: 'backend' } },
    });

    // The dimmed checks are the report's console lines, not its result object
    const lines = [];
    const original = console.log;
    console.log = (...args) => { lines.push(args.join(' ')); };
    try {
      await runService(config, { root, targets, fetch, exec });
    } finally {
      console.log = original;
    }

    expect(fetch.calls).toStrictEqual([]);
    expect(lines.some((line) => line.includes(PAGES_REASON)), 'the skip names the default-address reason').toBe(true);
  });

  test('testing: deployed backend older than npm latest → warned', async () => {
    const root = stageBrand();
    const targets = [stageBackendTarget(root, { installed: '5.9.0' })];
    const fetch = fakeFetch({ [API_URL]: { status: 200, body: { backendVersion: '5.0.0' } } });
    const exec = fakeExec({ 'npm view @omega.js/backend version': '5.9.0\n', [GIT_CMD]: '' });

    const report = await runService(brandConfig({ targets: { backend: { type: 'backend' } } }), { root, targets, fetch, exec });

    expect(report.status).toBe('warned');
    expect(report.output.results.warned).toStrictEqual([
      { name: 'backend: deployed backend', warning: 'outdated (5.0.0 → 5.9.0)' },
    ]);
  });

  test('testing: API returning 503 on a DEPLOYED brand retries 3× then fails', async () => {
    const root = stageBrand();
    seedDeployRecord(root, 'backend');
    const targets = [stageBackendTarget(root, { installed: null })];
    const fetch = fakeFetch({ [API_URL]: { status: 503 } });
    const exec = fakeExec({ 'npm view @omega.js/backend version': '5.9.0\n', [GIT_CMD]: '' });

    const report = await runService(brandConfig({ targets: { backend: { type: 'backend' } } }), { root, targets, fetch, exec });

    expect(report.status).toBe('error');
    expect(fetch.calls).toStrictEqual([API_URL, API_URL, API_URL]);
    expect(report.output.results.failed).toStrictEqual([
      { name: 'backend: API health', error: `${API_URL} → 503` },
    ]);
  });

  // ─── Never-deployed vs deployed-but-down (cp196, Ian's call) ─────────────────
  test('testing: never-deployed brand — live misses NUDGE (warned), never error', async () => {
    const root = stageBrand();
    const targets = [stageWebTarget(root), stageBackendTarget(root)];
    const fetch = fakeFetch({
      [HOMEPAGE]: new Error('getaddrinfo ENOTFOUND fixture-brand.test'),
      [API_URL]: new Error('getaddrinfo ENOTFOUND api.fixture-brand.test'),
    });
    const exec = fakeExec({ 'npm view @omega.js/backend version': '5.9.0\n', [GIT_CMD]: '' });

    const report = await runService(brandConfig(), { root, targets, fetch, exec });

    expect(report.status).toBe('warned');
    expect(report.output.results.failed).toStrictEqual([]);
    const nudges = report.output.results.warned.filter((w) => /not deployed yet/.test(w.warning));
    expect(nudges.map((w) => w.name)).toStrictEqual(['web: homepage', 'backend: API health']);
    expect(nudges[0].warning).toMatch(/omega deploy/);
  });

  test('testing: record-less brand with a LIVE site passes and ADOPTS the deploy record', async () => {
    const root = stageBrand();
    const targets = [stageWebTarget(root)];
    const fetch = fakeFetch({ [HOMEPAGE]: { status: 200 } });
    const exec = fakeExec({ [GIT_CMD]: '' });

    const report = await runService(brandConfig(), { root, targets, fetch, exec });

    expect(report.status).toBe('success');
    const records = jetpack.read(join(root, '.omega', 'state.json'), 'json').deploy;
    expect(records.web.adopted, 'live hit on a record-less brand writes the record (fresh clones self-heal)').toBe(true);
  });

  test('testing: no brand.url → homepage and API health warn, zero fetches', async () => {
    const root = stageBrand();
    const targets = [stageWebTarget(root), stageBackendTarget(root)];
    const fetch = fakeFetch({});
    const exec = fakeExec({ 'npm view @omega.js/backend version': '5.9.0\n', [GIT_CMD]: '' });

    const config = brandConfig();
    delete config.brand.url;
    const report = await runService(config, { root, targets, fetch, exec });

    expect(report.status).toBe('warned');
    expect(fetch.calls).toStrictEqual([]);
    expect(report.output.results.warned.map((w) => w.name)).toStrictEqual([
      'web: homepage',
      'backend: API health',
    ]);
  });

  // ─── Repo-level checks ───────────────────────────────────────────────────────
  test('testing: dirty working tree → warned with the file count', async () => {
    const root = stageBrand();
    const targets = [stageWebTarget(root)];
    const fetch = fakeFetch({ [HOMEPAGE]: { status: 200 } });
    const exec = fakeExec({ [GIT_CMD]: ' M src/a.js\n?? notes.txt\n' });

    const report = await runService(brandConfig(), { root, targets, fetch, exec });

    expect(report.status).toBe('warned');
    expect(report.output.results.warned).toStrictEqual([
      { name: 'working tree', warning: '2 uncommitted files' },
    ]);
  });

  test('testing: porcelain paths parse intact — first line keeps its leading status space', () => {
    // cp100 live-run regression: ` M targets/omega-brand/config/omega.json5`
    // displayed as `pps/omega-brand/...` because a whole-stdout trim stripped
    // the first line's leading status column before the fixed-offset slice.
    const files = parseWorkingTree(' M targets/omega-brand/config/omega.json5\n?? notes.txt\nA  src/new.js\n');

    expect(files).toStrictEqual([
      { status: 'M', file: 'targets/omega-brand/config/omega.json5' },
      { status: '??', file: 'notes.txt' },
      { status: 'A', file: 'src/new.js' },
    ]);
  });

  test('testing: not a git repository → working tree check silently absent', async () => {
    const root = stageBrand();
    const targets = [stageWebTarget(root)];
    const fetch = fakeFetch({ [HOMEPAGE]: { status: 200 } });
    const exec = fakeExec({ [GIT_CMD]: new Error('fatal: not a git repository') });

    const report = await runService(brandConfig(), { root, targets, fetch, exec });

    expect(report.status).toBe('success');
    const names = [
      ...report.output.results.passed,
      ...report.output.results.warned.map((w) => w.name),
      ...report.output.results.failed.map((f) => f.name),
    ];
    expect(!names.includes('working tree')).toBeTruthy();
  });

  test('testing: GitHub Actions success, the exact gh command on `<brand.id>-omega`', async () => {
    const root = stageBrand();
    const targets = [stageWebTarget(root)];
    const fetch = fakeFetch({ [HOMEPAGE]: { status: 200 } });
    const exec = fakeExec({
      [GIT_CMD]: '',
      [GH_CMD]: '[{"status":"completed","conclusion":"success","name":"Build"}]',
    });

    const report = await runService(brandConfig({ repo: { provider: 'github', owner: 'sandbox-org' } }), { root, targets, fetch, exec });

    expect(report.status).toBe('success');
    expect(report.output.results.passed.includes('GitHub Actions')).toBeTruthy();
    expect(exec.calls.some(([cmd]) => cmd === GH_CMD)).toBeTruthy();
  });

  test('testing: the run list reads the brand\'s OWN owner, whichever it is (#883)', async () => {
    const root = stageBrand();
    const targets = [stageWebTarget(root)];
    const fetch = fakeFetch({ [HOMEPAGE]: { status: 200 } });
    const cmd = 'gh run list --repo Acme-Org/fixture-brand-omega --limit 1 --json status,conclusion,name';
    const exec = fakeExec({
      [GIT_CMD]: '',
      [cmd]: '[{"status":"completed","conclusion":"success","name":"Build"}]',
    });

    const report = await runService(
      brandConfig({ repo: { provider: 'github', owner: 'Acme-Org' } }),
      { root, targets, fetch, exec },
    );

    expect(report.status).toBe('success');
    expect(exec.calls.some(([c]) => c === cmd)).toBeTruthy();
  });

  test('testing: failed GitHub Actions run → error', async () => {
    const root = stageBrand();
    const targets = [stageWebTarget(root)];
    const fetch = fakeFetch({ [HOMEPAGE]: { status: 200 } });
    const exec = fakeExec({
      [GIT_CMD]: '',
      [GH_CMD]: '[{"status":"completed","conclusion":"failure","name":"Build"}]',
    });

    const report = await runService(brandConfig({ repo: { provider: 'github', owner: 'sandbox-org' } }), { root, targets, fetch, exec });

    expect(report.status).toBe('error');
    expect(report.output.results.failed).toStrictEqual([
      { name: 'GitHub Actions', error: 'Build → failure' },
    ]);
  });

  test('testing: in-progress GitHub Actions run → warned; gh unavailable → dim, still success', async () => {
    const root = stageBrand();
    const targets = [stageWebTarget(root)];

    const inProgress = await runService(brandConfig({ repo: { provider: 'github', owner: 'sandbox-org' } }), {
      root,
      targets,
      fetch: fakeFetch({ [HOMEPAGE]: { status: 200 } }),
      exec: fakeExec({ [GIT_CMD]: '', [GH_CMD]: '[{"status":"in_progress","conclusion":null,"name":"Build"}]' }),
    });
    expect(inProgress.status).toBe('warned');
    expect(inProgress.output.results.warned).toStrictEqual([
      { name: 'GitHub Actions', warning: 'Build → in progress' },
    ]);

    const unavailable = await runService(brandConfig({ repo: { provider: 'github', owner: 'sandbox-org' } }), {
      root,
      targets,
      fetch: fakeFetch({ [HOMEPAGE]: { status: 200 } }),
      exec: fakeExec({ [GIT_CMD]: '', [GH_CMD]: new Error('gh: command not found') }),
    });
    expect(unavailable.status).toBe('success');
  });

  // ─── Dry run / local failures ────────────────────────────────────────────────
  test('testing: dry-run — zero network, local checks still run', async () => {
    const root = stageBrand();
    const targets = [
      stageWebTarget(root, { declared: '^1.0.0', installed: '1.0.0' }),
      stageBackendTarget(root),
    ];
    const fetch = fakeFetch({});
    const exec = fakeExec({ [GIT_CMD]: '' });

    const report = await runService(
      brandConfig({ repo: { provider: 'github', owner: 'sandbox-org' } }),
      { root, targets, fetch, exec, options: { dryRun: true } },
    );

    expect(report.status).toBe('success');
    // No fetches; the only subprocess is the local git status
    expect(fetch.calls).toStrictEqual([]);
    expect(exec.calls).toStrictEqual([[GIT_CMD, root]]);
    expect(report.output.results.passed).toStrictEqual([
      'web: package.json',
      'web: build output',
      'backend: package.json',
      'backend: firebase.json',
      'backend: staged dist/',
      'working tree',
    ]);
  });

  test('testing: missing build output → honest error naming the update service', async () => {
    const root = stageBrand();
    const targets = [stageWebTarget(root, { dist: false })];
    const fetch = fakeFetch({ [HOMEPAGE]: { status: 200 } });
    const exec = fakeExec({ [GIT_CMD]: '' });

    const report = await runService(brandConfig(), { root, targets, fetch, exec });

    expect(report.status).toBe('error');
    expect(report.output.results.failed).toStrictEqual([
      { name: 'web: build output', error: 'dist/index.html missing — run the update service' },
    ]);
  });

  // ─── Recorded reason ────────────────────────────────────────────────────────
  test('testing: the recorded reason carries every warned check\'s name AND its warning', async () => {
    const root = stageBrand();
    const targets = [stageWebTarget(root, { declared: '^1.0.0', installed: '1.0.0' })];
    const fetch = fakeFetch({ [HOMEPAGE]: { status: 200 } });
    const exec = fakeExec({
      'npm view @omega.js/web version': '1.2.0\n',
      [GIT_CMD]: ' M src/a.js\n?? notes.txt\n',
    });

    const report = await runService(brandConfig(), { root, targets, fetch, exec });

    expect(report.status).toBe('warned');
    expect(report.warned).toStrictEqual([
      {
        operation: 'target-checks',
        reason: 'web: @omega.js/web: outdated (1.0.0 → 1.2.0); working tree: 2 uncommitted files',
      },
    ]);
  });
});
