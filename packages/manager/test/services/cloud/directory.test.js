/**
 * Directory service tests: the entry operation against a real Firestore emulator,
 * each case in a project of its own. Holds the three gates (opt-in, a parent to
 * push into, demo-* no-op), the payload (identity and the blocks the brand
 * declares, repo slugs from @omega.js/config's ONE derivation), the no-op on an
 * unchanged config, the hub-owned fields no push touches, what a refused write does,
 * and a dry run that writes nothing. The emulator cases fail without the firebase CLI or a JVM.
 */
const assert = require('node:assert/strict');
const { describe, test, before, after, mkTmp, ownEnv, needs, captureConsole } = require('@omega.js/devkit/test');

const { SERVICE_ORDER, OPERATIONS, DEFAULTS } = require('../../../src/config.js');
const service = require('../../../src/services/directory/index.js');
const { ended, assertRefusedAlone, unsaid } = require('../../lib/changes.js');
const { startProjects, DENIED } = require('../../lib/emulator-projects.js');

const BRAND = { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' };
const COMPANY = { id: 'parent-brand', name: 'Parent Brand', url: 'https://parent-brand.test', images: {} };
const SPONSORSHIPS = {
  acceptable: ['tech', 'marketing'],
  unacceptable: ['gambling'],
  prices: { 'guest-post': 70, 'link-insertion': 50 },
};
const DOC_PATH = `brands/${BRAND.id}`;
// What the marketplace keeps on the same document (the hub is brand code)
const HUB_FIELDS = { orderCount: 12, moderation: { status: 'approved' } };
// No handler touches disk, so every case shares the one empty root
const BRAND_ROOT = mkTmp('omega-directory-');

// ─── Fixtures ────────────────────────────────────────────────────────────────

function brandConfig({ directory = { enabled: true }, company = COMPANY, sponsorships = SPONSORSHIPS, projectId = 'fixture-brand-prod' } = {}) {
  const config = {
    brand: structuredClone(BRAND),
    cloud: { config: { projectId } },
    repo: { provider: 'github', owner: 'fixture-org' },
    targets: { web: { type: 'web' }, backend: { type: 'backend' } },
    // Never publishable: the entry carries identity + declared blocks only
    payment: { products: [{ id: 'premium' }] },
    analytics: { providers: { google: { id: 'G-FIXTURE' } } },
  };
  if (directory !== null) config.directory = structuredClone(directory);
  if (company !== null) config.company = structuredClone(company);
  if (sponsorships !== null) config.sponsorships = structuredClone(sponsorships);
  return config;
}

/** The exact entry the directory should hold for the default fixture. */
function desiredEntry() {
  return {
    brand: structuredClone(BRAND),
    github: { owner: 'fixture-org', name: 'fixture-brand-omega', slug: 'fixture-org/fixture-brand-omega' },
    sponsorships: structuredClone(SPONSORSHIPS),
  };
}

/** One run of the service, the parent's credential naming the case's `project` (none: no credential). */
function runService(config, { project, options = {} } = {}) {
  return service.run({
    brandId: BRAND.id,
    brandRoot: BRAND_ROOT,
    brandConfig: config,
    brand: { id: BRAND.id, config, enabledTargets: Object.keys(config.targets || {}), targets: [] },
    targets: [],
    operations: OPERATIONS.directory,
    options: { env: ownEnv({ DIRECTORY_SERVICE_ACCOUNT: project?.keyFile }), ...options },
    serviceData: {},
  });
}

describe('directory', () => {
  // ─── Registry / defaults pins ────────────────────────────────────────────────
  test('directory: registered after server with the entry operation', () => {
    assert.strictEqual(SERVICE_ORDER[SERVICE_ORDER.indexOf('server') + 1], 'directory');
    assert.deepStrictEqual(OPERATIONS.directory.map((o) => o.name), ['entry']);
  });

  test('directory: defaults are OFF: participation is never implicit', () => {
    assert.deepStrictEqual(DEFAULTS.directory, { enabled: false });
  });

  // ─── Gate 1: opt-in ──────────────────────────────────────────────────────────
  test('directory: no directory config at all means no push', async () => {
    const result = await runService(brandConfig({ directory: null }));
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /directory\.enabled/);
  });

  test('directory: directory.enabled = false skips the service', async () => {
    const result = await runService(brandConfig({ directory: { enabled: false } }));
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /directory\.enabled/);
  });

  test('directory: an empty directory block is not opt-in', async () => {
    // Presence is not consent: only `enabled: true` participates
    const result = await runService(brandConfig({ directory: {} }));
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /directory\.enabled/);
  });

  // ─── Gate 2: a company to push into ───────────────────────────────────
  test('directory: a brand naming no company has no directory to push into', async () => {
    const result = await runService(brandConfig({ company: null }));
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /company/);
  });

  test('directory: a standalone resolution (id null) skips the same way', async () => {
    const result = await runService(brandConfig({ company: { id: null, name: 'Fixture Brand', url: BRAND.url, images: {} } }));
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /company/);
  });

  // ─── Credentials ─────────────────────────────────────────────────────────────
  test('directory: skips without DIRECTORY_SERVICE_ACCOUNT in .env', async () => {
    const result = await runService(brandConfig());
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /DIRECTORY_SERVICE_ACCOUNT/);
  });

  describe('on the emulator', { skip: needs('firebase', 'java') }, () => {
    let google;
    before(async () => { google = await startProjects('directory'); });
    after(() => google?.stop());

    /** The case's project, the brand's entry as given. */
    async function projectWith(entry) {
      const project = google.project();
      if (entry) await project.seed(DOC_PATH, entry);
      return project;
    }

    test("directory: company.id 'self' still participates (the company is in its own directory)", async () => {
      const project = await projectWith(desiredEntry());
      const result = await runService(brandConfig({ company: { id: 'self', name: 'Fixture Brand', url: BRAND.url, images: {} } }), { project });
      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(project.reads(), [DOC_PATH]);
    });

    // ─── Gate 3: demo no-op ──────────────────────────────────────────────────────
    test('directory: a demo-* brand no-ops even when it opts in (emulator-only, nothing live to reach)', async () => {
      const project = await projectWith(null);
      const result = await runService(brandConfig({ projectId: 'demo-fixture-brand' }), { project });
      assert.strictEqual(result.status, 'skipped');
      assert.match(result.reason, /demo-fixture-brand.*emulator-only/);
      assert.deepStrictEqual([project.reads(), project.writes()], [[], []]);
    });

    // ─── Idempotence ─────────────────────────────────────────────────────────────
    test('directory: an entry matching config is a zero-mutation no-op', async () => {
      const project = await projectWith(desiredEntry());

      const result = await runService(brandConfig(), { project });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(project.writes(), []);
      assert.deepStrictEqual(project.reads(), [DOC_PATH]);
      assert.strictEqual(result.changes, undefined);
      // No durable state: the directory doc IS the sync target
      assert.strictEqual(result.state, null);
    });

    test('directory: key order differences are not drift', async () => {
      const project = await projectWith({
        sponsorships: {
          prices: { 'link-insertion': 50, 'guest-post': 70 },
          unacceptable: ['gambling'],
          acceptable: ['tech', 'marketing'],
        },
        github: { slug: 'fixture-org/fixture-brand-omega', name: 'fixture-brand-omega', owner: 'fixture-org' },
        brand: { url: BRAND.url, name: BRAND.name, id: BRAND.id },
      });

      const result = await runService(brandConfig(), { project });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(project.writes(), []);
    });

    test('directory: hub-owned fields on the same document are not drift', async () => {
      // A converged brand must not rewrite the document because of fields the
      // framework does not own.
      const project = await projectWith({ ...desiredEntry(), ...HUB_FIELDS });

      const result = await runService(brandConfig(), { project });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(project.writes(), []);
    });

    // ─── The push ────────────────────────────────────────────────────────────────
    test('directory: a missing entry is created with identity + the declared blocks only', async () => {
      const project = await projectWith(null);

      const result = await runService(brandConfig(), { project });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(project.writes(), [DOC_PATH]);
      assert.deepStrictEqual(await project.read(DOC_PATH), desiredEntry());
      assert.deepStrictEqual(ended(result), ['made']);
    });

    test('directory: the write masks only the framework-owned sections', async () => {
      // A merge write, never a replace: everything the hub owns survives it
      const project = await projectWith(HUB_FIELDS);

      await runService(brandConfig(), { project });

      assert.deepStrictEqual(await project.read(DOC_PATH), { ...desiredEntry(), ...HUB_FIELDS });
    });

    test('directory: a changed sponsorship price is drift and is pushed', async () => {
      const stale = desiredEntry();
      stale.sponsorships.prices['guest-post'] = 30;
      const project = await projectWith(stale);

      const result = await runService(brandConfig(), { project });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(project.writes(), [DOC_PATH]);
      assert.deepStrictEqual(await project.read(DOC_PATH), desiredEntry());
      assert.deepStrictEqual(ended(result), ['made']);
    });

    test('entry: a refused write fails the step with the reason, leaves the entry, and the run may go on', async (t) => {
      captureConsole(t, ['log', 'warn', 'error']);
      const project = await projectWith(HUB_FIELDS);
      project.refuse = ({ write }) => write && DENIED;

      const result = await runService(brandConfig(), { project });

      assertRefusedAlone(result, 'entry', /Missing or insufficient permissions/);
      assert.deepStrictEqual(project.writes(), [DOC_PATH]);
      assert.deepStrictEqual(await project.read(DOC_PATH), HUB_FIELDS);
    });

    test('directory: drifted brand identity is pushed', async () => {
      const stale = desiredEntry();
      stale.brand.name = 'Old Name';
      const project = await projectWith(stale);

      await runService(brandConfig(), { project });

      assert.deepStrictEqual(await project.read(DOC_PATH), desiredEntry());
    });

    test('directory: an undeclared block leaves the entry, and the hub fields stay', async () => {
      const project = await projectWith({ ...desiredEntry(), ...HUB_FIELDS });

      const result = await runService(brandConfig({ sponsorships: null }), { project });

      assert.strictEqual(result.status, 'success');
      const { brand, github } = desiredEntry();
      assert.deepStrictEqual(await project.read(DOC_PATH), { brand, github, ...HUB_FIELDS }, 'the mask names the dropped block, so the directory loses it too');
    });

    test('directory: an empty sponsorships block is not a declared block', async () => {
      const project = await projectWith(null);

      await runService(brandConfig({ sponsorships: {} }), { project });

      assert.deepStrictEqual(Object.keys(await project.read(DOC_PATH)).sort(), ['brand', 'github']);
    });

    test('directory: the repo slug comes from the shared derivation, not a local one', async () => {
      const config = brandConfig();
      // The owner is the only half configured: the name is `<brand.id>-omega`, the
      // SOURCE role's derivation, never a value the entry re-invents.
      config.repo.owner = 'Renamed-Org';
      const project = await projectWith(null);

      await runService(config, { project });

      assert.deepStrictEqual((await project.read(DOC_PATH)).github, {
        owner: 'Renamed-Org',
        name: 'fixture-brand-omega',
        slug: 'Renamed-Org/fixture-brand-omega',
      });
    });

    test('directory: an unresolvable repo is omitted rather than pushed half-formed', async () => {
      const config = brandConfig();
      delete config.repo; // no owner means no address at all
      const project = await projectWith(null);

      await runService(config, { project });

      assert.deepStrictEqual(Object.keys(await project.read(DOC_PATH)).sort(), ['brand', 'sponsorships']);
    });

    test('directory: a brand with no url pushes identity without one', async () => {
      const config = brandConfig();
      delete config.brand.url;
      const project = await projectWith(null);

      await runService(config, { project });

      assert.deepStrictEqual((await project.read(DOC_PATH)).brand, { id: BRAND.id, name: BRAND.name });
    });

    test('directory: over a run of walks, a price change lands in the parent doc and an unchanged config leaves it alone', async () => {
      const project = await projectWith(HUB_FIELDS);
      const walk = (price) => runService(brandConfig({ sponsorships: { ...SPONSORSHIPS, prices: { ...SPONSORSHIPS.prices, 'guest-post': price } } }), { project });
      const entryAt = (price) => ({ ...desiredEntry(), ...HUB_FIELDS, sponsorships: { ...SPONSORSHIPS, prices: { ...SPONSORSHIPS.prices, 'guest-post': price } } });

      // ── The first walk: the hub's document gains the entry ────────────────────
      assert.deepStrictEqual(ended(await walk(70)), ['made']);
      assert.deepStrictEqual(await project.read(DOC_PATH), entryAt(70));

      // ── Unchanged config: no write, by the server's own clock too ─────────────
      const settled = await project.updateTime(DOC_PATH);
      assert.deepStrictEqual(ended(await walk(70)), []);
      assert.deepStrictEqual(project.writes(), [DOC_PATH]);
      assert.strictEqual(await project.updateTime(DOC_PATH), settled);

      // ── A price change: one write, the other price and the hub's fields kept ──
      assert.deepStrictEqual(ended(await walk(95)), ['made']);
      assert.deepStrictEqual(project.writes(), [DOC_PATH, DOC_PATH]);
      assert.deepStrictEqual(await project.read(DOC_PATH), entryAt(95));

      // ── Converged again ───────────────────────────────────────────────────────
      assert.deepStrictEqual(ended(await walk(95)), []);
      assert.deepStrictEqual(project.writes(), [DOC_PATH, DOC_PATH], 'the push is idempotent');
    });

    // ─── Dry run ─────────────────────────────────────────────────────────────────
    test('directory: dry run on a drifted entry performs zero mutations', async (t) => {
      const lines = captureConsole(t, ['log', 'warn', 'error']);
      const stale = desiredEntry();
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

    test('directory: dry run on a missing entry plans a create', async () => {
      const project = await projectWith(null);

      const result = await runService(brandConfig(), { project, options: { dryRun: true } });

      assert.deepStrictEqual(project.writes(), []);
      assert.strictEqual(await project.read(DOC_PATH), null);
      assert.deepStrictEqual(ended(result), ['planned']);
    });
  });
});
