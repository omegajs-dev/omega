/**
 * `omega deploy` takes ONE lane, the same one every OMEGA target takes. The
 * DEFAULT is a dispatch of the brand's composed backend workflow: the runner
 * then runs this very verb with `--direct`, the firebase lane (license verdict,
 * stage, local-package staging, `firebase deploy`, public-invoker IAM).
 *
 * The bare verb dispatches and stages nothing; `--direct` is the firebase lane,
 * unchanged; a brand monorepo's target dispatches the composed
 * `backend-deploy.yml` at the brand root. Offline by construction: `--dry-run`
 * sends nothing, and the `firebase` and `gcloud` on PATH are stand-ins that note how they were run.
 */
const fs = require('node:fs');
const path = require('node:path');

const powertools = require('node-powertools');
const frameworkPackage = require('../../../package.json');

const DEPLOY = require.resolve('../../../dist/cli/commands/deploy.js');
const DeployCommand = require(DEPLOY);
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, captureConsole, assertStubsLoaded } = require('@omega.js/backend/test');
const { recordTools, NO_RECORDED_TOOLS } = require('../../../dist/vendor/devkit/test/recorded-tools.js');
const { CI_FLAGS } = require('../../../dist/vendor/devkit/ci.js');

// The vendored devkit the command loads: the SAME instances, by the path the
// prepare rewrite gave its requires.
const devkitDeploy = require('../../../dist/vendor/devkit/deploy.js');
const devkitFollow = require('../../../dist/vendor/devkit/deploy-follow.js');
const devkitRecord = require('../../../dist/vendor/devkit/deploy-record.js');
const attachLogFile = require('../../../dist/vendor/devkit/attach-log-file.js');

// The verb's OWN precheck module, wrapped rather than replaced below, so a run
// records whether the network half was entered at all.
const backendPrecheck = require('../../../dist/cli/utils/deploy-precheck.js');

/**
 * A backend target on disk, in a brand that names its GitHub repo.
 *
 * @param {object} [options] - `brandRoot: true` nests the target under a brand;
 *   `version` is that brand root's number, which every target follows.
 *   The target stays at 0.0.0, so a different number here is a DRIFTED brand.
 *   `shared: true` is a brand pointed at a cloud project several brands own
 *   (`cloud.shared`).
 * @returns {{ root: string, dir: string }} The staged tree.
 */
function targetDir({ brandRoot, version = '0.0.0', shared } = {}) {
  const root = fs.realpathSync(mkTmp('omega-deploy-lane-'));
  const config = JSON.stringify({
    brand: { id: 'fixture', name: 'Fixture Brand', url: 'https://fixture.test' },
    repo: { provider: 'github', owner: 'Fixture-Org' },
    ...(shared ? { cloud: { shared: true } } : {}),
    targets: { backend: { type: 'backend' } },
  });

  // A brand monorepo puts the config at the BRAND root and the target under
  // targets/; a standalone target carries its own.
  const dir = brandRoot ? path.join(root, 'targets', 'backend') : root;
  fs.mkdirSync(path.join(brandRoot ? root : dir, 'config'), { recursive: true });
  fs.writeFileSync(path.join(brandRoot ? root : dir, 'config', 'omega.json5'), config);

  // The brand root's version is the one every target follows: a deploy reads
  // it before either lane, so the fixture carries one like a real brand.
  if (brandRoot) {
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'fixture-brand', version, private: true }));
  }

  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  // The peers declared, so the verb's alignment step installs nothing here
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'fixture-backend', version: '0.0.0', dependencies: frameworkPackage.peerDependencies }));
  fs.writeFileSync(path.join(dir, 'src', 'index.js'), '// fixture backend entry\n');

  return { root, dir };
}

