// The dispatch lane's hand-off: `omega deploy` delegates to `omega release`, which
// gives devkit's ONE `dispatchAndFollow` the address, the folder and the inputs of
// this release, and its failure is the verb's exit code. What that function does
// with them is pinned in devkit's `test/commands/deploy/dispatch.test.js`.

const path = require('path');
const fs = require('fs');
const assert = require('node:assert/strict');
const { describe, test, steps, mkTmp, ownEnv, captureConsole, assertStubsLoaded } = require('@omega.js/desktop/test');

const RELEASE = path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'release.js');

// The vendored devkit the command loads, so each patch lands on the instance it calls.
const devkitDeploy = require('../../../../dist/vendor/devkit/deploy.js');
const devkitDispatch = require('../../../../dist/vendor/devkit/deploy-dispatch.js');
const attachLogFile = require('../../../../dist/vendor/devkit/attach-log-file.js');
const { CI_FLAGS } = require('../../../../dist/vendor/devkit/ci.js');

/**
 * A desktop target inside a brand that names its repo, run as cwd.
 *
 * @param {object} [entry] - More keys of the target's config entry.
 * @returns {string} The target's folder.
 */
function stageBrand(entry = {}) {
  const brandRoot = mkTmp('desktop-dispatch-');
  const targetDir = path.join(brandRoot, 'targets', 'desktop');

  fs.mkdirSync(path.join(brandRoot, 'config'), { recursive: true });
  fs.writeFileSync(path.join(brandRoot, 'config', 'omega.json5'), JSON.stringify({
    brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' },
    repo: { provider: 'github', owner: 'Acme-Org' },
    targets: { desktop: { type: 'desktop', ...entry } },
  }));
  fs.writeFileSync(path.join(brandRoot, 'package.json'), '{"name":"acme-brand","version":"0.0.0"}');
  fs.mkdirSync(targetDir, { recursive: true });
  fs.writeFileSync(path.join(targetDir, 'package.json'), '{"name":"acme-desktop","version":"0.0.0"}');

  return targetDir;
}

/** The function's own answer for a run that ends well: nothing is followed on a dry run. */
const ends = ({ dryRun }) => ({ dispatched: !dryRun, conclusion: dryRun ? null : 'success' });

/**
 * Run the release verb from a staged target with the hand-off swapped out. The verb
 * DESTRUCTURES its imports at load, so it is dropped from the cache and re-required inside the patch.
 * @param {import('node:test').TestContext} t - The case, which keeps what the verb prints.
 * @param {object} [run] - `dispatch`: what `dispatchAndFollow` does; `options`: extra verb options;
 *   `envToken`: what `GH_TOKEN` holds (null: never exported); `resolved`: what devkit's
 *   `resolveToken()` chain answers (null: no token anywhere, `gh` included); `entry`: more keys of the target's config.
 * @returns {Promise<{ handed: object[], error: Error|null, lines: string[], targetDir: string }>} The run's record.
 */
async function runRelease(t, { dispatch = ends, options = {}, envToken = 'tok', resolved = 'tok', entry = {} } = {}) {
  const targetDir = stageBrand(entry);
  const handed = [];
  const patched = [
    [devkitDeploy, 'resolveToken', () => resolved],
    [devkitDispatch, 'dispatchAndFollow', async (args) => {
      handed.push(args);
      return dispatch(args);
    }],
  ];
  assertStubsLoaded(RELEASE, patched.map(([module]) => module));

  const restore = patched.map(([module, key]) => [module, key, module[key]]);
  for (const [module, key, value] of patched) module[key] = value;

  const lines = captureConsole(t, ['log']);

  // The verb reads the process' one cwd and takes no root in its place: borrow it, hand it back.
  const previousCwd = process.cwd();
  process.chdir(targetDir);
  delete require.cache[require.resolve(RELEASE)];
  const restoreTee = attachLogFile.mark();

  let error = null;
  try {
    // The tee declines under a runner; the cases read logs/deploy.log on every machine.
    const env = { ...ownEnv(['GH_TOKEN', ...CI_FLAGS]), ...(envToken === null ? {} : { GH_TOKEN: envToken }) };
    await require(RELEASE)({ ...options, env });
  } catch (e) {
    error = e;
  } finally {
    // The verb tees this process' writers: hand them back before the next
    // suite prints through a fixture that is about to be gone.
    restoreTee();
    process.chdir(previousCwd);
    for (const [module, key, value] of restore) module[key] = value;
    delete require.cache[require.resolve(RELEASE)];
  }

  return { handed, error, lines, targetDir };
}

