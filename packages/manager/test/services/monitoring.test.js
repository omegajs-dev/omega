/**
 * Sentry service tests — both operations against a method-level recording
 * fake of the Sentry client, with the config writeback REAL (temp brand
 * roots via the shared config fixture). Proves skip semantics, org
 * resolution (config wins / lone-org self-heal / multi-org warn), the
 * region repoint, per-target projects found by slug, made with the right
 * platforms and named readably, the converged zero-mutation no-op, DSN drift
 * patching, what a refused write does, and that a dry run sends nothing.
 */
const assert = require('node:assert/strict');
const { describe, test, applyEnv, captureConsole } = require('@omega.js/devkit/test');

const { SERVICE_ORDER, OPERATIONS } = require('../../src/config.js');
const { operationsOf, ended, wordsOf, assertRefusedAlone, unsaid } = require('../lib/changes.js');
const { makeBrandRoot, readConfigSource } = require('../lib/config-fixture.js');
const { openTtyPrompt } = require('../lib/interactive.js');
const service = require('../../src/services/monitoring/index.js');
const { DOWN_ARROW } = require('@omega.js/devkit/test/prompt-streams');

// Tests must never see real credentials from the shell environment
applyEnv({ SENTRY_AUTH_TOKEN: undefined });

const ORG = { slug: 'fixture-org', links: { regionUrl: 'https://us.sentry.io' } };
const ALL_TARGETS = { web: { type: 'web' }, backend: { type: 'backend' }, desktop: { type: 'desktop' }, extension: { type: 'extension' } };
const PLATFORMS = { web: 'javascript', backend: 'node', desktop: 'electron', extension: 'javascript' };

// The readable names, as Google Analytics has them
const TITLES = {
  web: 'Fixture Brand - Website',
  backend: 'Fixture Brand - Backend',
  desktop: 'Fixture Brand - Desktop App',
  extension: 'Fixture Brand - Browser Extension',
};
const TEAM = { slug: 'fixture-brand', name: 'Fixture Brand (fixture-brand.test)' };

// How many characters Sentry takes for a name
const LONGEST_TEAM_NAME = 64;
const LONGEST_PROJECT_NAME = 50;

function dsnOf(target) {
  return `https://key-${target}@o1.ingest.us.sentry.io/${target.length}00`;
}

