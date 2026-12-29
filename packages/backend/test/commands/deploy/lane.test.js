/**
 * `omega deploy` takes ONE lane, the same one every OMEGA target takes. The
 * DEFAULT is a dispatch of the brand's composed backend workflow: the runner
 * then runs this very verb with `--direct`, the firebase lane (license verdict,
 * stage, local-package staging, `firebase deploy`).
 *
 * The bare verb dispatches and stages nothing; `--direct` is the firebase lane,
 * unchanged; a brand monorepo's target dispatches the composed
 * `backend-deploy.yml` at the brand root. Offline by construction: `--dry-run`
 * sends nothing, `firebase`, `gcloud` and Google's answer about the images are
 * stand-ins that note how they were asked, and npm reads a registry of this machine.
 */
const fs = require('node:fs');
const path = require('node:path');

const DEPLOY = require.resolve('../../../dist/cli/commands/deploy.js');
const assert = require('node:assert/strict');
const { describe, test, ownEnv, captureConsole, withOrigin, assertStubsLoaded } = require('@omega.js/backend/test');
const { DEPLOY_ACCOUNT, IMAGE_STORE, targetDir, runDeploy } = require('../../lib/_deploy-lane.js');
const { omegaOut } = require('../../../dist/vendor/devkit/test/omega-out.js');
const { recordTools, INSTALL_TOOLS, NO_RECORDED_TOOLS } = require('../../../dist/vendor/devkit/test/recorded-tools.js');
const { CI_FLAGS } = require('../../../dist/vendor/devkit/ci.js');

// The vendored devkit the command loads: the SAME instances, by the path the
// prepare rewrite gave its requires.
const devkitDispatch = require('../../../dist/vendor/devkit/deploy-dispatch.js');
const attachLogFile = require('../../../dist/vendor/devkit/attach-log-file.js');

// The verb's OWN precheck module, wrapped rather than replaced below, so a run
// records whether the network half was entered at all.
const backendPrecheck = require('../../../dist/cli/utils/deploy-precheck.js');

/** `dispatchAndFollow`'s answer for a run that ends well. */
const endsGreen = async () => ({ dispatched: true, conclusion: 'success' });

/**
 * Run the verb with devkit's `dispatchAndFollow` mocked, so its REAL dispatch lane runs up to
 * that hand-off with nothing on the network. The command DESTRUCTURES its devkit imports at
 * load, so it is dropped from the cache and re-required inside the mocks.
 * @param {object} t - The case's context.
 * @param {string} dir - The staged target dir.
 * @param {Function} [dispatch] - What `dispatchAndFollow` does for this run.
 * @param {object} [argv] - Extra argv for this run (the fan-out's `--snapshot`).
 * @param {object} [vars] - Vars over the verb's env.
 * @returns {Promise<{ handed: object[], prechecked: object[], error: Error|null, lines: string[] }>} The run's record.
 */
async function runDispatchedDeploy(t, dir, dispatch = endsGreen, argv = {}, vars = {}) {
  const handed = [];
  const prechecked = [];
  const realPrecheck = backendPrecheck.deployPrecheck;
  const mocks = [
    // Recorded, not stubbed: the precheck still runs exactly as it would, and a
    // run that never entered it is visible as an empty list.
    [backendPrecheck, 'deployPrecheck', async (args) => {
      prechecked.push(args);
      return realPrecheck(args);
    }],
    [devkitDispatch, 'dispatchAndFollow', async (args) => {
      handed.push(args);
      return dispatch(args);
    }],
  ];
  assertStubsLoaded(DEPLOY, mocks.map(([module]) => module));

  const restore = mocks.map(([module, key, value]) => t.mock.method(module, key, value).mock);

  const lines = captureConsole(t, ['log', 'warn']);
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
    await new Command({ firebaseProjectPath: dir, argv: { _: [], secrets: false, ...argv }, options: {}, env: { ...ownEnv([...CI_FLAGS, 'GH_TOKEN', 'GITHUB_TOKEN']), ...vars } }).execute();
  } catch (e) {
    error = e;
  } finally {
    restoreTee();
    restore.forEach((mock) => mock.restore());
    delete require.cache[DEPLOY];
  }

  return { handed, prechecked, error, lines: lines.slice(start) };
}

