/**
 * Server service tests: the brands operation against a real Firestore emulator,
 * each case in a project of its own. Holds the skips, the no-op on an entry that
 * matches (whatever its key order), the whitelist (only brand/repo/sponsorships
 * cross, an absent section omitted), the full replace on drift, which drops a
 * stale key, what a refused write does, and a dry run that writes nothing.
 *
 * The emulator cases fail without the firebase CLI or a JVM.
 */
const assert = require('node:assert/strict');
const { describe, test, before, after, mkTmp, ownEnv, needs, captureConsole } = require('@omega.js/devkit/test');

const { SERVICE_ORDER, OPERATIONS, DEFAULTS } = require('../../../src/config.js');
const service = require('../../../src/services/server/index.js');
const { ended, assertRefusedAlone, unsaid } = require('../../lib/changes.js');
const { startProjects, DENIED } = require('../../lib/emulator-projects.js');

const BRAND = { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' };
const REPO = { provider: 'github', owner: 'fixture-org' };
const SPONSORSHIPS = {
  acceptable: ['tech', 'marketing'],
  unacceptable: ['spam'],
  prices: { 'guest-post': 70, 'link-insertion': 50 },
};
const DOC_PATH = `brands/${BRAND.id}`;
// No handler touches disk, so every case shares the one empty root
const BRAND_ROOT = mkTmp('omega-server-');

// ─── Fixtures ────────────────────────────────────────────────────────────────

function brandConfig({ server = {}, sponsorships = SPONSORSHIPS } = {}) {
  const config = {
    brand: structuredClone(BRAND),
    repo: structuredClone(REPO),
    server: server === false ? false : { ...structuredClone(DEFAULTS.server), ...server },
    targets: { web: { type: 'web' }, backend: { type: 'backend' } },
    // Non-whitelisted sections, which must never reach the registry
    payment: { products: [{ id: 'premium' }] },
    analytics: { providers: { google: { id: 'G-FIXTURE' } } },
  };
  if (sponsorships !== null) {
    config.sponsorships = structuredClone(sponsorships);
  }
  return config;
}

/** The exact document the registry should hold for the default fixture. */
function desiredDoc() {
  return { brand: structuredClone(BRAND), repo: structuredClone(REPO), sponsorships: structuredClone(SPONSORSHIPS) };
}

/** One run of the service, its operator credential naming the case's `project` (none: no credential). */
function runService(config, { project, options = {} } = {}) {
  return service.run({
    brandId: BRAND.id,
    brandRoot: BRAND_ROOT,
    brandConfig: config,
    brand: { id: BRAND.id, config, enabledTargets: Object.keys(config.targets || {}), targets: [] },
    targets: [],
    operations: OPERATIONS.server,
    options: { env: ownEnv({ SERVER_SERVICE_ACCOUNT: project?.keyFile }), ...options },
    serviceData: {},
  });
}

describe('server', () => {
  // ─── Registry / defaults pins ────────────────────────────────────────────────
  test('server: registered after email with the brands operation', () => {
    assert.strictEqual(SERVICE_ORDER[SERVICE_ORDER.indexOf('email') + 1], 'server');
    assert.deepStrictEqual(OPERATIONS.server.map((o) => o.name), ['brands']);
  });

  test('server: defaults are enabled-only (project comes from the service account)', () => {
    assert.deepStrictEqual(DEFAULTS.server, { enabled: true });
  });

  // ─── Setup / skip semantics ──────────────────────────────────────────────────
  test('server: server.enabled = false skips the service', async () => {
    const result = await runService(brandConfig({ server: { enabled: false } }));
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /server\.enabled/);
  });

  test('server: scalar server: false skips the service', async () => {
    const result = await runService(brandConfig({ server: false }));
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /server\.enabled/);
  });

  test('server: skips without SERVER_SERVICE_ACCOUNT in .env', async () => {
    const result = await runService(brandConfig());
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /SERVER_SERVICE_ACCOUNT/);
  });

  describe('on the emulator', { skip: needs('firebase', 'java') }, () => {
    let google;
    before(async () => { google = await startProjects('server'); });
    after(() => google?.stop());

    /** The case's project, its registry entry as given. */
    async function projectWith(entry) {
      const project = google.project();
      if (entry) await project.seed(DOC_PATH, entry);
      return project;
    }

    // ─── Converged no-op ─────────────────────────────────────────────────────────
    test('server: a registry entry matching config is a zero-mutation no-op', async () => {
      const project = await projectWith(desiredDoc());

      const result = await runService(brandConfig(), { project });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(project.writes(), []);
      assert.deepStrictEqual(project.reads(), [DOC_PATH]);
      assert.strictEqual(result.changes, undefined);
      // No durable state: the registry doc IS the sync target
      assert.strictEqual(result.state, null);
    });

    test('server: key order differences are not drift', async () => {
      // Same content as desiredDoc(), every level reordered
      const project = await projectWith({
        sponsorships: {
          prices: { 'link-insertion': 50, 'guest-post': 70 },
          unacceptable: ['spam'],
          acceptable: ['tech', 'marketing'],
        },
        repo: { owner: 'fixture-org', provider: 'github' },
        brand: { url: BRAND.url, name: BRAND.name, id: BRAND.id },
      });

      const result = await runService(brandConfig(), { project });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(project.writes(), []);
    });

    // ─── brands ──────────────────────────────────────────────────────────────────
    test('server: a missing registry entry is created with ONLY the whitelisted sections', async () => {
      const project = await projectWith(null);

      const result = await runService(brandConfig(), { project });

      assert.strictEqual(result.status, 'success');
      // The whole document: payment/analytics/targets/server never cross
      assert.deepStrictEqual(await project.read(DOC_PATH), desiredDoc());
      assert.deepStrictEqual(project.writes(), [DOC_PATH]);
      assert.deepStrictEqual(ended(result), ['made']);
    });

    test('server: an absent sponsorships section is omitted from the document', async () => {
      const project = await projectWith(null);

      const result = await runService(brandConfig({ sponsorships: null }), { project });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(await project.read(DOC_PATH), { brand: BRAND, repo: REPO });
    });

    test('server: drifted brand data is replace-written with the full document', async () => {
      const stale = desiredDoc();
      stale.brand.name = 'Old Name';
      const project = await projectWith(stale);

      const result = await runService(brandConfig(), { project });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(await project.read(DOC_PATH), desiredDoc());
      assert.deepStrictEqual(project.writes(), [DOC_PATH]);
      assert.deepStrictEqual(ended(result), ['made']);
    });

    test('brands: a refused write fails the step with the reason, leaves the entry, and the run may go on', async (t) => {
      captureConsole(t, ['log', 'warn', 'error']);
      const stale = { ...desiredDoc(), legacy: true };
      const project = await projectWith(stale);
      project.refuse = ({ write }) => write && DENIED;

      const result = await runService(brandConfig(), { project });

      assertRefusedAlone(result, 'brands', /Missing or insufficient permissions/);
      assert.deepStrictEqual(project.writes(), [DOC_PATH]);
      assert.deepStrictEqual(await project.read(DOC_PATH), stale);
    });

    test('server: a stale key in the registry entry is drift (replace removes it)', async () => {
      // Every desired field matches, and only an extra leftover key differs. A
      // merge-style compare would call this converged; the full-replace
      // semantic must rewrite the document so the stale key disappears.
      const project = await projectWith({ ...desiredDoc(), legacy: true });

      const result = await runService(brandConfig(), { project });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(await project.read(DOC_PATH), desiredDoc());
    });

    test('server: a changed sponsorship price is drift', async () => {
      const stale = desiredDoc();
      stale.sponsorships.prices['guest-post'] = 30;
      const project = await projectWith(stale);

      const result = await runService(brandConfig(), { project });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(project.writes(), [DOC_PATH]);
      assert.deepStrictEqual(await project.read(DOC_PATH), desiredDoc());
    });

    // ─── Dry run ─────────────────────────────────────────────────────────────────
    test('server: dry run on a drifted entry performs zero mutations', async (t) => {
      const lines = captureConsole(t, ['log', 'warn', 'error']);
      const stale = desiredDoc();
      stale.brand.url = 'https://old-url.test';
      const project = await projectWith(stale);

      const result = await runService(brandConfig(), { project, options: { dryRun: true } });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(project.writes(), []);
      assert.deepStrictEqual(await project.read(DOC_PATH), stale);
      assert.deepStrictEqual(ended(result), ['planned']);
      assert.deepStrictEqual(unsaid(result, lines), []);
      assert.strictEqual(result.state, null);
    });

    test('server: dry run on a missing entry plans a create', async () => {
      const project = await projectWith(null);

      const result = await runService(brandConfig(), { project, options: { dryRun: true } });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(project.writes(), []);
      assert.strictEqual(await project.read(DOC_PATH), null);
      assert.deepStrictEqual(ended(result), ['planned']);
    });
  });
});
