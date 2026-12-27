/**
 * Repo service tests: the two roles the walk owns, against the REAL
 * @omega.js/devkit github-repo module driven by a fake `gh` exec.
 *
 * Nothing about the repo shapes is mocked, so what these prove is the manager's
 * half: which repo each role addresses, what visibility it asks for and why, that
 * Pages never lands on the source repo, what a write GitHub refuses does, and that
 * a dry run mutates nothing.
 *
 * The three org-Actions reads of the runner check come from stubs, since their
 * ANSWERS are the whole point of that step.
 */
const { describe, test, mkTmp, ownEnv, applyEnv, captureConsole, withOrigin } = require('@omega.js/devkit/test');
const assert = require('node:assert/strict');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { CI_FLAGS } = require('@omega.js/devkit/ci');
const { recordTools, NO_RECORDED_TOOLS } = require('@omega.js/devkit/test/recorded-tools');

// The machine registry is per-machine state: this file's fixtures record into a temp home.
require('../../lib/machine-floor.js');

const devkit = require('@omega.js/devkit/github-repo');
const { OPERATIONS } = require('../../../src/config.js');
const service = require('../../../src/services/repo/index.js');
const { createGitHub } = require('../../../src/services/repo/lib/github.js');
const { operationsOf, ended, wordsOf, assertRefusedAlone, wordsAfter, unsaid } = require('../../lib/changes.js');
const { missingPermissionsOf } = require('../../lib/edge-fixture.js');
const { answer, createGh } = require('../../lib/fake-gh.js');

// A token of the shell's would stand in for the sign-in the cases are about
applyEnv(['GH_TOKEN', 'GITHUB_TOKEN']);

// ─── Fixtures ────────────────────────────────────────────────────────────────

const SOURCE = 'fixture-org/fixture-brand-omega';
const WEBSITE = 'fixture-org/fixture-brand-web';

// What the walk writes as each repo's description.
const SOURCE_DESCRIPTION = 'A fixture brand';
const WEBSITE_DESCRIPTION = 'Fixture Brand website (web)';

function brandConfig(extra = {}) {
  return {
    brand: {
      id: 'fixture-brand',
      name: 'Fixture Brand',
      url: 'https://fixture-brand.test',
      description: SOURCE_DESCRIPTION,
    },
    repo: { provider: 'github', owner: 'fixture-org' },
    targets: { web: { type: 'web' } },
    ...extra,
  };
}

/**
 * A brand root on disk: the ONE statement of visibility is its package.json
 * `private` field, so the service reads a real file like a real walk does.
 *
 * @param {boolean} [isPrivate] - The `private` field; omitted writes no key.
 * @returns {string} The brand root.
 */
function brandRoot(isPrivate) {
  const root = mkTmp('omega-repo-');
  jetpack.write(path.join(root, 'package.json'), {
    name: 'fixture-brand',
    ...(isPrivate === undefined ? {} : { private: isPrivate }),
  });
  return root;
}

/**
 * The fake `gh` signed in to an account that sees the fixture org, answering
 * from a small world of repos, branches and pages (test/lib/fake-gh.js).
 *
 * @param {object} [world] - The account keys: `repos`, `pages`, `branches`, `plan`.
 * @returns {function} An execFn for devkit's gh(), carrying `.calls` and `.mutations()`.
 */
function ghWorld(world = {}) {
  return createGh({ user: 'fixture-user', orgs: ['fixture-org'], ...world });
}

// GitHub's own words for a repo this account may not make, and for a setting it may not change
const NO_CREATE = 'GraphQL: fixture-user does not have the correct permissions to execute `CreateRepository` (createRepository)';
const NO_ADMIN = 'gh: Must have admin rights to Repository. (HTTP 403)';

/**
 * The same fake `gh`, on an account GitHub refuses each call to that `isRefused` picks.
 * @param {function} execFn - From ghWorld().
 * @param {function(string[]): boolean} isRefused - Asked with the call's words.
 * @returns {function} An execFn like ghWorld()'s, whose `.calls` leaves the refused ones out.
 */
function refusing(execFn, isRefused) {
  const exec = (file, args, options) => {
    if (!isRefused(args)) return execFn(file, args, options);
    const stderr = `${args[0] === 'repo' ? NO_CREATE : NO_ADMIN}\n`;
    throw Object.assign(new Error(`Command failed: gh ${args.join(' ')}\n${stderr}`), { status: 1, stdout: '', stderr });
  };
  return Object.assign(exec, { calls: execFn.calls, mutations: execFn.mutations });
}

/** Whether a call's words create the repo `slug`. */
const creates = (slug) => (args) => args[0] === 'repo' && args[1] === 'create' && args[2] === slug;

/**
 * The gh api endpoints the run touched, in order.
 * @param {function} execFn - From ghWorld().
 * @returns {string[]} The endpoints.
 */
function endpoints(execFn) {
  return execFn.calls.filter((args) => args[0] === 'api').map((args) => args[1]);
}

/**
 * The service's GitHub client: devkit's real functions bound to the fake exec,
 * plus stubs for the three org-Actions reads.
 *
 * @param {function} execFn - From ghWorld().
 * @param {object} [runners] - { user, groups, repositories }.
 * @returns {object} The client shape src/services/repo/lib/github.js builds.
 */
