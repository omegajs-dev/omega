/**
 * Sentry service tests — both operations against a method-level recording
 * fake of the Sentry client, with the config writeback REAL (temp brand
 * roots via the shared config fixture). Proves skip semantics, org
 * resolution (config wins / lone-org self-heal / multi-org warn), the
 * region repoint, per-target project creation with the right platforms,
 * the converged zero-mutation byte-identical no-op, DSN drift patching,
 * and the dry-run zero-mutation guarantee.
 */
const assert = require('node:assert/strict');
const { describe, test, after, applyEnv } = require('@omega.js/devkit/test');

const { SERVICE_ORDER, OPERATIONS } = require('../src/config.js');
const { makeBrandRoot, readConfigSource } = require('./lib/config-fixture.js');
const { openTtyPrompt } = require('./lib/interactive.js');
const service = require('../src/services/monitoring/index.js');
const { DOWN_ARROW } = require('@omega.js/devkit/test/prompt-streams');

// Tests must never see real credentials from the shell environment
after(applyEnv({ SENTRY_AUTH_TOKEN: undefined }));

const ORG = { slug: 'fixture-org', links: { regionUrl: 'https://us.sentry.io' } };
const ALL_TARGETS = { web: { type: 'web' }, backend: { type: 'backend' }, desktop: { type: 'desktop' }, extension: { type: 'extension' } };
const PLATFORMS = { web: 'javascript', backend: 'node', desktop: 'electron', extension: 'javascript' };

function dsnOf(target) {
  return `https://key-${target}@o1.ingest.us.sentry.io/${target.length}00`;
}

function projectRecord(target) {
  return { id: `proj-${target}`, slug: `fixture-brand-${target}` };
}

function keysFor(target) {
  return [{ isActive: true, dsn: { public: dsnOf(target) } }];
}

// ─── Fixtures ────────────────────────────────────────────────────────────────

const WRITEBACK_CONFIG = `// Fixture Brand — hand-edited writeback target
{
  brand: {
    id: 'fixture-brand', // stays single-quoted
    name: "Fixture Brand",
  },
  monitoring: {
    providers: {
      sentry: {
        dsn: null,
      },
    },
  },
  targets: {
    web: { type: 'web' },
    backend: { type: 'backend' },
    desktop: { type: 'desktop' },
    extension: { type: 'extension' },
  },
}
`;

function brandConfig({ monitoring = { providers: { sentry: {} } }, targets = structuredClone(ALL_TARGETS) } = {}) {
  return {
    brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
    monitoring,
    targets,
  };
}

const READ_METHODS = ['getOrganizations', 'getTeams', 'getProjects', 'getProjectKeys'];
const MUTATING_METHODS = ['createTeam', 'createProject'];

/** Method-level recording fake — a call with no configured response throws LOUDLY. */
function fakeSentry(responses = {}) {
  const api = { calls: [], regionUrls: [] };

  api.setRegionUrl = (url) => { api.regionUrls.push(url); };

  for (const method of [...READ_METHODS, ...MUTATING_METHODS]) {
    api[method] = async (...args) => {
      api.calls.push({ method, args });
      if (!(method in responses)) {
        throw new Error(`fakeSentry: unexpected call ${method}(${JSON.stringify(args)})`);
      }
      const responder = responses[method];
      return typeof responder === 'function' ? responder(...args) : structuredClone(responder);
    };
  }

  api.mutations = () => api.calls.filter((call) => MUTATING_METHODS.includes(call.method));
  api.callsTo = (method) => api.calls.filter((call) => call.method === method);
  return api;
}

function runService(config, { sentry, options = {}, serviceData = {}, brandRoot } = {}) {
  return service.run({
    brandId: 'fixture-brand',
    brandRoot: brandRoot || makeBrandRoot(WRITEBACK_CONFIG),
    brandConfig: config,
    brand: { id: 'fixture-brand', config, enabledTargets: Object.keys(config.targets || {}), targets: [] },
    targets: [],
    operations: OPERATIONS.monitoring,
    options,
    serviceData,
    sentryApi: sentry,
  });
}