/** A target of a brand on a domain of its own and a live project, which has an edge key, with `config` and an `.env` over it. */
function liveTarget({ config = {}, env = '' } = {}) {
  const { dir } = targetDir({ project: true });
  const file = path.join(dir, 'config', 'omega.json5');
  const cloud = { config: { projectId: 'fixture-live' } };
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), cloud, ...config }));
  fs.writeFileSync(path.join(dir, '.firebaserc'), JSON.stringify({ projects: { default: cloud.config.projectId } }));
  fs.writeFileSync(path.join(dir, '.env'), env);

  return dir;
}

describe('deploy lane: the default is a CI dispatch, --direct is the firebase deploy', () => {
  test('the bare verb dispatches the workflow and stages nothing', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const { dir } = targetDir();

    // `--no-secrets` keeps the precheck (a `gh` call) out of a unit run;
    // the dry run below sends nothing either way.
    const run = await runDeploy(t, dir, { dryRun: true, secrets: false });

    assert.match(run.output, /⊘ Dry run: would send POST \S+\/actions\/workflows\/deploy\.yml\/dispatches /, 'a dry run prints the plan it would send, naming the backend workflow');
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

  test('--direct --dry-run prints the plan and deploys nothing, like the other three', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const { dir } = targetDir();
    const run = await runDeploy(t, dir, { direct: true, dryRun: true });

    assert.match(run.output, /⊘ Dry run: would run firebase deploy.* on this computer/, 'the plan names the command');
    assert.deepStrictEqual(run.shell, [], 'and nothing shells out');
    assert.strictEqual(fs.existsSync(path.join(dir, 'dist')), false, 'nothing is staged for a dry run');
  });

  test('--direct is the firebase deploy, unchanged, and signs in to no gcloud', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const { dir } = targetDir({ project: true });
    const run = await runDeploy(t, dir, { direct: true });

    assert.ok(run.shell.some((command) => command.startsWith('firebase deploy')), `--direct runs the deploy itself (ran: ${run.shell.join(', ')})`);
    assert.strictEqual(fs.existsSync(path.join(dir, 'dist', 'index.js')), true, 'and stages the upload first');
    assert.deepStrictEqual(run.shell.filter((command) => command.startsWith('gcloud')), [], 'the Firebase CLI alone sends a whole deploy');
  });

  // A brand may declare codebases of its own beside the backend's, in any order
  test('--direct packs local packages into the staged dist/, never into another functions codebase', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const { dir } = targetDir({ project: true });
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

  // The repo is the one the brand's config names, and the workflow is the
  // per-target name the scaffold composed at the brand root. `--snapshot` is
  // the brand root's word to the verb, never typed by a human.
  test('the hand-off carries the brand\'s repo, the composed workflow, the target\'s folder and type, and the snapshot', async (t) => {
    const { dir: target } = targetDir({ brandRoot: true });
    const run = await runDispatchedDeploy(t, target, endsGreen, { snapshot: 'abc1234567890' });

    assert.strictEqual(run.error, null, run.error && run.error.message);
    assert.strictEqual(run.handed.length, 1);
    const [{ type, owner, repo, workflow, dir, snapshot }] = run.handed;
    assert.deepStrictEqual({ type, owner, repo, workflow, dir, snapshot }, {
      type: 'backend', owner: 'Fixture-Org', repo: 'fixture-omega', workflow: 'backend-deploy.yml', dir: target, snapshot: 'abc1234567890',
    });
    assert.strictEqual(fs.existsSync(path.join(target, 'logs', 'deploy.log')), true, 'the whole verb tees logs/deploy.log');
  });

  // A dispatch is no answer on its own: a run that goes red minutes later
  // must not leave the deploy reported green.
  test('a hand-off that throws is the verb throwing, so a red run fails it', async (t) => {
    const { dir } = targetDir({ brandRoot: true });
    const red = new Error('backend-deploy.yml concluded failure: https://github.com/Fixture-Org/fixture-omega/actions/runs/7');

    const run = await runDispatchedDeploy(t, dir, async () => { throw red; });

    assert.strictEqual(run.error, red);
  });

  test('a backend that is behind says so, installs nothing and is dispatched all the same', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const { env: { PATH }, ran } = recordTools({ firebase: {}, gcloud: {}, gh: {}, ...INSTALL_TOOLS });
    const { root, dir } = targetDir({ brandRoot: true });
    const { setting } = await omegaOut(t, dir, '@omega.js/backend', { installed: '0.57.0', latest: '0.58.0' });
    // What a publish of a backend's secrets refuses to go without
    fs.writeFileSync(path.join(root, '.env'), ['OMEGA_ADMIN_KEY', 'OMEGA_WEBHOOK_KEY', 'OMEGA_NAMESPACE', 'UNSUBSCRIBE_HMAC_KEY'].map((key) => `${key}="made-up"\n`).join(''));
    withOrigin(root, 'git@github.com:Fixture-Org/fixture-omega.git');

    const run = await runDispatchedDeploy(t, dir, endsGreen, { secrets: true }, { ...setting, PATH });

    assert.strictEqual(run.error, null, run.error && run.error.message);
    assert.strictEqual(run.handed.length, 1);
    const line = 'omega 0.58.0 is out, and this target has 0.57.0, which is what this deploy sends out.';
    assert.strictEqual(run.lines.filter((said) => said.includes(line)).length, 1, run.lines.join('\n'));
    assert.deepStrictEqual(ran().filter((command) => command.includes(' install')), []);
  });

  // The web, desktop and extension deploys read their GitHub token from the
  // project's .env; the workflow lane here loads the same cascade first.
  test('a backend used alone hands the dispatch the GH_TOKEN its root .env holds', async (t) => {
    const { dir } = targetDir();
    fs.writeFileSync(path.join(dir, '.env'), 'GH_TOKEN="root-gh-token"\n');

    const run = await runDispatchedDeploy(t, dir);

    assert.strictEqual(run.error, null, run.error && run.error.message);
    assert.strictEqual(run.handed.length, 1, 'the workflow is dispatched');
    // The verb hands the dispatch its env, which reads the token from it; compared as a
    // yes or no, since a failure would print whatever token the env holds
    assert.strictEqual(run.handed[0].env.GH_TOKEN === 'root-gh-token', true, 'the env the dispatch is handed holds the token the root .env holds');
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

  test('a config the check refuses stops both lanes with the numbered list, before a secret is sent or anything is staged', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const { dir } = targetDir({ refused: true });
    const assertRefused = (error) => {
      assert.ok(error, 'the verb throws');
      const [head, ...list] = error.message.split('\n');

      assert.strictEqual(head, 'config/omega.json5 is invalid:');
      assert.deepStrictEqual(list.map((line) => line.trim().slice(0, 2)), ['1.', '2.'], error.message);
      for (const key of ['config.theme.appearance', 'config.marketing.campaigns.providers.sendgrid']) {
        assert.ok(list.some((line) => line.includes(key)), `${key} is on the list: ${error.message}`);
      }
    };

    const dispatched = await runDispatchedDeploy(t, dir);

    assertRefused(dispatched.error);
    assert.strictEqual(dispatched.prechecked.length, 0, 'the step that sends the secrets is never entered');
    assert.strictEqual(dispatched.handed.length, 0, 'no workflow is dispatched');

    assertRefused(await runDeploy(t, dir, { direct: true }).then(() => null, (error) => error));
    assert.strictEqual(fs.existsSync(path.join(dir, 'dist')), false, 'nothing is staged');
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
    const run = await runDispatchedDeploy(t, dir);

    assert.strictEqual(run.error, null, run.error && run.error.message);
    assert.strictEqual(run.prechecked.length, 0, 'no secrets are published for a deploy that will not happen');
    assert.strictEqual(run.handed.length, 0, 'no workflow is dispatched');
    assert.ok(run.lines.join('\n').includes('Skipping the backend deploy'), `the skip line is what the lane printed (printed: ${run.lines.join('\n')})`);
  });

  // Nothing of such a brand is deployed, so what else its config says stops nothing
  test('a shared project skips with exit 0 even when the check refuses its config', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const { dir } = targetDir({ brandRoot: true, shared: true, refused: true });
    const dispatched = await runDispatchedDeploy(t, dir);

    assert.strictEqual(dispatched.error, null, dispatched.error && dispatched.error.message);
    assert.ok(dispatched.lines.join('\n').includes('Skipping the backend deploy: cloud.shared is true'), `the skip line (printed: ${dispatched.lines.join('\n')})`);
    assert.strictEqual(dispatched.prechecked.length, 0, 'no precheck');
    assert.strictEqual(dispatched.handed.length, 0, 'no dispatch');

    const direct = await runDeploy(t, dir, { direct: true });

    assert.match(direct.output, /Skipping the backend deploy: cloud\.shared is true/);
    assert.strictEqual(direct.exitCode, undefined, 'the verb answers no failure code');
    assert.deepStrictEqual(direct.shell, [], 'no firebase, no gcloud');
    assert.strictEqual(fs.existsSync(path.join(dir, 'dist')), false, 'nothing is staged');
  });
});