function client(execFn, runners = {}) {
  const api = {
    // Null is a token GitHub lists no scope for; the cases of `permissions` read a list through the real client
    getScopes: () => null,
    getRepo: (owner, name) => devkit.getRepo(owner, name, { execFn }),
    ensureRepo: (repo, options = {}) => devkit.ensureRepo(repo, { ...options, execFn }),
    getPages: (owner, name) => devkit.getPages(owner, name, { execFn }),
    ensurePages: (pages, options = {}) => devkit.ensurePages(pages, { ...options, execFn, logger: { log: () => {} } }),
    ownerPlan: (owner) => {
      api.planReads += 1;
      return devkit.ownerPlan(owner, { execFn });
    },
    planReads: 0,
    getUser: () => runners.user ?? { type: 'Organization' },
    getRunnerGroups: () => runners.groups ?? { runner_groups: [] },
    getRunnerGroupRepositories: (org, id) => {
      api.groupReads.push([org, id]);
      return runners.repositories ?? { repositories: [] };
    },
    groupReads: [],
  };

  return api;
}

function run(config, api, { root, options = {} } = {}) {
  return service.run({
    brandId: config.brand?.id || 'fixture-brand',
    brandRoot: root || brandRoot(true),
    brandConfig: config,
    brand: { id: config.brand?.id, config, enabledTargets: Object.keys(config.targets || {}), targets: [] },
    targets: [],
    operations: OPERATIONS.repo,
    options,
    serviceData: {},
    githubApi: api,
  });
}

/**
 * The converged world: both repos exist as configured, gh-pages is pushed and
 * Pages serves the site from it.
 * @returns {object} A ghWorld() world.
 */
function convergedWorld() {
  return {
    repos: {
      [SOURCE]: { private: true, homepage: '', description: SOURCE_DESCRIPTION },
      [WEBSITE]: { private: false, homepage: 'https://fixture-brand.test', description: WEBSITE_DESCRIPTION },
    },
    branches: { [WEBSITE]: ['gh-pages'] },
    pages: { [WEBSITE]: { source: { branch: 'gh-pages' }, cname: 'fixture-brand.test' } },
  };
}

// ─── Runners ────────────────────────────────────────────────────

const RUNNERS_LINK = 'https://github.com/organizations/fixture-org/settings/actions/runner-groups';

// A brand whose desktop target signs Windows on the org's self-hosted EV-token
// runner. Public unless a case says otherwise: its package.json is the switch.
function desktopBrand(desktop = {}) {
  return brandConfig({ targets: { web: { type: 'web' }, desktop: { type: 'desktop', ...desktop } } });
}

function publicWorld() {
  const world = convergedWorld();
  world.repos[SOURCE].private = false;
  return world;
}

async function runDesktop(runners, { config = desktopBrand(), isPrivate = false, workflows = {} } = {}) {
  const execFn = ghWorld(publicWorld());
  const api = client(execFn, runners);
  const root = brandRoot(isPrivate);

  // The brand's COMPOSED workflows, where GitHub actually runs them: the repo
  // root's `.github/workflows/`.
  for (const [name, content] of Object.entries(workflows)) {
    jetpack.write(path.join(root, '.github', 'workflows', name), content);
  }

  const result = await run(config, api, { root });

  return { result, api, execFn, root };
}

/**
 * The stand-in `gh` over a small world, for a run on the service's REAL client.
 *
 * @param {object} world - A ghWorld() world.
 * @param {object} [options]
 * @param {string|null} [options.scopes] - What the sign-in's answers list in their headers; null lists none, as for a fine-grained token.
 * @param {Object<string, object>} [options.answers] - By a call's first words, an answer in place of the world's.
 * @returns {{ env: object, ran: function(): string[] }} What recordTools() answers.
 */
function ghEnv(world, { scopes = null, answers = {} } = {}) {
  const account = { user: 'fixture-user', orgs: ['fixture-org'], ...world };
  const roles = [`api repos/${SOURCE}`, `api repos/${WEBSITE}`, `api repos/${WEBSITE}/branches/gh-pages`, `api repos/${WEBSITE}/pages`, 'api orgs/fixture-org'];
  const listed = scopes === null ? '' : `X-Oauth-Scopes: ${scopes}\r\n`;
  const signedIn = { stdout: `HTTP/2.0 200 OK\r\nContent-Type: application/json; charset=utf-8\r\n${listed}\r\n{"login":"fixture-user"}\n` };

  return recordTools({
    gh: {
      ...Object.fromEntries(roles.map((words) => [words, answer(account, words.split(' '))])),
      'api users/fixture-org': { stdout: '{"type":"Organization"}\n' },
      'api user': signedIn,
      'api -i': signedIn,
      'api --include': signedIn,
      ...answers,
    },
  });
}

/**
 * A public desktop brand's run over ghEnv(): for the runner reads that fail,
 * whose status only gh's stderr names.
 *
 * @param {Object<string, object|string>} reads - By endpoint under the org's
 *   `actions/runner-groups`, the JSON body, or the stderr line of a read that fails.
 * @returns {Promise<object>} The run's result.
 */
function runOverGh(reads) {
  const { env } = ghEnv(publicWorld(), {
    answers: Object.fromEntries(Object.entries(reads).map(([endpoint, read]) => [
      `api orgs/fixture-org/actions/runner-groups${endpoint}`,
      typeof read === 'string' ? { status: 1, stderr: `${read}\n` } : { stdout: JSON.stringify(read) },
    ])),
  });

  return run(desktopBrand(), createGitHub({ env }), { root: brandRoot(false) });
}

/** A converged brand's run over ghEnv(), its env handed to the service too: the result, that env and the calls. */
async function runSignedIn(options) {
  const { env, ran } = ghEnv(convergedWorld(), options);

  const result = await run(brandConfig(), createGitHub({ env }), { options: { env } });

  return { env, ran, result };
}

/** The answer to a call GitHub refuses, a line of stderr each. */
const refusedWith = (...stderr) => ({ status: 1, stderr: stderr.map((line) => `${line}\n`).join('') });

/** An org whose one public-serving group is scoped to selected repositories. */
const selectedGroup = (id) => ({ runner_groups: [{ id, name: 'Signers', allows_public_repositories: true, visibility: 'selected' }] });
const FORBIDDEN = 'gh: Resource not accessible by integration (HTTP 403)';
const SERVER_ERROR = 'gh: Internal Server Error (HTTP 500)';