function projectRecord(target, name = TITLES[target]) {
  return { id: `proj-${target}`, slug: `fixture-brand-${target}`, name };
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

function brandConfig({ monitoring = { providers: { sentry: {} } }, targets = structuredClone(ALL_TARGETS), name = 'Fixture Brand', url = 'https://fixture-brand.test' } = {}) {
  return {
    brand: { id: 'fixture-brand', name, ...(url && { url }) },
    monitoring,
    targets,
  };
}

const READ_METHODS = ['getOrganizations', 'getTeams', 'getProjects', 'getProjectKeys'];
const MUTATING_METHODS = ['createTeam', 'updateTeam', 'createProject', 'updateProject'];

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

/**
 * What Sentry answers of an org that holds these teams and projects, each write kept: the ones asked for
 * by slug, or its first 100 where none is named, and a refusal of a slug that is taken or a name too long.
 */
function orgWith({ teams = [], projects = [] } = {}) {
  const listed = (held, slugs) => structuredClone(slugs ? held.filter(({ slug }) => slugs.includes(slug)) : held.slice(0, 100));
  const named = (held, entry, name) => {
    const longest = held === teams ? LONGEST_TEAM_NAME : LONGEST_PROJECT_NAME;
    if (name?.length > longest) throw new Error(`Sentry API error (400): {"name":["Ensure this field has no more than ${longest} characters."]}`);
    return Object.assign(entry, { name });
  };
  const added = (held, { name, ...entry }) => {
    if (held.some(({ slug }) => slug === entry.slug)) throw new Error(`Sentry API error (409): ${entry.slug} is already taken.`);
    held.push(named(held, entry, name));
    return structuredClone(entry);
  };
  const renamed = (held, wanted, { name }) => structuredClone(named(held, held.find(({ slug }) => slug === wanted), name));

  return {
    getOrganizations: [ORG],
    getTeams: (org, slugs) => listed(teams, slugs),
    createTeam: (org, { slug, name }) => added(teams, { slug, name }),
    updateTeam: (org, slug, values) => renamed(teams, slug, values),
    getProjects: (org, slugs) => listed(projects, slugs),
    createProject: (org, team, { slug, name }) => added(projects, { id: `proj-${slug}`, slug, name }),
    updateProject: (org, slug, values) => renamed(projects, slug, values),
    getProjectKeys: (org, slug) => keysFor(slug.replace('fixture-brand-', '')),
  };
}

// What another hundred brands of the same company hold
const OTHERS = Array.from({ length: 100 }, (_, index) => ({ id: `proj-${index}`, slug: `other-${index}`, name: `Other ${index}` }));

/** Run the service twice over one brand and one org, and check that the second run writes nothing. */
async function runTwice(config, api) {
  const brandRoot = makeBrandRoot(WRITEBACK_CONFIG);
  const first = await runService(config, { sentry: api, brandRoot });
  const [writes, source] = [api.mutations(), readConfigSource(brandRoot)];

  const second = await runService(config, { sentry: api, brandRoot });
  assert.deepStrictEqual([second.status, second.changes, api.mutations(), readConfigSource(brandRoot)], ['success', undefined, writes, source], 'a second run changes nothing');
  return { result: first, writes, source };
}

// Sentry's 403 for a token without the scope, as the client throws it
function refused() {
  throw new Error('Sentry API error (403): You do not have permission to perform this action.');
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

    // Empty providers block = none chosen, exactly what a null provider meant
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
  test('monitoring: empty org: the team and one project per target created under readable names, org and DSNs written back', async () => {
    const brandRoot = makeBrandRoot(WRITEBACK_CONFIG);
    const api = fakeSentry(orgWith());

    const result = await runService(brandConfig(), { sentry: api, brandRoot });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual([...new Set(ended(result, 'projects'))], ['made']);
    assert.strictEqual(result.state.org, 'fixture-org');
    assert.strictEqual(result.state.projectMap.backend.slug, 'fixture-brand-backend');

    // Region repoint from the org record
    assert.deepStrictEqual(api.regionUrls, ['https://us.sentry.io']);

    // One team, then a create per target with the right platform
    assert.deepStrictEqual(api.callsTo('createTeam').map(({ args }) => args), [['fixture-org', TEAM]]);
    assert.deepStrictEqual(api.callsTo('createProject').map(({ args }) => args), Object.keys(ALL_TARGETS).map((target) => (
      ['fixture-org', 'fixture-brand', { slug: `fixture-brand-${target}`, name: TITLES[target], platform: PLATFORMS[target] }]
    )));

    // omega.json5 gained the org + all four per-target DSNs, comments intact
    const written = readConfigSource(brandRoot);
    assert.match(written, /org: "fixture-org"/);
    for (const target of Object.keys(ALL_TARGETS)) {
      assert.ok(written.includes(dsnOf(target)), `expected ${target} DSN in omega.json5`);
    }
    assert.match(written, /\/\/ stays single-quoted/);
  });

  for (const [what, url, name] of [
    ['on its GitHub Pages address has the path in its name', 'https://acme.github.io/acme-web', 'Acme (acme.github.io/acme-web)'],
    ['whose address ends with a slash has the bare host in its name', 'https://example.com/', 'Acme (example.com)'],
    ['with no address has the brand\'s name alone', null, 'Acme'],
  ]) {
    test(`monitoring: the team of a brand ${what}`, async () => {
      const api = fakeSentry(orgWith());

      await runService(brandConfig({ name: 'Acme', url, targets: { web: { type: 'web' } } }), { sentry: api });

      assert.deepStrictEqual(api.callsTo('createTeam').map(({ args }) => args[1]), [{ slug: 'fixture-brand', name }]);
    });
  }

  test('monitoring: only enabled targets get projects', async () => {
    const api = fakeSentry(orgWith({ teams: [TEAM] }));

    const result = await runService(brandConfig({ targets: { web: { type: 'web' } } }), { sentry: api });

    assert.deepStrictEqual(ended(result), ['made']);
    assert.deepStrictEqual(api.callsTo('createProject').map(({ args }) => args[2].slug), ['fixture-brand-web']);
  });

  // ─── What Sentry refuses ─────────────────────────────────────────────────────
  test('projects: one refused project fails the step with Sentry\'s reason, and the others are made with their DSNs', async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);
    const brandRoot = makeBrandRoot(WRITEBACK_CONFIG);
    const { createProject, ...answers } = orgWith();
    const api = fakeSentry({ ...answers, createProject: (org, team, project) => (project.slug === 'fixture-brand-backend' ? refused() : createProject(org, team, project)) });

    const result = await runService(brandConfig(), { sentry: api, brandRoot });

    assertRefusedAlone(result, 'projects', /You do not have permission to perform this action/);
    assert.ok(wordsOf(result, 'failed')[0].includes('fixture-brand-backend'), wordsOf(result, 'failed')[0]);
    const written = readConfigSource(brandRoot);
    assert.deepStrictEqual(Object.keys(ALL_TARGETS).filter((target) => written.includes(dsnOf(target))), ['web', 'desktop', 'extension']);
  });

  test('projects: a refused team fails the step with Sentry\'s reason, and no project is asked for', async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);
    const api = fakeSentry({ ...orgWith(), createTeam: refused });

    const result = await runService(brandConfig(), { sentry: api });

    assertRefusedAlone(result, 'projects', /You do not have permission to perform this action/);
    assert.deepStrictEqual(api.callsTo('createProject'), []);
  });

  for (const [what, method] of [['team', 'updateTeam'], ['project', 'updateProject']]) {
    test(`projects: a refused rename of a ${what} fails the step with Sentry's reason, and every DSN is in the config all the same`, async (t) => {
      captureConsole(t, ['log', 'warn', 'error']);
      const brandRoot = makeBrandRoot(WRITEBACK_CONFIG);
      const org = orgWith({
        teams: [method === 'updateTeam' ? { ...TEAM, name: 'fixture-brand' } : TEAM],
        projects: Object.keys(ALL_TARGETS).map((target) => projectRecord(target, method === 'updateProject' && target === 'web' ? 'fixture-brand-web' : undefined)),
      });
      const api = fakeSentry({ ...org, [method]: refused });

      const result = await runService(brandConfig(), { sentry: api, brandRoot });

      assertRefusedAlone(result, 'projects', /You do not have permission to perform this action/);
      const written = readConfigSource(brandRoot);
      assert.deepStrictEqual(Object.keys(ALL_TARGETS).filter((target) => !written.includes(dsnOf(target))), []);
    });
  }

  // A target answers to the NAME its brand gave it: the TYPE picks the
  // Sentry platform, the NAME is the project slug and the config key.
  test('monitoring: a web target named `site` gets its own project, and its DSN lands under targets.site', async () => {
    const brandRoot = makeBrandRoot(WRITEBACK_CONFIG);
    const api = fakeSentry(orgWith({ teams: [TEAM] }));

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

  // omega cannot know what runs there, so its kind is Sentry's own word for that
  test('monitoring: a `custom` target gets a project of the kind `other`, and its DSN lands under it for its own code to read', async () => {
    const brandRoot = makeBrandRoot(WRITEBACK_CONFIG);
    const api = fakeSentry(orgWith({ teams: [TEAM] }));

    await runService(brandConfig({ targets: { api: { type: 'custom' } } }), { sentry: api, brandRoot });

    assert.deepStrictEqual(api.callsTo('createProject').map(({ args }) => args[2]), [{ slug: 'fixture-brand-api', name: 'Fixture Brand - api', platform: 'other' }]);
    const written = readConfigSource(brandRoot);
    assert.match(written, /api: \{\s*\n\s*monitoring:/, 'the DSN lands under targets.api');
    assert.ok(written.includes(dsnOf('api')));
  });

  // ─── Found by slug ───────────────────────────────────────────────────────────
  test('projects: the brand\'s projects are found in an account that holds a hundred before them', async () => {
    const api = fakeSentry(orgWith({ teams: [TEAM], projects: [...OTHERS, ...Object.keys(ALL_TARGETS).map((target) => projectRecord(target))] }));

    const { writes, source } = await runTwice(brandConfig(), api);

    assert.deepStrictEqual(writes, []);
    assert.deepStrictEqual(Object.keys(ALL_TARGETS).filter((target) => !source.includes(dsnOf(target))), []);
  });

  test('projects: the brand\'s team is found in an account that holds a hundred before it', async () => {
    const api = fakeSentry(orgWith({ teams: [...OTHERS, TEAM] }));

    const { result } = await runTwice(brandConfig(), api);

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(api.callsTo('createTeam'), []);
  });

  test('projects: five targets are asked for in one request, which names the slug of each', async (t) => {
    const targets = { ...structuredClone(ALL_TARGETS), site: { type: 'web' } };
    const asked = [];
    // The real client's one way out: the global fetch, which has no seam
    t.mock.method(globalThis, 'fetch', async (address) => {
      const { pathname, searchParams } = new URL(address);
      const at = pathname.replace('/api/0', '');
      if (at === '/organizations/') return Response.json([ORG]);
      if (at === '/organizations/fixture-org/teams/') return Response.json([TEAM]);
      if (at === '/organizations/fixture-org/projects/') {
        asked.push(searchParams.get('query'));
        return Response.json(Object.keys(targets).map((target) => projectRecord(target, TITLES[target] ?? 'Fixture Brand - Website')));
      }
      return Response.json(keysFor(/fixture-brand-(\w+)\/keys\/$/.exec(at)[1]));
    });

    const result = await runService(brandConfig({ targets }), { options: { env: { SENTRY_AUTH_TOKEN: 'made-up' } } });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(asked.map((query) => query?.split(' ').toSorted()), [
      ['slug:fixture-brand-backend', 'slug:fixture-brand-desktop', 'slug:fixture-brand-extension', 'slug:fixture-brand-site', 'slug:fixture-brand-web'],
    ]);
  });

  // ─── Names ───────────────────────────────────────────────────────────────────
  for (const [what, world, rename] of [
    ['project', { teams: [TEAM], projects: [projectRecord('web', 'fixture-brand-web')] }, { method: 'updateProject', args: ['fixture-org', 'fixture-brand-web', { name: TITLES.web }] }],
    ['team', { teams: [{ ...TEAM, name: 'fixture-brand' }], projects: [projectRecord('web')] }, { method: 'updateTeam', args: ['fixture-org', 'fixture-brand', { name: TEAM.name }] }],
  ]) {
    test(`projects: a ${what} named as its slug is renamed once, and its slug and the DSN stay`, async () => {
      const api = fakeSentry(orgWith(world));

      const { result, writes, source } = await runTwice(brandConfig({ targets: { web: { type: 'web' } } }), api);

      assert.deepStrictEqual(writes, [rename]);
      assert.strictEqual(result.state.projectMap.web.slug, 'fixture-brand-web');
      assert.ok(source.includes(dsnOf('web')));
    });
  }

  for (const [named, world] of [
    ['made', {}],
    ['renamed', { teams: [{ ...TEAM, name: 'fixture-brand' }], projects: [projectRecord('web', 'fixture-brand-web'), projectRecord('extension', 'fixture-brand-extension')] }],
  ]) {
    test(`projects: a team and projects ${named} for a brand with a long name have a title Sentry takes, its end whole`, async () => {
      const name = 'Fixture Brand of Handmade Paper and Fine Inks';
      const config = brandConfig({ name, targets: { web: { type: 'web' }, extension: { type: 'extension' } } });

      const { result, writes } = await runTwice(config, fakeSentry(orgWith(world)));

      assert.strictEqual(result.status, 'success');
      const titles = writes.map(({ args }) => args.at(-1).name);
      assert.deepStrictEqual(titles.map((title) => title.startsWith('Fixture Brand of ')), [true, true, true], titles.join(', '));
      assert.deepStrictEqual(
        titles.map((title, index) => title.endsWith([' (fixture-brand.test)', ' - Website', ' - Browser Extension'][index])),
        [true, true, true],
        titles.join(', '),
      );
    });
  }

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
    const api = fakeSentry(orgWith({ teams: [TEAM], projects: [projectRecord('web')] }));

    const result = await runService(config, { sentry: api, brandRoot });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(api.mutations(), []);
    assert.strictEqual(result.changes, undefined);
    assert.strictEqual(readConfigSource(brandRoot), configured);
  });

  test('monitoring: a hand-set stale DSN is drift and gets patched', async () => {
    const brandRoot = makeBrandRoot(WRITEBACK_CONFIG);
    const config = brandConfig({
      monitoring: { providers: { sentry: { org: 'fixture-org' } } },
      targets: { web: { type: 'web', monitoring: { providers: { sentry: { dsn: 'https://stale@old.ingest.sentry.io/1' } } } } },
    });
    const api = fakeSentry(orgWith({ teams: [TEAM], projects: [projectRecord('web')] }));

    await runService(config, { sentry: api, brandRoot });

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
    assert.ok(operationsOf(result.warned).includes('projects'));
    assert.deepStrictEqual(api.mutations(), []);
    assert.strictEqual(readConfigSource(brandRoot), WRITEBACK_CONFIG);
  });

  test('monitoring: an ambiguous org is ASKED for and the pick lands in omega.json5', async () => {
    const brandRoot = makeBrandRoot(WRITEBACK_CONFIG);
    const api = fakeSentry({
      ...orgWith({ teams: [TEAM] }),
      getOrganizations: [{ slug: 'org-a' }, { slug: 'org-b', links: { regionUrl: 'https://eu.sentry.io' } }],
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

  test('monitoring: a token that sees NO org has nothing to ask about — the warn stands', async () => {
    const brandRoot = makeBrandRoot(WRITEBACK_CONFIG);
    const api = fakeSentry({ getOrganizations: [] });

    const tty = openTtyPrompt();
    try {
      const result = await runService(brandConfig(), { sentry: api, brandRoot });

      assert.strictEqual(result.status, 'warned');
      assert.strictEqual(result.failed, undefined);
      assert.ok(operationsOf(result.warned).includes('projects'));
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
  test('monitoring: dry run on an empty org mutates nothing, and each change is one "would" line and one planned entry', async (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);
    const brandRoot = makeBrandRoot(WRITEBACK_CONFIG);
    const api = fakeSentry({
      getOrganizations: [ORG],
      getTeams: [],
      getProjects: [],
    });

    const result = await runService(brandConfig(), { sentry: api, brandRoot, options: { dryRun: true } });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual([...new Set(ended(result))], ['planned']);
    for (const target of Object.keys(ALL_TARGETS)) {
      assert.strictEqual(wordsOf(result, 'planned').filter((what) => what.includes(`fixture-brand-${target}`)).length, 1, target);
    }
    assert.deepStrictEqual(unsaid(result, lines), []);
    assert.deepStrictEqual(api.mutations(), []);
    assert.strictEqual(readConfigSource(brandRoot), WRITEBACK_CONFIG);
  });

  test('projects: a dry run over names that do not match is one "would" line for each rename, and sends nothing', async (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);
    const api = fakeSentry(orgWith({
      teams: [{ ...TEAM, name: 'fixture-brand' }],
      projects: Object.keys(ALL_TARGETS).map((target) => projectRecord(target, `fixture-brand-${target}`)),
    }));

    const result = await runService(brandConfig(), { sentry: api, options: { dryRun: true } });

    assert.deepStrictEqual(ended(result, 'projects'), Array(1 + Object.keys(ALL_TARGETS).length).fill('planned'));
    assert.deepStrictEqual(unsaid(result, lines), []);
    assert.deepStrictEqual(api.mutations(), []);
  });
});
