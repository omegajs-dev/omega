// Build-layer test for commands/deploy.js's dispatch lane: what the verb hands
// devkit's ONE `dispatchAndFollow`. The address comes from the brand's config,
// never the git remote of whatever repo the target sits in: a brand nested in
// another repo has the ENCLOSING repo's remote, which holds no such workflow.
// What that function does with it is pinned in devkit's
// `test/commands/deploy/dispatch.test.js`.

const path = require('path');
const fs   = require('fs');
const assert = require('node:assert/strict');
const { describe, test, steps, ownEnv, mkTmp, assertStubsLoaded } = require('@omega.js/extension/test');

const deployPath = path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'deploy.js');

// The modules the verb reaches on its way to the dispatch, required HERE from
// the files the command loads (the vendored devkit inside dist), so each is the
// same instance, and their load-time reads run while the cwd is still this package's.
const devkitDispatch = require('../../../../dist/vendor/devkit/deploy-dispatch.js');
const brandVersion = require('../../../../dist/vendor/devkit/brand-version.js');
const ensureTargetLib = require('../../../../dist/commands/lib/ensure-target.js');
const deployPrecheckLib = require('../../../../dist/commands/lib/deploy-precheck.js');
const attachLogFile = require('../../../../dist/vendor/devkit/attach-log-file.js');
const { CI_FLAGS } = require('../../../../dist/vendor/devkit/ci.js');

const CONFIG = {
  brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' },
  repo: { provider: 'github', owner: 'Acme-Org' },
  targets: { extension: { type: 'extension' } },
};

/**
 * Swap exports for stubs, run, and swap them back. The verb DESTRUCTURES its
 * imports at load, so the command is dropped from the cache and re-required
 * inside the patch: what it closes over is then the stub.
 *
 * @param {Array<[object, object]>} stubs - `[module, { <export>: value }]` pairs.
 * @param {Function} run - Receives the freshly required command module.
 * @returns {Promise<*>} Whatever `run` returns.
 */
async function withStubs(stubs, run) {
  assertStubsLoaded(deployPath, stubs.map(([module]) => module));

  const restore = [];

  for (const [module, exports] of stubs) {
    for (const [key, value] of Object.entries(exports)) {
      restore.push([module, key, module[key]]);
      module[key] = value;
    }
  }

  delete require.cache[require.resolve(deployPath)];

  try {
    return await run(require(deployPath));
  } finally {
    for (const [module, key, value] of restore) {
      module[key] = value;
    }
    delete require.cache[require.resolve(deployPath)];
  }
}

// A brand monorepo with one extension target: config/omega.json5 at the root,
// the target under targets/, which is what the config walk looks for. Answers
// the target's folder.
function stageBrand(config) {
  const brandRoot = mkTmp('extension-brand-');
  const targetDir = path.join(brandRoot, 'targets', 'extension');
  fs.mkdirSync(path.join(brandRoot, 'config'), { recursive: true });
  fs.mkdirSync(targetDir, { recursive: true });
  fs.writeFileSync(path.join(brandRoot, 'config', 'omega.json5'), JSON.stringify(config));
  // A target is a package: the gulp tasks the verb loads read this one's
  // manifest as they load.
  fs.writeFileSync(path.join(targetDir, 'package.json'), JSON.stringify({ name: 'acme-extension', version: '0.0.0', private: true }));
  return targetDir;
}

/**
 * Run the verb from a staged target with every boundary stubbed: the scaffold,
 * the version check, the precheck and the hand-off. The cwd goes back when it is
 * done: the verb reads the process' one cwd and takes no root in its place.
 *
 * @param {string} targetDir - From stageBrand().
 * @param {Function} dispatch - What `dispatchAndFollow` does for this run.
 * @param {object} [options] - Extra verb options for this run (the fan-out's `--snapshot`).
 * @returns {Promise<{ handed: object[], error: Error|null }>} What the function was handed, and how the verb failed.
 */
async function runDeploy(targetDir, dispatch, options = {}) {
  const handed = [];
  const stubs = [
    [devkitDispatch, { dispatchAndFollow: async (args) => { handed.push(args); return dispatch(args); } }],
    [brandVersion, { assertBrandVersion: () => {} }],
    [ensureTargetLib, { ensureTarget: async () => {} }],
    [deployPrecheckLib, { deployPrecheck: async () => {} }],
  ];
  const previous = process.cwd();
  const restoreTee = attachLogFile.mark();
  process.chdir(targetDir);
  let error = null;
  try {
    // The tee declines under a runner; a case reads logs/deploy.log on every machine.
    await withStubs(stubs, (deploy) => deploy({ ...options, env: ownEnv(CI_FLAGS) }));
  } catch (e) {
    error = e;
  } finally {
    // The verb tees this process' writers: hand them back before the next
    // suite prints through a fixture that is about to be gone.
    restoreTee();
    process.chdir(previous);
  }
  return { handed, error };
}

describe('deploy: the CI dispatch address comes from config', () => {
  const step = steps();

  // The repo is the derived `<brand.id>-omega` (the config declares an owner and
  // no repo of its own), and the workflow is the per-target name the brand root's
  // scaffold composed. `--snapshot` is the brand root's word to the verb, never typed.
  test('the hand-off carries the CONFIG\'s repo, the COMPOSED workflow, the target\'s folder and type, and the snapshot', step(async () => {
    const targetDir = stageBrand(CONFIG);

    const { handed, error } = await runDeploy(targetDir, async () => ({ dispatched: true, conclusion: 'success' }), { snapshot: 'abc1234567890' });

    assert.strictEqual(error, null, error && error.message);
    assert.strictEqual(handed.length, 1);
    const [{ type, owner, repo, workflow, dir, snapshot }] = handed;
    assert.deepStrictEqual({ type, owner, repo, workflow, dir: fs.realpathSync(dir), snapshot }, {
      type: 'extension', owner: 'Acme-Org', repo: 'acme-omega', workflow: 'extension-publish.yml', dir: fs.realpathSync(targetDir), snapshot: 'abc1234567890',
    });
    // And the whole verb went to the target's own deploy log.
    assert.strictEqual(fs.existsSync(path.join(targetDir, 'logs', 'deploy.log')), true);
  }));

  test('a dry run is the same hand-off, told that it plans', step(async () => {
    const { handed, error } = await runDeploy(stageBrand(CONFIG), async () => ({ dispatched: false, conclusion: null }), { dryRun: true });

    assert.strictEqual(error, null, error && error.message);
    assert.deepStrictEqual(handed.map(({ workflow, dryRun }) => ({ workflow, dryRun })), [{ workflow: 'extension-publish.yml', dryRun: true }]);
  }));

  test('dispatch address: a config that names no repo REFUSES instead of dispatching somewhere', step(async () => {
    const { repo: _named, ...config } = CONFIG;

    const { handed, error } = await runDeploy(stageBrand(config), async () => ({ dispatched: true, conclusion: 'success' }));

    assert.match(error && error.message, /brand repo to dispatch on/);
    assert.strictEqual(handed.length, 0);
  }));

  // The dispatch is not the verb's answer: a run that goes red minutes later
  // fails the deploy, and the CLI exits 1.
  test('a hand-off that throws is the verb throwing', step(async () => {
    const red = new Error('extension-publish.yml concluded failure: https://github.com/x');

    const { error } = await runDeploy(stageBrand(CONFIG), async () => { throw red; });

    assert.strictEqual(error, red);
  }));
});