const ALLOWING = { runner_groups: [{ id: 1, name: 'Default', allows_public_repositories: true, visibility: 'all' }] };

/**
 * A workflow file, in the shape the desktop template composes into a brand.
 *
 * @param {string} on - The `on:` block's body, indented two spaces.
 * @param {string} [runsOn] - The sign job's `runs-on:` value.
 * @returns {string} The workflow.
 */
function workflow(on, runsOn = `${'$'}{{ fromJSON('["self-hosted","windows","ev-token"]') }}`) {
  return [
    'name: Build & Release',
    'on:',
    on,
    '',
    'jobs:',
    '  build:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - run: npm run package',
    '  windows-sign:',
    `    runs-on: ${runsOn}`,
    '    steps:',
    '      - run: omega sign-windows',
    '',
  ].join('\n');
}

/**
 * Everything the walk printed, so a case can read the warning LINE rather than
 * only the result it rides in on.
 *
 * @param {import('node:test').TestContext} t - The case whose console is captured.
 * @param {function} body - The run.
 * @returns {Promise<{result: object, lines: string[]}>} The run's result and output.
 */
async function captureRun(t, body) {
  const lines = captureConsole(t);
  return { ...(await body()), lines };
}



// ─── secrets: the manage-lane call of the ONE publisher ──────────────
// The push is a deploy PRECHECK first, and the walk that owns the brand's repos
// runs it too. The transport is devkit's; what these prove is the framing.

/**
 * A brand root with one target, its .env, and the target entry shape the walk
 * hands every service (lib/brand.js discoverTargets).
 *
 * @param {object} input
 * @param {string} input.target - Target type.
 * @param {string} [input.brandEnv] - The brand .env contents.
 * @param {object} [input.extra] - Extra brand config keys.
 * @returns {{ root: string, targets: object[] }}
 */
function brandWithTarget({ target, brandEnv = '', extra = {} }) {
  const root = mkTmp('omega-repo-secrets-');

  jetpack.write(path.join(root, 'package.json'), { name: 'fixture-brand', private: true, workspaces: ['targets/*'] });
  jetpack.write(path.join(root, 'config', 'omega.json5'), JSON.stringify({
    brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
    repo: { provider: 'github', owner: 'fixture-org' },
    targets: { [target]: { type: target } },
    ...extra,
  }));
  jetpack.write(path.join(root, '.env'), brandEnv);

  const targetPath = path.join(root, 'targets', target);
  jetpack.write(path.join(targetPath, 'package.json'), { name: `fixture-brand-${target}`, private: true });

  // A real checkout of the brand's own SOURCE repo: the origin gate the walk's
  // setup and the publisher share reads it, and it agrees.
  withOrigin(root, `https://github.com/${SOURCE}.git`);

  return { root, targets: [{ name: target, dir: `targets/${target}`, path: targetPath, target }] };
}

/** A `gh` that takes every secret it is sent: an execFn whose calls' words land on `.calls`. */
function takesSecrets() {
  const calls = [];
  return Object.assign((file, args) => { calls.push(args); return ''; }, { calls });
}

/**
 * One run of the whole service over a brand root with targets.
 *
 * @param {{ root: string, targets: object[] }} brand - From brandWithTarget().
 * @param {object} [run]
 * @param {function} [run.gh] - The `gh` of the two roles, over the converged world by default.
 * @param {function} [run.send] - The `gh` the secrets go through; none means the one on the env's PATH.
 * @param {object} [run.options] - The run's options.
 * @returns {Promise<object>} The run's result.
 */
function runTargets({ root, targets }, { gh = ghWorld(convergedWorld()), send, options = {} } = {}) {
  return service.run({
    brandId: 'fixture-brand',
    brandRoot: root,
    brandConfig: brandConfig(),
    brand: { id: 'fixture-brand', config: brandConfig(), enabledTargets: ['web'], targets: [] },
    targets,
    operations: OPERATIONS.repo,
    options: { env: ownEnv(CI_FLAGS), ...options },
    serviceData: {},
    githubApi: client(gh),
    ...(send ? { execFn: send } : {}),
  });
}