/** Run the command as on a laptop, over stand-in cloud tools, with its console captured and what it ran of those tools in `shell`. */
async function runDeploy(t, dir, argv) {
  const lines = captureConsole(t);
  const { env: { PATH }, ran } = recordTools({ firebase: {}, gcloud: {}, gh: {} });
  const env = { ...ownEnv(CI_FLAGS), PATH };
  // The verb pushes a tee onto this process' writers, taken off at the case's end
  t.after(attachLogFile.mark());
  const start = lines.length;

  const exitCode = await new DeployCommand({ firebaseProjectPath: dir, argv: { _: [], ...argv }, options: {}, env }).execute();
  return { output: lines.slice(start).join('\n'), shell: ran(), exitCode };
}

/**
 * Run the verb with the dispatch, the token read's `gh` shell-out and the
 * follower mocked for the case, so a REAL dispatch lane runs with nothing on
 * the network. The command DESTRUCTURES its devkit imports at load, so it is
 * dropped from the cache and re-required inside the mocks.
 *
 * @param {object} t - The case's context.
 * @param {string} dir - The staged target dir.
 * @param {Function} follower - What `followRun` does for this run.
 * @param {object} [argv] - Extra argv for this run (the fan-out's `--snapshot`).
 * @returns {Promise<{ sent: object[], followed: object[], prechecked: object[], error: Error|null, lines: string[] }>} The run's record.
 */
async function runFollowedDeploy(t, dir, follower, argv = {}) {
  const followed = [];
  const sent = [];
  const prechecked = [];
  const realPrecheck = backendPrecheck.deployPrecheck;
  const realResolveToken = devkitDeploy.resolveToken;
  const mocks = [
    // Recorded, not stubbed: the precheck still runs exactly as it would, and a
    // run that never entered it is visible as an empty list.
    [backendPrecheck, 'deployPrecheck', async (args) => {
      prechecked.push(args);
      return realPrecheck(args);
    }],
    [devkitDeploy, 'deployViaDispatch', async (args) => {
      sent.push(args);
      // The executor's own answer shape, the `sha` included: it is what the
      // verb labels the dispatch with and what it holds the followed run's
      // head to, so a stub that dropped it hid both.
      return {
        plan: { runsUrl: 'https://github.com/Fixture-Org/fixture-omega/actions' },
        dispatched: true,
        sha: args.snapshot || null,
        lane: args.snapshot ? { mode: 'snapshot', ref: 'main' } : { mode: 'push', ref: 'main' },
      };
    }],
    // The real read of the env it is handed; only its last resort, the
    // `gh auth token` shell-out, answers 'tok' here instead of the machine's gh.
    [devkitDeploy, 'resolveToken', (options) => realResolveToken({ ...options, execFn: () => 'tok' })],
    [devkitRecord, 'recordDeploy', () => {}],
    [devkitFollow, 'followRun', async (args) => {
      followed.push(args);
      return follower(args);
    }],
  ];
  assertStubsLoaded(DEPLOY, mocks.map(([module]) => module));

  const restore = mocks.map(([module, key, value]) => t.mock.method(module, key, value).mock);

  const lines = captureConsole(t);
  const start = lines.length;
  delete require.cache[DEPLOY];
  // The verb tees this process' writers: hand them back before the next case
  // prints through a fixture that is about to be gone.
  const restoreTee = attachLogFile.mark();

  let error = null;
  try {
    const Command = require(DEPLOY);
    // As on a laptop: the verb's log is declined under CI. A shell with no
    // GitHub token of its own, so the machine's never answers for a case.
    await new Command({ firebaseProjectPath: dir, argv: { _: [], secrets: false, ...argv }, options: {}, env: ownEnv([...CI_FLAGS, 'GH_TOKEN', 'GITHUB_TOKEN']) }).execute();
  } catch (e) {
    error = e;
  } finally {
    restoreTee();
    restore.forEach((mock) => mock.restore());
    delete require.cache[DEPLOY];
  }

  return { sent, followed, prechecked, error, lines: lines.slice(start) };
}