describe('--direct asks for the rule that clears old images before it builds', { skip: NO_RECORDED_TOOLS }, () => {
  const { cleanupPolicies, ...NO_RULE } = IMAGE_STORE;
  const deploys = ({ shell }) => shell.filter((command) => command.startsWith('firebase deploy')).length;

  for (const [what, store] of [['an image store with no rule', NO_RULE], ['no image store', null]]) {
    test(`a project with ${what} stops the deploy, which names the command that mends it`, async (t) => {
      const dir = liveTarget();

      // A stop is an exit code or an error of its own; either way the owner reads its text
      const run = await runDeploy(t, dir, { direct: true }, { store }).catch(({ message, shell, asked }) => ({ output: message, shell, asked, exitCode: 1 }));

      assert.strictEqual(run.exitCode, 1, run.output);
      assert.ok(run.output.includes('No rule clears old images in this project, and Firebase would end the deploy in failure. Run npx omega manage --service=cloud at the brand root, then deploy again.'), run.output);
      assert.strictEqual(deploys(run), 0);
      assert.strictEqual(fs.existsSync(path.join(dir, 'dist', 'index.js')), false, 'nothing was built');
      assert.strictEqual(run.asked.length, 1);
      assert.strictEqual(run.asked[0].by, DEPLOY_ACCOUNT, 'Google was asked with the deploy account\'s own key');
      assert.match(run.asked[0].path, /\/projects\/fixture-live\/locations\/us-central1\/repositories\/gcf-artifacts$/);
    });
  }

  test('a rule of the brand\'s own is enough, and a deploy of hosting alone needs none', async (t) => {
    const own = { ...NO_RULE, cleanupPolicies: { 'keep-ten': { id: 'keep-ten', action: 'KEEP', mostRecentVersions: { keepCount: 10 } } } };

    assert.strictEqual(deploys(await runDeploy(t, liveTarget(), { direct: true }, { store: own })), 1);
    assert.strictEqual(deploys(await runDeploy(t, liveTarget(), { direct: true, only: 'hosting' }, { store: null })), 1);
  });
});