describe('monitoring', () => {
  // ─── Registry / skip semantics ───────────────────────────────────────────────
  test('monitoring: registered between advertising and campaigns with the two operations', () => {
    assert.strictEqual(SERVICE_ORDER[SERVICE_ORDER.indexOf('advertising') + 1], 'monitoring');
    assert.strictEqual(SERVICE_ORDER[SERVICE_ORDER.indexOf('monitoring') + 1], 'campaigns');
    assert.deepStrictEqual(OPERATIONS.monitoring.map((op) => op.name), ['projects', 'dsn']);
  });

  test('monitoring: skips without a monitoring section, when disabled, and on another provider', async () => {
    const none = await runService(brandConfig({ monitoring: null }), { sentry: fakeSentry() });
    assert.strictEqual(none.status, 'skipped');
    assert.match(none.reason, /no monitoring config/);

    const disabled = await runService(brandConfig({ monitoring: false }), { sentry: fakeSentry() });
    assert.strictEqual(disabled.status, 'skipped');
    assert.strictEqual(disabled.reason, 'monitoring.enabled = false');

    const other = await runService(brandConfig({ monitoring: { providers: { other: {} } } }), { sentry: fakeSentry() });
    assert.strictEqual(other.status, 'skipped');
    assert.match(other.reason, /monitoring\.providers\.other/);

    // Empty providers block = none chosen, exactly what a null provider meant (#425)
    const unchosen = await runService(brandConfig({ monitoring: { providers: {} } }), { sentry: fakeSentry() });
    assert.strictEqual(unchosen.status, 'skipped');
    assert.match(unchosen.reason, /no monitoring\.providers entry/);
  });

  test('monitoring: skips without SENTRY_AUTH_TOKEN in .env (machine-readable missingEnv)', async () => {
    const result = await runService(brandConfig()); // no injected api → the creds check applies
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /SENTRY_AUTH_TOKEN/);
    assert.deepStrictEqual(result.missingEnv, ['SENTRY_AUTH_TOKEN']);
  });

  // ─── Create-on-missing ───────────────────────────────────────────────────────
  test('monitoring: empty org — team + one project per target created, org and DSNs written back', async () => {
    const brandRoot = makeBrandRoot(WRITEBACK_CONFIG);
    const api = fakeSentry({
      getOrganizations: [ORG],
      getTeams: [],
      createTeam: { slug: 'fixture-brand' },
      getProjects: [],
      createProject: (org, team, { slug }) => ({ id: `proj-${slug}`, slug }),
      getProjectKeys: (org, slug) => keysFor(slug.replace('fixture-brand-', '')),
    });

    const result = await runService(brandConfig(), { sentry: api, brandRoot });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(result.output.projects.created, 4);
    assert.strictEqual(result.output.dsn.landed, 4);
    assert.strictEqual(result.state.org, 'fixture-org');
    assert.strictEqual(result.state.projectMap.backend.slug, 'fixture-brand-backend');

    // Region repoint from the org record
    assert.deepStrictEqual(api.regionUrls, ['https://us.sentry.io']);

    // One team ensure, then a create per target with the right platform
    assert.strictEqual(api.callsTo('createTeam').length, 1);
    const createdPlatforms = Object.fromEntries(
      api.callsTo('createProject').map(({ args }) => [args[2].slug.replace('fixture-brand-', ''), args[2].platform]),
    );
    assert.deepStrictEqual(createdPlatforms, PLATFORMS);

    // omega.json5 gained the org + all four per-target DSNs, comments intact
    const written = readConfigSource(brandRoot);
    assert.match(written, /org: "fixture-org"/);
    for (const target of Object.keys(ALL_TARGETS)) {
      assert.ok(written.includes(dsnOf(target)), `expected ${target} DSN in omega.json5`);
    }
    assert.match(written, /\/\/ stays single-quoted/);
  });

  test('monitoring: only enabled targets get projects', async () => {
    const api = fakeSentry({
      getOrganizations: [ORG],
      getTeams: [{ slug: 'fixture-brand' }],
      getProjects: [],
      createProject: (org, team, { slug }) => ({ id: `proj-${slug}`, slug }),
      getProjectKeys: keysFor('web'),
    });

    const result = await runService(brandConfig({ targets: { web: { type: 'web' } } }), { sentry: api });

    assert.strictEqual(result.output.projects.created, 1);
    assert.deepStrictEqual(api.callsTo('createProject').map(({ args }) => args[2].slug), ['fixture-brand-web']);
  });

  // A target answers to the NAME its brand gave it (#886): the TYPE picks the
  // Sentry platform, the NAME is the project slug and the config key.
  test('monitoring: a web target named `site` gets its own project, and its DSN lands under targets.site', async () => {
    const brandRoot = makeBrandRoot(WRITEBACK_CONFIG);
    const api = fakeSentry({
      getOrganizations: [ORG],
      getTeams: [{ slug: 'fixture-brand' }],
      getProjects: [],
      createProject: (org, team, { slug }) => ({ id: `proj-${slug}`, slug }),
      getProjectKeys: keysFor('site'),
    });

    const result = await runService(brandConfig({ targets: { site: { type: 'web' } } }), { sentry: api, brandRoot });

    assert.strictEqual(result.status, 'success');
    const [{ args }] = api.callsTo('createProject');
    assert.strictEqual(args[2].slug, 'fixture-brand-site', 'the project is named for the target');
    assert.strictEqual(args[2].platform, 'javascript', 'and platformed by its type');
    assert.strictEqual(result.state.projectMap.site.slug, 'fixture-brand-site');

    const written = readConfigSource(brandRoot);
    assert.match(written, /site: \{\s*\n\s*monitoring:/, 'the DSN lands under targets.site');
    assert.ok(written.includes(dsnOf('site')));
  });

  // ─── Convergence ─────────────────────────────────────────────────────────────
  test('monitoring: a fully converged brand is a zero-mutation no-op and the file stays byte-identical', async () => {
    const configured = `// Converged fixture
{
  brand: { id: 'fixture-brand' },
  monitoring: { providers: { sentry: { org: "fixture-org" } } },
  targets: {
    web: { type: 'web', monitoring: { providers: { sentry: { dsn: "${dsnOf('web')}" } } } },
  },
}
`;
    const brandRoot = makeBrandRoot(configured);
    const config = brandConfig({
      monitoring: { providers: { sentry: { org: 'fixture-org' } } },
      targets: { web: { type: 'web', monitoring: { providers: { sentry: { dsn: dsnOf('web') } } } } },
    });
    const api = fakeSentry({
      getOrganizations: [ORG],
      getProjects: [projectRecord('web')],
      getProjectKeys: keysFor('web'),
    });

    const result = await runService(config, { sentry: api, brandRoot });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(api.mutations(), []);
    assert.strictEqual(result.output.projects.synced, 1);
    assert.strictEqual(result.output.dsn.landed, 0);
    assert.strictEqual(readConfigSource(brandRoot), configured);
  });

  test('monitoring: a hand-set stale DSN is drift and gets patched', async () => {
    const brandRoot = makeBrandRoot(WRITEBACK_CONFIG);
    const config = brandConfig({
      monitoring: { providers: { sentry: { org: 'fixture-org' } } },
      targets: { web: { type: 'web', monitoring: { providers: { sentry: { dsn: 'https://stale@old.ingest.sentry.io/1' } } } } },
    });
    const api = fakeSentry({
      getOrganizations: [ORG],
      getProjects: [projectRecord('web')],
      getProjectKeys: keysFor('web'),
    });

    const result = await runService(config, { sentry: api, brandRoot });

    assert.strictEqual(result.output.dsn.landed, 1);
    assert.deepStrictEqual(api.mutations(), []);
    assert.ok(readConfigSource(brandRoot).includes(dsnOf('web')));
  });

  // ─── Org resolution ──────────────────────────────────────────────────────────
  test('monitoring: multiple orgs without monitoring.providers.sentry.org warns and mutates nothing', async () => {
    const brandRoot = makeBrandRoot(WRITEBACK_CONFIG);
    const api = fakeSentry({
      getOrganizations: [{ slug: 'org-a' }, { slug: 'org-b' }],
    });

    const result = await runService(brandConfig(), { sentry: api, brandRoot });

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(result.output.projects.orgUnresolved, true);
    assert.deepStrictEqual(api.mutations(), []);
    assert.strictEqual(readConfigSource(brandRoot), WRITEBACK_CONFIG);
  });

  test('monitoring: an ambiguous org is ASKED for and the pick lands in omega.json5 (#635)', async () => {
    const brandRoot = makeBrandRoot(WRITEBACK_CONFIG);
    const api = fakeSentry({
      getOrganizations: [{ slug: 'org-a' }, { slug: 'org-b', links: { regionUrl: 'https://eu.sentry.io' } }],
      getTeams: [{ slug: 'fixture-brand' }],
      getProjects: [],
      createProject: (org, team, { slug }) => ({ id: `proj-${slug}`, slug }),
      getProjectKeys: keysFor('web'),
    });

    const tty = openTtyPrompt();
    try {
      const run = runService(brandConfig({ targets: { web: { type: 'web' } } }), { sentry: api, brandRoot });
      await tty.answer('Select Sentry organization:', `${DOWN_ARROW}\r`); // org-b
      const result = await run;

      assert.strictEqual(result.status, 'success');
      assert.strictEqual(result.state.org, 'org-b');
      // The pick is the org every org-scoped call is then made against
      assert.deepStrictEqual(api.callsTo('createProject').map(({ args }) => args[0]), ['org-b']);
      assert.deepStrictEqual(api.regionUrls, ['https://eu.sentry.io']);
      // ...and it landed in config (comments intact), so nothing asks again
      const written = readConfigSource(brandRoot);
      assert.match(written, /org: "org-b"/);
      assert.match(written, /\/\/ stays single-quoted/);
    } finally {
      tty.close();
    }
  });

  test('monitoring: a token that sees NO org has nothing to ask about — the warn stands (#635)', async () => {
    const brandRoot = makeBrandRoot(WRITEBACK_CONFIG);
    const api = fakeSentry({ getOrganizations: [] });

    const tty = openTtyPrompt();
    try {
      const result = await runService(brandConfig(), { sentry: api, brandRoot });

      assert.strictEqual(result.status, 'warned');
      assert.strictEqual(result.output.projects.orgUnresolved, true);
      assert.deepStrictEqual(api.mutations(), []);
      assert.strictEqual(readConfigSource(brandRoot), WRITEBACK_CONFIG);
    } finally {
      tty.close();
    }
  });

  test('monitoring: a configured org the token cannot see warns honestly', async () => {
    const config = brandConfig({ monitoring: { providers: { sentry: { org: 'someone-elses-org' } } } });
    const api = fakeSentry({ getOrganizations: [ORG] });

    const result = await runService(config, { sentry: api });

    assert.strictEqual(result.status, 'warned');
    assert.deepStrictEqual(api.mutations(), []);
  });

  // ─── Dry run ─────────────────────────────────────────────────────────────────
  test('monitoring: dry run on an empty org plans everything and mutates nothing', async () => {
    const brandRoot = makeBrandRoot(WRITEBACK_CONFIG);
    const api = fakeSentry({
      getOrganizations: [ORG],
      getProjects: [],
    });

    const result = await runService(brandConfig(), { sentry: api, brandRoot, options: { dryRun: true } });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(result.output.projects.planned, [
      'fixture-brand-web', 'fixture-brand-backend', 'fixture-brand-desktop', 'fixture-brand-extension',
    ]);
    assert.deepStrictEqual(api.mutations(), []);
    assert.strictEqual(readConfigSource(brandRoot), WRITEBACK_CONFIG);
  });
});