describe('deploy lane: the default is a CI dispatch, --direct is the firebase deploy', () => {
  test('the bare verb dispatches the workflow and stages nothing', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const { dir } = targetDir();

    // `--no-secrets` keeps the precheck (a `gh` call) out of a unit run;
    // the dry run below sends nothing either way.
    const run = await runDeploy(t, dir, { dryRun: true, secrets: false });

    assert.match(run.output, /DRY RUN/, 'a dry run prints the plan it would send');
    assert.match(run.output, /actions\/workflows\/deploy\.yml\/dispatches/, 'the plan names the backend workflow');
    assert.match(run.output, /Fixture-Org\/fixture-omega/, 'it dispatches on the brand repo the config names');
    assert.deepStrictEqual(run.shell, [], 'a dispatch runs no firebase command of its own');
    assert.strictEqual(fs.existsSync(path.join(dir, 'dist')), false, 'nothing is staged here: the runner stages from its own checkout');
  });

  test('inside a brand the dispatch names the COMPOSED workflow, the only one GitHub runs', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const { root, dir } = targetDir({ brandRoot: true });
    const run = await runDeploy(t, dir, { dryRun: true, secrets: false });

    assert.match(run.output, /actions\/workflows\/backend-deploy\.yml\/dispatches/, 'the composed name is what the brand root carries');
    assert.strictEqual(fs.existsSync(path.join(root, '.github', 'workflows', 'backend-deploy.yml')), true, 'the verb composes it on the way past, so the dispatch can never name a file that is not there');
  });

  test('a gcloud failure under CI FAILS the deploy by name instead of being swallowed', async (t) => {
    const { dir } = targetDir();
    const lines = captureConsole(t);

    // The runner's shape: a project to fix bindings on, and a gcloud that
    // cannot answer (not installed, or authenticated for nobody). On a
    // laptop that stays silent; in CI the workflow set gcloud up itself, so
    // the failure is the deploy's and the run goes red by name.
    fs.writeFileSync(path.join(dir, '.firebaserc'), JSON.stringify({ projects: { default: 'fixture-project' } }));
    t.mock.method(powertools, 'execute', async () => { throw new Error('gcloud: command not found'); });

    const on = (env) => new DeployCommand({ firebaseProjectPath: dir, argv: { _: [] }, options: {}, env });

    await assert.rejects(on({ ...ownEnv(CI_FLAGS), CI: 'true' }).ensurePublicInvoker(), (error) => /gcloud: command not found/.test(error.message) && /403/.test(error.message), 'CI fails with what broke and what it costs');

    lines.length = 0;
    await on(ownEnv(CI_FLAGS)).ensurePublicInvoker();

    assert.strictEqual(lines.join('\n'), '', 'a laptop stays as quiet as it was');
  });

  test('--direct --dry-run prints the plan and deploys nothing, like the other three', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const { dir } = targetDir();
    const run = await runDeploy(t, dir, { direct: true, dryRun: true });

    assert.match(run.output, /DRY RUN, would run: firebase deploy/, 'the plan names the command');
    assert.deepStrictEqual(run.shell, [], 'and nothing shells out');
    assert.strictEqual(fs.existsSync(path.join(dir, 'dist')), false, 'nothing is staged for a dry run');
  });

  test('--direct is the firebase deploy, unchanged', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const { dir } = targetDir();
    const run = await runDeploy(t, dir, { direct: true });

    assert.ok(run.shell.some((command) => command.startsWith('firebase deploy')), `--direct runs the deploy itself (ran: ${run.shell.join(', ')})`);
    assert.strictEqual(fs.existsSync(path.join(dir, 'dist', 'index.js')), true, 'and stages the upload first');
  });

  // A brand may declare codebases of its own beside the backend's, in any order
  test('--direct packs local packages into the staged dist/, never into another functions codebase', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const { dir } = targetDir();
    fs.writeFileSync(path.join(dir, 'firebase.json'), JSON.stringify({
      hosting: { public: 'dist/public' },
      functions: [{ source: 'other', codebase: 'other' }, { source: 'dist', codebase: 'default' }],
    }));
    // A local dependency with no package.json, so the pack stops naming it
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ ...manifest, dependencies: { ...manifest.dependencies, '@fixture/broken': 'file:./broken' } }));
    fs.mkdirSync(path.join(dir, 'broken'));
    fs.mkdirSync(path.join(dir, 'other'));
    fs.writeFileSync(path.join(dir, 'other', 'package.json'), JSON.stringify({ name: 'other', version: '1.0.0' }));

    await assert.rejects(runDeploy(t, dir, { direct: true }), { message: /Local dependency @fixture\/broken has no package\.json/ });
  });

  // The local scaffold belongs to every lane: web, desktop and extension all run
  // it before they split on `--direct`, and this verb's own header says every run
  // starts with it.
  test('--direct runs the local scaffold too, exactly as the other three targets do', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const { dir } = targetDir();

    // A dry run: the scaffold is local and writes what a real run writes,
    // and nothing else about this lane reaches a shell.
    const run = await runDeploy(t, dir, { direct: true, dryRun: true });

    assert.strictEqual(fs.existsSync(path.join(dir, '.github', 'workflows', 'deploy.yml')), true, 'the scaffold composed this target\'s workflow on the way past');
    assert.deepStrictEqual(run.shell, [], 'and the lane still sends nothing');
  });

  // A dispatch is no answer on its own: a run that goes red minutes later
  // must not leave the deploy reported green.
  test('a dispatched deploy FOLLOWS its run, and a red run fails the verb', async (t) => {
    const { dir } = targetDir({ brandRoot: true });
    const green = await runFollowedDeploy(t, dir, async () => ({ run: {}, conclusion: 'success' }));

    assert.strictEqual(green.error, null, green.error && green.error.message);

    // The dispatch address is devkit's ONE helper's: the repo the brand's
    // config names, and the per-target workflow the scaffold composed at the
    // brand root.
    assert.strictEqual(green.sent.length, 1);
    assert.deepStrictEqual({ owner: green.sent[0].owner, repo: green.sent[0].repo, workflow: green.sent[0].workflow }, { owner: 'Fixture-Org', repo: 'fixture-omega', workflow: 'backend-deploy.yml' });

    assert.strictEqual(green.followed.length, 1, 'the run is followed, not just dispatched');
    assert.strictEqual(green.followed[0].owner, 'Fixture-Org');
    assert.strictEqual(green.followed[0].repo, 'fixture-omega');
    assert.strictEqual(green.followed[0].workflow, 'backend-deploy.yml', 'the composed name the dispatch itself used');
    assert.strictEqual(green.followed[0].token, 'tok');
    assert.ok(green.followed[0].since instanceof Date, 'the instant read before the dispatch');
    assert.strictEqual(fs.existsSync(path.join(dir, 'logs', 'deploy.log')), true, 'the whole verb tees logs/deploy.log');

    const red = await runFollowedDeploy(t, dir, async () => {
      throw new Error('backend-deploy.yml concluded failure: https://github.com/Fixture-Org/fixture-omega/actions/runs/7');
    });

    assert.match(red.error && red.error.message, /concluded failure/, 'a red run is the verb failing');
    assert.match(red.error.message, /actions\/runs\/7/, 'with the run to look at');
  });

  // The brand root pushes the snapshot ONCE and hands every target of the run
  // the sha, so this verb dispatches against it and pushes nothing. The flag
  // is the root's word to the verb, never typed by a human.
  test('--snapshot=<sha> reaches the executor as the run\'s snapshot', async (t) => {
    const { dir } = targetDir({ brandRoot: true });
    const run = await runFollowedDeploy(
      t,
      dir,
      async () => ({ run: {}, conclusion: 'success' }),
      { snapshot: 'abc1234567890' },
    );

    assert.strictEqual(run.error, null, run.error && run.error.message);
    assert.strictEqual(run.sent.length, 1);
    assert.strictEqual(run.sent[0].snapshot, 'abc1234567890');

    // And the sha the executor answers with is what the run is BOTH labelled
    // with and held to: the dispatch line names it, and the follower refuses a
    // run whose head is anything else.
    assert.ok(run.lines.join('\n').includes('Dispatched backend-deploy.yml (snapshot lane, ref main @ abc1234)'), `the dispatch line names the snapshot sha (printed: ${run.lines.join('\n')})`);
    assert.strictEqual(run.followed.length, 1);
    assert.strictEqual(run.followed[0].headSha, 'abc1234567890');
  });

  // The web, desktop and extension deploys read their GitHub token from the
  // project's .env; the workflow lane here loads the same cascade first.
  test('a backend used alone hands the dispatch the GH_TOKEN its root .env holds', async (t) => {
    const { dir } = targetDir();
    fs.writeFileSync(path.join(dir, '.env'), 'GH_TOKEN="root-gh-token"\n');

    const run = await runFollowedDeploy(t, dir, async () => ({ run: {}, conclusion: 'success' }));

    assert.strictEqual(run.error, null, run.error && run.error.message);
    assert.strictEqual(run.sent.length, 1, 'the workflow is dispatched');
    // The verb hands the dispatch its env, which reads the token from it; compared as a
    // yes or no, since a failure would print whatever token the env holds
    assert.strictEqual(run.sent[0].env.GH_TOKEN === 'root-gh-token', true, 'the env the dispatch is handed holds the token the root .env holds');
  });

  test('a target whose version drifted from the brand root is refused, before either lane', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const { dir } = targetDir({ brandRoot: true, version: '0.0.3' });

    // The check is a READ, so it sits ahead of the lane split: neither the
    // dispatch (which would push secrets) nor `--direct` may ship a target
    // carrying a number the brand never released.
    for (const argv of [{ dryRun: true, secrets: false }, { direct: true, dryRun: true }]) {
      await assert.rejects(runDeploy(t, dir, argv), (error) => {
        assert.strictEqual(error.refusal, true, 'a refusal prints its message alone');
        assert.match(error.message, /targets\/backend is 0\.0\.0 but the brand is 0\.0\.3/, 'names the target and both numbers');
        assert.match(error.message, /omega bump/, 'and the fix');
        return true;
      });
    }
  });

  // A shared cloud project belongs to several brands at once, so no brand
  // deploys into it. An intentional SKIP, in the shape every other
  // intentional skip in this lane takes: one line, exit 0, nothing run.
  test('cloud.shared: true skips the deploy on every lane, exit 0', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const { dir } = targetDir({ shared: true });

    // The dispatch lane, the direct lane (what CI runs) and a dry run of
    // it: one answer for all three, because the project is the reason.
    for (const argv of [{ dryRun: true, secrets: false }, { direct: true }, { direct: true, dryRun: true }]) {
      const run = await runDeploy(t, dir, argv);
      const printed = run.output.split('\n').filter((line) => line.trim());

      assert.match(run.output, /Skipping the backend deploy/, `the skip names itself (argv: ${JSON.stringify(argv)})`);
      assert.match(run.output, /cloud\.shared is true/, 'and the key that decided it');
      assert.strictEqual(printed.length, 1, `and nothing else is printed (printed: ${run.output})`);
      assert.deepStrictEqual(run.shell, [], 'no firebase, no gcloud, no shell at all');
      assert.strictEqual(fs.existsSync(path.join(dir, 'dist')), false, 'nothing is staged for a deploy that will not happen');
      assert.strictEqual(run.exitCode, undefined, 'a skip is not a refusal: the verb answers no failure code');
    }
  });

  // The same skip, watched from the network seams: the gate sits ahead of the
  // precheck, so a shared project never pushes its secrets and never
  // dispatches a workflow that would deploy into the shared project.
  test('a shared project runs no precheck and dispatches nothing', async (t) => {
    const { dir } = targetDir({ brandRoot: true, shared: true });
    const run = await runFollowedDeploy(t, dir, async () => ({ run: {}, conclusion: 'success' }));

    assert.strictEqual(run.error, null, run.error && run.error.message);
    assert.strictEqual(run.prechecked.length, 0, 'no secrets are published for a deploy that will not happen');
    assert.strictEqual(run.sent.length, 0, 'no workflow is dispatched');
    assert.strictEqual(run.followed.length, 0, 'and no run is followed');
    assert.ok(run.lines.join('\n').includes('Skipping the backend deploy'), `the skip line is what the lane printed (printed: ${run.lines.join('\n')})`);
  });
});