describe('a deploy says when the brand has no edge key yet', () => {
  const LINE = 'This brand has no OMEGA_EDGE_KEY yet. Run npx omega manage, then deploy again.';

  /** The lines about the key each lane printed for this brand, once each has gone on to its deploy. */
  async function saidByEachLane(t, brand) {
    const direct = await runDeploy(t, liveTarget(brand), { direct: true });
    assert.ok(direct.shell.some((command) => command.startsWith('firebase deploy')), `--direct goes on (ran: ${direct.shell.join(', ')})`);

    const dispatched = await runDispatchedDeploy(t, liveTarget(brand));
    assert.strictEqual(dispatched.error, null, dispatched.error && dispatched.error.message);
    assert.strictEqual(dispatched.handed.length, 1, 'the workflow is dispatched');

    return [direct.output.split('\n'), dispatched.lines].map((lines) => lines.filter((line) => line.includes('has no OMEGA_EDGE_KEY')));
  }

  test('one that has none hears it on both lanes, with the way to turn it off, and both go on', { skip: NO_RECORDED_TOOLS }, async (t) => {
    for (const said of await saidByEachLane(t, {})) {
      assert.strictEqual(said.length, 1, said.join('\n'));
      assert.ok(said[0].includes(LINE), said[0]);
      assert.ok(said[0].includes('edge.providers.cloudflare.enabled: false'), said[0]);
    }
  });

  for (const [which, brand] of Object.entries({
    'one with its key': { env: 'OMEGA_EDGE_KEY="made-up"\n' },
    'one whose edge service is off': { config: { edge: { providers: { cloudflare: { enabled: false } } } } },
  })) {
    test(`${which} hears nothing of it on either lane`, { skip: NO_RECORDED_TOOLS }, async (t) => {
      assert.deepStrictEqual(await saidByEachLane(t, brand), [[], []]);
    });
  }
});
