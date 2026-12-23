/**
 * The dispatch lane's hand-off: the verb gives devkit's ONE `dispatchAndFollow`
 * the address, the folder and the snapshot of this deploy, and its failure is the
 * verb's exit code. What that function does with them is pinned in devkit's
 * `test/commands/deploy/dispatch.test.js`.
 *
 * Offline by construction: that function, the scaffold and the precheck are stubs.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {
  describe, test, mkTmp, ownEnv, assertStubsLoaded,
} = require('@omega.js/web/test');

const DEPLOY = require.resolve('../../../dist/commands/deploy.js');

const devkitDispatch = require('../../../dist/vendor/devkit/deploy-dispatch.js');
const attachLogFile = require('../../../dist/vendor/devkit/attach-log-file.js');
const { CI_FLAGS } = require('../../../dist/vendor/devkit/ci.js');
const ensureTargetLib = require('../../../dist/commands/lib/ensure-target.js');
const deployPrecheckLib = require('../../../dist/commands/lib/deploy-precheck.js');

/** A web target inside a brand that names its repo. */
function stageBrand() {
  const brandRoot = mkTmp('web-dispatch-');
  const targetDir = path.join(brandRoot, 'targets', 'web');

  fs.mkdirSync(path.join(brandRoot, 'config'), { recursive: true });
  fs.writeFileSync(path.join(brandRoot, 'config', 'omega.json5'), JSON.stringify({
    brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' },
    repo: { provider: 'github', owner: 'Acme-Org' },
    targets: { web: { type: 'web' } },
  }));
  fs.writeFileSync(path.join(brandRoot, 'package.json'), '{"name":"acme-brand","version":"0.0.0"}');
  fs.mkdirSync(targetDir, { recursive: true });
  fs.writeFileSync(path.join(targetDir, 'package.json'), '{"name":"acme-website","version":"0.0.0","private":true}');

  return targetDir;
}

/**
 * Run the verb from a staged target with the hand-off and every step before it
 * swapped out. The verb DESTRUCTURES its imports at load, so it is dropped
 * from the cache and re-required inside the patch.
 *
 * @param {Function} dispatch - What `dispatchAndFollow` does for this run.
 * @param {object} [options] - Extra verb options for this run (the fan-out's `--snapshot`).
 * @returns {Promise<{ handed: object[], error: Error|null, targetDir: string }>} The run's record.
 */
async function runDeploy(dispatch, options = {}) {
  const targetDir = stageBrand();
  const handed = [];
  const patched = [
    [devkitDispatch, 'dispatchAndFollow', async (args) => {
      handed.push(args);
      return dispatch(args);
    }],
    [ensureTargetLib, 'ensureTarget', () => {}],
    [deployPrecheckLib, 'deployPrecheck', async () => {}],
  ];

  assertStubsLoaded(DEPLOY, patched.map(([module]) => module));

  const restore = patched.map(([module, key]) => [module, key, module[key]]);
  for (const [module, key, value] of patched) module[key] = value;

  const previousCwd = process.cwd();
  process.chdir(targetDir);
  delete require.cache[DEPLOY];
  const restoreTee = attachLogFile.mark();

  let error = null;
  try {
    // The tee declines under a runner; the cases read logs/deploy.log on every machine.
    await require(DEPLOY)({ ...options, env: ownEnv(CI_FLAGS) });
  } catch (e) {
    error = e;
  } finally {
    // The verb tees this process' writers: hand them back before the next test
    // prints through a fixture that is about to be gone.
    restoreTee();
    process.chdir(previousCwd);
    for (const [module, key, value] of restore) module[key] = value;
    delete require.cache[DEPLOY];
  }

  return { handed, error, targetDir };
}

describe('deploy-dispatch', () => {
  // The repo is the one the brand's config names, never the website repo this
  // target publishes to, and the workflow is the per-target name the scaffold
  // composed at the brand root. `--snapshot` is the brand root's word to the verb.
  test('deploy: the hand-off carries the brand\'s repo, the composed workflow, the target\'s folder and type, and the snapshot', async () => {
    const { handed, error, targetDir } = await runDeploy(async () => ({ dispatched: true, conclusion: 'success' }), { snapshot: 'abc1234567890' });

    assert.strictEqual(error, null, error && error.message);
    assert.strictEqual(handed.length, 1);
    const [{ type, owner, repo, workflow, dir, snapshot }] = handed;
    assert.deepStrictEqual({ type, owner, repo, workflow, dir: fs.realpathSync(dir), snapshot }, {
      type: 'web', owner: 'Acme-Org', repo: 'acme-omega', workflow: 'web-build.yml', dir: fs.realpathSync(targetDir), snapshot: 'abc1234567890',
    });
    // And the whole verb went to the target's own deploy log.
    assert.ok(fs.existsSync(path.join(targetDir, 'logs', 'deploy.log')), 'the verb tees logs/deploy.log');
  });

  test('deploy: a hand-off that throws is the verb throwing, so a red run exits 1', async () => {
    const red = new Error('web-build.yml concluded failure: https://github.com/Acme-Org/acme-omega/actions/runs/7');

    const { error } = await runDeploy(async () => { throw red; });

    assert.strictEqual(error, red);
  });
});