describe('repo', () => {
  // ─── Setup / skip semantics ──────────────────────────────────────────────────
  test('repo service: a config with no repo block skips, naming repo.owner', async () => {
    const config = brandConfig();
    delete config.repo;

    const result = await run(config, client(ghWorld()));
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /repo\.owner/);
  });

  test('repo service: an owner with no brand.id fails loudly instead of ensuring half an address', async () => {
    const config = brandConfig();
    delete config.brand.id;

    await assert.rejects((() => run(config, client(ghWorld())))(), { message: /brand\.id/ });
  });

  test('repo service: an origin that is not the derived source repo REFUSES before anything is ensured', async () => {
    // A real checkout, with the remote a rename leaves behind: same org, another
    // name, so the owner-only compare this replaced would have walked on and
    // ensured fixture-org/fixture-brand-omega beside the repo origin points at.
    const root = brandRoot(true);
    withOrigin(root, 'https://github.com/fixture-org/fixture-brand-site.git');

    const execFn = ghWorld();

    await assert.rejects((() => run(brandConfig(), client(execFn), { root }))(), (error) => {
        assert.strictEqual(error.message, `origin is fixture-org/fixture-brand-site but config derives ${SOURCE}: fix repo.owner in config/omega.json5 or move the repo`);
        return true;
      });
    assert.deepStrictEqual(execFn.calls, [], 'not one gh call: nothing read, nothing ensured');
  });

  test('repo service: the operations are the look at the sign-in, the two roles, the runner check, then the secrets push', () => {
    // `secrets` is LAST: it publishes into the repos the roles above make.
    assert.deepStrictEqual(OPERATIONS.repo.map((op) => op.name), ['permissions', 'repo', 'website', 'runners', 'secrets']);
  });

  // ─── What the sign-in may do ─────────────────────────────────────────────────
  test('permissions: a sign-in without the workflow scope is a warning with its line, and every other step runs', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);

    const { env, ran, result } = await runSignedIn({ scopes: 'gist, repo' });

    assert.strictEqual(result.status, 'warned');
    assert.deepStrictEqual(operationsOf(result.warned), ['permissions']);
    assert.match(result.warned[0].reason, /^The GitHub sign-in is missing 1 permission/);
    assert.ok(ran().some((command) => command.startsWith(`gh api repos/${WEBSITE}/pages`)), 'the later steps ran');
    const line = 'The GitHub sign-in is missing the permission "workflow": without it omega cannot put the deploy\'s workflow files in the repo. ';
    for (const said of [lines.join('\n'), missingPermissionsOf(t, env)]) {
      assert.ok(said.includes(line) && said.includes('gh auth refresh -h github.com -s workflow'), said);
    }
  });

  for (const [what, scopes] of [
    ['a sign-in that holds the two every brand needs, and neither org scope,', 'repo, workflow'],
    ['a token GitHub lists no scope for', null],
  ]) {
    test(`permissions: ${what} passes, and the summary lists nothing`, { skip: NO_RECORDED_TOOLS }, async (t) => {
      const lines = captureConsole(t, ['log', 'warn', 'error']);

      const { env, result } = await runSignedIn({ scopes });

      assert.deepStrictEqual(wordsAfter('→ ', lines).filter((step) => step === 'permissions'), ['permissions'], 'the step ran');
      assert.strictEqual(result.status, 'success', result.reason);
      assert.strictEqual(missingPermissionsOf(t, env), '');
    });
  }

  for (const [what, stderr, listed] of [
    ['for want of a scope', [NO_ADMIN, 'gh: This API operation needs the "repo" scope. To request it, run:  gh auth refresh -h github.com -s repo'], 1],
    ['because the person is no admin of the repo', [NO_ADMIN], 0],
  ]) {
    test(`repo: a read GitHub refuses ${what} fails the step in GitHub's words, and the summary lists ${listed ? 'the scope' : 'nothing'}`, { skip: NO_RECORDED_TOOLS }, async (t) => {
      captureConsole(t, ['log', 'warn', 'error']);

      const { env, result } = await runSignedIn({ scopes: 'repo, workflow', answers: { [`api repos/${SOURCE}`]: refusedWith(...stderr) } });

      assert.strictEqual(result.failed[0].operation, 'repo');
      assert.match(result.failed[0].reason, /Must have admin rights to Repository/);
      assert.strictEqual(missingPermissionsOf(t, env).split('is missing the permission "repo"').length - 1, listed);
    });
  }

  // ─── The plan (dry run) ──────────────────────────────────────────────────────
  test('dry run: the plan names the private source repo and the public website repo, each as one "would" line and one planned entry, and mutates nothing', async (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);
    const execFn = ghWorld();
    const result = await run(brandConfig(), client(execFn), { options: { dryRun: true } });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(execFn.mutations(), []);

    assert.deepStrictEqual(operationsOf(result.changes), ['repo', 'website']);
    assert.deepStrictEqual(wordsOf(result, 'planned'), [`create ${SOURCE} (private)`, `create ${WEBSITE} (public: free plan)`]);
    assert.deepStrictEqual(unsaid(result, lines), []);
  });

  test('dry run: a private brand on a PAID org plans a private website repo, saying which plan', async () => {
    const execFn = ghWorld({ plan: 'team' });
    const result = await run(brandConfig(), client(execFn), { options: { dryRun: true } });

    assert.strictEqual(wordsOf(result, 'planned')[1], `create ${WEBSITE} (private: fixture-org is on the team plan)`);
  });

  test('dry run: a PUBLIC brand publishes both repos, the plan never asked about', async () => {
    const execFn = ghWorld();
    const api = client(execFn);
    const result = await run(brandConfig(), api, { root: brandRoot(false), options: { dryRun: true } });

    assert.deepStrictEqual(wordsOf(result, 'planned'), [`create ${SOURCE} (public)`, `create ${WEBSITE} (public: the brand is public)`]);
    assert.strictEqual(api.planReads, 0, 'a public brand needs no plan to know the answer');
  });

  test('visibility: a brand root with no `private` key at all is private', async () => {
    const execFn = ghWorld();
    const result = await run(brandConfig(), client(execFn), { root: brandRoot(undefined), options: { dryRun: true } });

    assert.strictEqual(wordsOf(result, 'planned')[0], `create ${SOURCE} (private)`);
  });

  // ─── What GitHub refuses ─────────────────────────────────────────────────────
  test('repo: a source repo GitHub refuses to make fails the step with its reason, the website repo is made, and no secret is sent', async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);
    const gh = refusing(ghWorld(), creates(SOURCE));
    const send = takesSecrets();

    const result = await runTargets(brandWithTarget({ target: 'extension', brandEnv: 'CHROME_CLIENT_ID=client-id\n' }), { gh, send });

    assertRefusedAlone(result, 'repo', /does not have the correct permissions/);
    assert.strictEqual(gh.calls.filter(creates(WEBSITE)).length, 1);
    assert.strictEqual(result.warned, undefined, 'the secrets wait for the repo, and are no warning of their own');
    assert.deepStrictEqual(ended(result, 'secrets'), []);
    assert.deepStrictEqual(send.calls, []);
  });

  test('website: a repo GitHub refuses to make fails the step with its reason, its Pages is not asked for, and the other target\'s repo is made', async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);
    const config = brandConfig({ targets: { web: { type: 'web' }, community: { type: 'web' } } });
    const execFn = refusing(ghWorld({ repos: { [SOURCE]: convergedWorld().repos[SOURCE] } }), creates(WEBSITE));

    const result = await run(config, client(execFn));

    assertRefusedAlone(result, 'website', /does not have the correct permissions/);
    assert.deepStrictEqual(ended(result, 'website'), ['failed', 'made']);
    assert.strictEqual(execFn.calls.filter(creates('fixture-org/fixture-brand-community')).length, 1);
    assert.deepStrictEqual(endpoints(execFn).filter((endpoint) => endpoint.startsWith(`repos/${WEBSITE}/`)), []);
  });

  for (const [what, { step, drift, refused }] of Object.entries({
    'the visibility of the source repo': { step: 'repo', drift: (world) => { world.repos[SOURCE].private = false; }, refused: `repos/${SOURCE}` },
    'the Pages of the website repo': { step: 'website', drift: (world) => { world.pages = {}; }, refused: `repos/${WEBSITE}/pages` },
  })) {
    test(`${step}: ${what} refused fails the step with GitHub's reason, and the secrets are sent`, async (t) => {
      captureConsole(t, ['log', 'warn', 'error']);
      const world = convergedWorld();
      drift(world);
      const send = takesSecrets();

      const result = await runTargets(brandWithTarget({ target: 'extension', brandEnv: 'CHROME_CLIENT_ID=client-id\n' }), {
        gh: refusing(ghWorld(world), (args) => args[1] === refused && args.includes('-X')), send,
      });

      assertRefusedAlone(result, step, /Must have admin rights to Repository/);
      assert.ok(send.calls.some((words) => words.includes('CHROME_CLIENT_ID')), 'the last step ran');
    });
  }

  // ─── The source role ─────────────────────────────────────────────────────────
  test('source: the repo is created private, with no homepage and no initial commit', async () => {
    const execFn = ghWorld();
    const result = await run(brandConfig(), client(execFn));

    assert.deepStrictEqual(ended(result, 'repo'), ['made']);
    const create = execFn.calls.find((args) => args[0] === 'repo' && args[1] === 'create');
    assert.deepStrictEqual(create, ['repo', 'create', SOURCE, '--private', '--description', 'A fixture brand']);
    assert.strictEqual(result.state.repo.fullName, SOURCE);
  });

  test('source: visibility drift is patched back to what the brand root states', async () => {
    const execFn = ghWorld(publicWorld());

    const result = await run(brandConfig(), client(execFn));

    assert.deepStrictEqual(ended(result, 'repo'), ['made']);
    const patch = execFn.calls.find((args) => args.includes('-X') && args[1] === `repos/${SOURCE}`);
    assert.deepStrictEqual(patch, ['api', `repos/${SOURCE}`, '-X', 'PATCH', '-F', 'private=true']);
  });

  test('source: a description that is not the brand\'s is replaced with it, and the change names the new one', async () => {
    const world = convergedWorld();
    world.repos[SOURCE].description = 'Typed by hand on GitHub';
    const execFn = ghWorld(world);

    const result = await run(brandConfig(), client(execFn));

    assert.deepStrictEqual(ended(result), ['made']);
    assert.ok(wordsOf(result, 'made')[0].includes(SOURCE_DESCRIPTION), wordsOf(result, 'made')[0]);
    assert.deepStrictEqual(execFn.mutations(), [['api', `repos/${SOURCE}`, '-X', 'PATCH', '-f', `description=${SOURCE_DESCRIPTION}`]]);
  });

  test('source: Pages still serving the source repo is a warning with the by-hand steps, never a delete', async () => {
    const world = convergedWorld();
    world.pages[SOURCE] = { source: { branch: 'gh-pages' }, cname: 'fixture-brand.test' };
    const execFn = ghWorld(world);

    const result = await run(brandConfig(), client(execFn));

    assert.strictEqual(result.status, 'warned');
    assert.deepStrictEqual(result.warned, [{ operation: 'repo', reason: `${SOURCE} still serves GitHub Pages: the website moved to its own repo` }]);
    assert.deepStrictEqual(execFn.mutations(), [], 'the walk never retires Pages on its own');
  });

  test('source: Pages is never CONFIGURED on the source repo, converged or fresh', async () => {
    const converged = ghWorld(convergedWorld());
    await run(brandConfig(), client(converged));

    const fresh = ghWorld();
    await run(brandConfig(), client(fresh));

    for (const execFn of [converged, fresh]) {
      const sourcePages = execFn.calls.filter((args) => args[1] === `repos/${SOURCE}/pages` && args.includes('-X'));
      assert.deepStrictEqual(sourcePages, []);
    }
  });

  // ─── The website role ────────────────────────────────────────────────────────
  test('website: a fresh repo is created public with the target url, and Pages waits for the first deploy', async () => {
    const execFn = ghWorld();
    const result = await run(brandConfig(), client(execFn));

    const create = execFn.calls.find((args) => args[0] === 'repo' && args[1] === 'create' && args[2] === WEBSITE);
    assert.deepStrictEqual(create, [
      'repo', 'create', WEBSITE, '--public',
      '--description', 'Fixture Brand website (web)',
      '--homepage', 'https://fixture-brand.test',
    ]);
    assert.ok(!create.includes('--add-readme'), 'a repo that holds the built site alone never starts with a commit');

    assert.deepStrictEqual(ended(result, 'website'), ['made'], 'the repo, and no Pages yet');
    assert.deepStrictEqual(endpoints(execFn).filter((endpoint) => endpoint === `repos/${WEBSITE}/pages`), []);
  });

  test('website: once gh-pages exists, Pages is pointed at it and at the target host', async () => {
    const execFn = ghWorld({
      repos: { [SOURCE]: { private: true }, [WEBSITE]: { private: false, homepage: 'https://fixture-brand.test', description: WEBSITE_DESCRIPTION } },
      branches: { [WEBSITE]: ['gh-pages'] },
    });
    const result = await run(brandConfig(), client(execFn));

    assert.deepStrictEqual(ended(result, 'website'), ['made']);
    const post = execFn.calls.find((args) => args[1] === `repos/${WEBSITE}/pages` && args.includes('POST'));
    assert.deepStrictEqual(post, ['api', `repos/${WEBSITE}/pages`, '-X', 'POST', '-f', 'source[branch]=gh-pages', '-f', 'source[path]=/']);
    const domain = execFn.calls.find((args) => args[1] === `repos/${WEBSITE}/pages` && args.includes('PUT'));
    assert.deepStrictEqual(domain, ['api', `repos/${WEBSITE}/pages`, '-X', 'PUT', '-f', 'cname=fixture-brand.test']);
  });

  test('website: two web targets get two repos, one per NAME, off ONE plan read', async () => {
    const config = brandConfig({ targets: { web: { type: 'web' }, community: { type: 'web' } } });
    const execFn = ghWorld();
    const api = client(execFn);

    const result = await run(config, api, { options: { dryRun: true } });

    assert.deepStrictEqual(wordsOf(result, 'planned').slice(1), [
      `create ${WEBSITE} (public: free plan)`,
      'create fixture-org/fixture-brand-community (public: free plan)',
    ]);
    assert.strictEqual(api.planReads, 1, 'the plan is the org\'s, not the target\'s');
  });

  test('website: the second target\'s Pages domain is its OWN subdomain', async () => {
    const config = brandConfig({ targets: { web: { type: 'web' }, community: { type: 'web' } } });
    const execFn = ghWorld({
      repos: {
        [SOURCE]: { private: true },
        [WEBSITE]: { private: false, homepage: 'https://fixture-brand.test' },
        'fixture-org/fixture-brand-community': { private: false, homepage: 'https://community.fixture-brand.test' },
      },
      branches: { 'fixture-org/fixture-brand-community': ['gh-pages'] },
    });

    await run(config, client(execFn));

    const domain = execFn.calls.find((args) => args[1] === 'repos/fixture-org/fixture-brand-community/pages' && args.includes('PUT'));
    assert.deepStrictEqual(domain, ['api', 'repos/fixture-org/fixture-brand-community/pages', '-X', 'PUT', '-f', 'cname=community.fixture-brand.test']);
  });

  // a project site's url IS its Pages address, so the walk has no custom
  // domain to claim. The derivation is @omega.js/config's ONE `pagesHost`, the
  // same one the web deploy writes its CNAME file from: claiming
  // `<owner>.github.io` here would take the site off the address it serves at.
  test('website: a *.github.io brand claims NO custom domain', async () => {
    const config = brandConfig();
    config.brand.url = 'https://fixture-org.github.io/fixture-brand-web/';
    const execFn = ghWorld({
      repos: { [SOURCE]: { private: true }, [WEBSITE]: { private: false, homepage: 'https://fixture-org.github.io/fixture-brand-web/', description: WEBSITE_DESCRIPTION } },
      branches: { [WEBSITE]: ['gh-pages'] },
    });

    const result = await run(config, client(execFn));

    assert.deepStrictEqual(ended(result, 'website'), ['made'], 'the branch');
    const domain = execFn.calls.find((args) => args[1] === `repos/${WEBSITE}/pages` && args.includes('PUT'));
    assert.strictEqual(domain, undefined, 'no cname is ever PUT for a project site');
  });

  test('website: a brand with no web target owns no website repo', async () => {
    const execFn = ghWorld();
    const result = await run(brandConfig({ targets: { backend: { type: 'backend' } } }), client(execFn));

    assert.deepStrictEqual(operationsOf(result.changes), ['repo']);
    assert.deepStrictEqual(endpoints(execFn).filter((endpoint) => endpoint.includes('-web')), []);
  });

  // ─── Idempotency ─────────────────────────────────────────────────────────────
  test('a fully converged brand is a zero-mutation no-op', async () => {
    const execFn = ghWorld(convergedWorld());
    const result = await run(brandConfig(), client(execFn));

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(execFn.mutations(), []);
    assert.strictEqual(result.changes, undefined);
  });

  test('runners: an org group that allows public repositories passes', async () => {
    const { result, api } = await runDesktop({
      groups: { runner_groups: [{ id: 1, name: 'Default', allows_public_repositories: true, visibility: 'all' }] },
    });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(result.output.runners.group, 'Default');
    assert.deepStrictEqual(api.groupReads, [], 'visibility all already answers for every repo');
  });

  test('runners: a selected-repositories group that lists the SOURCE repo passes', async () => {
    const { result, api } = await runDesktop({
      groups: { runner_groups: [{ id: 7, name: 'Signers', allows_public_repositories: true, visibility: 'selected' }] },
      repositories: { repositories: [{ name: 'fixture-brand-omega', full_name: SOURCE }] },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(api.groupReads, [['fixture-org', 7]]);
    assert.strictEqual(result.output.runners.group, 'Signers');
  });

  test('runners: a selected-repositories group without the source repo FAILS the walk', async () => {
    const { result } = await runDesktop({
      groups: { runner_groups: [{ id: 7, name: 'Signers', allows_public_repositories: true, visibility: 'selected' }] },
      repositories: { repositories: [{ name: 'other-omega', full_name: 'fixture-org/other-omega' }] },
    });

    assert.strictEqual(result.status, 'error');
    assert.match(result.error, /Signers/);
    assert.ok(result.error.includes(SOURCE));
    assert.ok(result.error.includes(RUNNERS_LINK));
    assert.deepStrictEqual(result.failed, [{ operation: 'runners', reason: result.error }]);
  });

  test('runners: a later allowing group serves the repo when an earlier selected group leaves it out', async () => {
    const { result, api } = await runDesktop({
      groups: {
        runner_groups: [
          { id: 7, name: 'Signers', allows_public_repositories: true, visibility: 'selected' },
          { id: 2, name: 'Default', allows_public_repositories: true, visibility: 'all' },
        ],
      },
      repositories: { repositories: [] },
    });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(result.output.runners.group, 'Default');
    assert.deepStrictEqual(api.groupReads, [['fixture-org', 7]]);
  });

  test('runners: a token without the scope to read a group\'s repositories warns with the link', async () => {
    const result = await runOverGh({ '': selectedGroup(7), '/7/repositories?per_page=100': FORBIDDEN });

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(result.warned.at(-1).operation, 'runners');
    assert.ok(result.output.runners.unreadable.includes(RUNNERS_LINK));
  });

  test('runners: a repositories read that fails for any other reason is an error, never "check it by hand"', async () => {
    // The second group's own id is a 404, which is no status
    for (const id of [7, 404]) {
      const result = await runOverGh({ '': selectedGroup(id), [`/${id}/repositories?per_page=100`]: SERVER_ERROR });

      assert.strictEqual(result.status, 'error', `group ${id}`);
      assert.match(result.error, /HTTP 500/);
    }
  });

  test('runners: no group allowing public repositories FAILS the walk, naming the checkbox and the link', async () => {
    const { result } = await runDesktop({
      groups: { runner_groups: [{ name: 'Default', allows_public_repositories: false }] },
    });

    assert.strictEqual(result.status, 'error');
    assert.match(result.error, /Allow public repositories/);
    assert.ok(result.error.includes(RUNNERS_LINK));
  });

  test('runners: a personal-account owner has no runner groups to read', async () => {
    const { result } = await runDesktop({ user: { type: 'User' } });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(result.output.runners.skipped, 'owner is not an organization');
  });

  test('runners: a token without the scope to read the groups warns with the link', async () => {
    const result = await runOverGh({ '': FORBIDDEN });

    assert.strictEqual(result.status, 'warned');
    assert.ok(result.output.runners.unreadable.includes(RUNNERS_LINK));
  });

  test('runners: a cloud Windows signer never touches the org runner groups', async () => {
    const { result } = await runDesktop({}, { config: desktopBrand({ platforms: { windows: { signing: { strategy: 'cloud' } } } }) });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(result.output.runners.skipped, 'Windows signing strategy is cloud');
  });

  test('runners: the signing strategy is read off the desktop-TYPED entry, whatever it is named', async () => {
    const config = brandConfig({
      targets: { web: { type: 'web' }, app: { type: 'desktop', platforms: { windows: { signing: { strategy: 'cloud' } } } } },
    });
    const { result } = await runDesktop({}, { config });

    assert.strictEqual(result.output.runners.skipped, 'Windows signing strategy is cloud', 'the entry named `app` is the desktop target');
  });

  test('runners: a PRIVATE brand and a brand with no desktop target both skip', async () => {
    const priv = await runDesktop({}, { isPrivate: true });
    assert.strictEqual(priv.result.output.runners.skipped, 'repo is private');

    const noDesktop = await runDesktop({}, { config: brandConfig() });
    assert.strictEqual(noDesktop.result.output.runners.skipped, 'no desktop target');
  });

  // ─── runners: the stray-trigger warning ───────────────────────────────
  // The org runner group says whether a dispatch REACHES the self-hosted signer;
  // this says what ELSE could reach it. A workflow with a job on the box may fire
  // on a dispatch and nothing else.
  test('runners: a push trigger in a workflow that targets a self-hosted runner warns, naming the file and the trigger', async (t) => {
    const { result, lines } = await captureRun(t, () => runDesktop(
      { groups: ALLOWING },
      { workflows: { 'desktop-build.yml': workflow('  workflow_dispatch:\n  push:\n    branches: [main]') } },
    ));

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(result.warned.at(-1).operation, 'runners');
    assert.deepStrictEqual(result.output.runners.strayTriggers, [{ file: 'desktop-build.yml', trigger: 'push' }]);
    // The group answer rides along: the two checks never overwrite each other.
    assert.strictEqual(result.output.runners.group, 'Default');

    const warning = lines.find((line) => line.includes('desktop-build.yml') && line.includes('push'));
    assert.ok(warning, 'one line naming the file and the trigger');
    assert.match(warning, /self-hosted/);
  });

  test('runners: a pull_request trigger is warned on too, and both are named at once', async (t) => {
    const { result } = await captureRun(t, () => runDesktop(
      { groups: ALLOWING },
      { workflows: { 'desktop-build.yml': workflow('  push:\n  pull_request:\n  workflow_dispatch:') } },
    ));

    assert.strictEqual(result.status, 'warned');
    assert.deepStrictEqual(result.output.runners.strayTriggers, [
      { file: 'desktop-build.yml', trigger: 'push' },
      { file: 'desktop-build.yml', trigger: 'pull_request' },
    ]);
    assert.match(result.warned.at(-1).reason, /desktop-build\.yml \(push\), desktop-build\.yml \(pull_request\)/);
  });

  test('runners: the dispatch-only workflows a brand actually composes warn about nothing', async (t) => {
    const { result } = await captureRun(t, () => runDesktop(
      { groups: ALLOWING },
      { workflows: { 'desktop-build.yml': workflow('  workflow_dispatch:') } },
    ));

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(result.output.runners.group, 'Default');
    assert.strictEqual(result.output.runners.strayTriggers, undefined);
  });

  test('runners: a push trigger on a HOSTED-runner workflow is nobody\'s emergency', async (t) => {
    const { result } = await captureRun(t, () => runDesktop(
      { groups: ALLOWING },
      { workflows: { 'web-build.yml': workflow('  push:\n  workflow_dispatch:', 'ubuntu-latest') } },
    ));

    assert.strictEqual(result.status, 'success');
  });

  test('runners: a trigger with a trailing COMMENT is still a stray trigger', async (t) => {
    const { result } = await captureRun(t, () => runDesktop(
      { groups: ALLOWING },
      { workflows: { 'desktop-build.yml': workflow('  workflow_dispatch:\n  push: # only main, for now') } },
    ));

    assert.strictEqual(result.status, 'warned');
    assert.deepStrictEqual(result.output.runners.strayTriggers, [{ file: 'desktop-build.yml', trigger: 'push' }]);
  });

  test('runners: a FLOW-style trigger is still a stray trigger', async (t) => {
    const { result } = await captureRun(t, () => runDesktop(
      { groups: ALLOWING },
      { workflows: { 'desktop-build.yml': workflow('  workflow_dispatch:\n  push: { branches: [main] }') } },
    ));

    assert.strictEqual(result.status, 'warned');
    assert.deepStrictEqual(result.output.runners.strayTriggers, [{ file: 'desktop-build.yml', trigger: 'push' }]);
  });

  test('runners: the QUOTED `"on":` key reads like the bare one', async (t) => {
    // YAML 1.1 reads a bare `on` as the boolean true, so a quoted key is a
    // spelling a real workflow carries, not a curiosity.
    const quoted = workflow('  workflow_dispatch:\n  push:').replace(/^on:$/m, '"on":');

    const { result } = await captureRun(t, () => runDesktop(
      { groups: ALLOWING },
      { workflows: { 'desktop-build.yml': quoted } },
    ));

    assert.strictEqual(result.status, 'warned');
    assert.deepStrictEqual(result.output.runners.strayTriggers, [{ file: 'desktop-build.yml', trigger: 'push' }]);
  });

  test('runners: a stray trigger never softens the runner-group ERROR it rides with', async (t) => {
    const { result } = await captureRun(t, () => runDesktop(
      { groups: { runner_groups: [{ name: 'Default', allows_public_repositories: false }] } },
      { workflows: { 'desktop-build.yml': workflow('  push:') } },
    ));

    assert.strictEqual(result.status, 'error');
    assert.match(result.error, /Allow public repositories/);
  });

  test('secrets: a dry run says the plan once and the target\'s key NAMES once, never the sender\'s own line beside them, and issues no gh call', async (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);
    const send = takesSecrets();

    const result = await runTargets(brandWithTarget({ target: 'extension', brandEnv: 'CHROME_CLIENT_ID=client-id\n' }), {
      send, options: { dryRun: true, env: ownEnv(CI_FLAGS) },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(ended(result), ['planned']);
    assert.deepStrictEqual(unsaid(result, lines), []);
    assert.deepStrictEqual(wordsAfter('Dry run: would ', lines).filter((words) => words.includes('secret')), wordsOf(result, 'planned'), lines.join('\n'));
    assert.strictEqual(lines.filter((line) => line.includes('CHROME_CLIENT_ID')).length, 1, lines.join('\n'));
    assert.deepStrictEqual(send.calls, [], 'a dry run sends nothing');
  });

  test('secrets: a REFUSED target is the operation\'s error, with the key and its fix', async (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);
    const send = takesSecrets();

    // Apple signing declared, no signing tree: the mac set is required and the
    // cascade cannot value it, so the publisher refuses and publishes nothing.
    const result = await runTargets(brandWithTarget({
      target: 'desktop',
      brandEnv: 'CSC_KEY_PASSWORD=pw\n',
      extra: { certificates: { providers: { apple: { teamId: 'TEAMTEST12' } } } },
    }), { send });

    assert.strictEqual(result.status, 'error');
    assert.deepStrictEqual(operationsOf(result.failed), ['secrets']);
    const printed = lines.join('\n');
    assert.match(printed, /CSC_LINK/);
    assert.match(printed, /omega manage --service certificates/);
    assert.deepStrictEqual(send.calls, [], 'a refusal publishes nothing');
  });

  test('secrets: a key gh refuses is the operation\'s error, naming the target, the key and the reason, and the next target is still sent', { skip: NO_RECORDED_TOOLS }, async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);
    const { root, targets } = brandWithTarget({
      target: 'extension',
      brandEnv: 'CHROME_CLIENT_ID=client-fixture\nMY_KEY=own-fixture\n',
      extra: { targets: { extension: { type: 'extension' }, web: { type: 'web' } } },
    });
    const web = path.join(root, 'targets', 'web');
    jetpack.write(path.join(web, 'package.json'), { name: 'fixture-brand-web', private: true });
    const { env: { PATH }, ran } = recordTools({ gh: { 'secret set CHROME_CLIENT_ID': { status: 1, stderr: 'HTTP 403: no access' } } });

    const result = await runTargets({ root, targets: [...targets, { name: 'web', dir: 'targets/web', path: web, target: 'web' }] }, {
      options: { env: { ...ownEnv(CI_FLAGS), PATH } },
    });

    assertRefusedAlone(result, 'secrets', /HTTP 403: no access/);
    const [{ what, reason }, ...others] = result.changes.filter(({ status }) => status === 'failed');
    assert.deepStrictEqual(others, []);
    for (const named of ['extension', 'CHROME_CLIENT_ID']) assert.ok(`${what}: ${reason}`.includes(named), `${what}: ${reason}`);
    assert.strictEqual(ran().filter((command) => command.startsWith(`gh secret set MY_KEY --repo ${SOURCE}`)).length, 2, 'the refused target\'s other key, and the next target\'s');
  });
});