/** The `Logs:` lines a run printed. */
const logsLines = (lines) => lines.filter((line) => /\bLogs: /.test(line));

describe('deploy dispatch: the run is followed, and its conclusion is the verb\'s', () => {
  const step = steps();

  // The repo is the one the brand's config names, and the workflow is the
  // per-target name the scaffold composed at the brand root. `--snapshot` is
  // the brand root's word to the verb, never typed.
  test('the hand-off carries the brand\'s repo, the composed workflow, the target\'s folder and type, and the snapshot', step(async (t) => {
    const { handed, error, targetDir } = await runRelease(t, { options: { snapshot: 'abc1234567890' } });

    assert.strictEqual(error, null, error && error.message);
    assert.strictEqual(handed.length, 1);
    const [{ type, owner, repo, workflow, dir, snapshot }] = handed;
    assert.deepStrictEqual({ type, owner, repo, workflow, dir: fs.realpathSync(dir), snapshot }, {
      type: 'desktop', owner: 'Acme-Org', repo: 'acme-omega', workflow: 'desktop-build.yml', dir: fs.realpathSync(targetDir), snapshot: 'abc1234567890',
    });
    // And the whole verb went to the target's own deploy log, the name
    // every target's deploy writes, never logs/ci.log.
    assert.strictEqual(fs.existsSync(path.join(targetDir, 'logs', 'deploy.log')), true);
    assert.strictEqual(fs.existsSync(path.join(targetDir, 'logs', 'ci.log')), false);
  }));

  test('--platforms and --ref reach the hand-off', step(async (t) => {
    const { handed, error } = await runRelease(t, { options: { platforms: 'mac', ref: 'release-lane' } });

    assert.strictEqual(error, null, error && error.message);
    assert.strictEqual(handed[0].inputs.platforms, 'mac');
    assert.strictEqual(handed[0].ref, 'release-lane');
  }));

  test('a real run ends on the Logs: line, and a dry one, which needs no token, prints none', step(async (t) => {
    const real = await runRelease(t);
    const dry = await runRelease(t, { options: { dryRun: true, snapshot: 'abc1234567890' }, envToken: null, resolved: null });

    assert.deepStrictEqual([real.error, dry.error], [null, null]);
    assert.strictEqual(logsLines(real.lines).length, 1, real.lines.join('\n'));
    assert.deepStrictEqual(logsLines(dry.lines), []);
    assert.deepStrictEqual([dry.handed[0].dryRun, dry.handed[0].snapshot], [true, 'abc1234567890'], 'the preview is the same hand-off');
  }));

  // The token chain is devkit's ONE resolver, `GH_TOKEN` → `GITHUB_TOKEN` →
  // `gh auth token`, which every other target already uses, so a machine signed
  // in with `gh` and holding no variable at all still dispatches.
  test('a signed-in `gh` and no GH_TOKEN in the env still dispatches: the token chain is the one resolver', step(async (t) => {
    const { handed, error } = await runRelease(t, { envToken: null, resolved: 'gh-cli-token' });

    assert.strictEqual(error, null, error && error.message);
    assert.strictEqual(handed.length, 1);
  }));

  test('no token anywhere refuses by name, before the dispatch', step(async (t) => {
    const { handed, error, targetDir } = await runRelease(t, { envToken: null, resolved: null });

    assert.match(error && error.message, /GH_TOKEN[\s\S]*gh auth login/);
    assert.strictEqual(handed.length, 0);
    // The tee attached before the token check, so the harness's detach
    // above popped this verb's layer and not the `omega test` log under it.
    assert.strictEqual(fs.existsSync(path.join(targetDir, 'logs', 'deploy.log')), true);
  }));

  test('a hand-off that throws is the verb throwing, so a red run exits 1', step(async (t) => {
    const red = new Error('desktop-build.yml concluded failure: https://github.com/Acme-Org/acme-omega/actions/runs/7');

    const { error } = await runRelease(t, { dispatch: async () => { throw red; } });

    assert.strictEqual(error, red);
  }));

  // A machine with no token is told what is wrong with the config first, never to sign in for a run that cannot build
  for (const [machine, token] of [['a GitHub token', 'tok'], ['no token anywhere', null]]) {
    test(`with ${machine}, a config the check refuses stops the release and nothing is dispatched`, async (t) => {
      const { handed, error } = await runRelease(t, { entry: { notAKey: true }, envToken: token, resolved: token });

      assert.match(String(error && error.message), /^config\/omega\.json5 is invalid:\n {2}1\. config\.notAKey is not a key the schema declares/);
      assert.deepStrictEqual(handed, []);
    });
  }
});
