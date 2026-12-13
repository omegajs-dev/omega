// Build-layer test for commands/deploy.js's dispatch address: the repo a CI
// dispatch targets comes from the brand's config, never the git remote of
// whatever repo the target sits in. Inside a brand nested in another repo (a
// brand inside the framework monorepo) the remote is the ENCLOSING repo, which
// holds no such workflow.

require('../../../../dist/vendor/devkit/test/temp-home.js');
const path = require('path');
const fs   = require('fs');
const assert = require('node:assert/strict');
const { describe, test, steps, mkTmp, captureConsole, assertStubsLoaded } = require('@omega.js/extension/test');

const deployPath = path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'deploy.js');

// The modules the verb reaches on its way to the dispatch, required HERE from
// the files the command loads (the vendored devkit inside dist), so each is the
// same instance, and their load-time reads run while the cwd is still this package's.
const devkitDeploy = require('../../../../dist/vendor/devkit/deploy.js');
const devkitFollow = require('../../../../dist/vendor/devkit/deploy-follow.js');
const devkitRecord = require('../../../../dist/vendor/devkit/deploy-record.js');
const brandVersion = require('../../../../dist/vendor/devkit/brand-version.js');
const ensureTargetLib = require('../../../../dist/commands/lib/ensure-target.js');
const deployPrecheckLib = require('../../../../dist/commands/lib/deploy-precheck.js');
const attachLogFile = require('../../../../dist/vendor/devkit/attach-log-file.js');
const { withoutCI } = require('../../../../dist/vendor/devkit/test/without-ci.js');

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

// The dispatch a stub stands in for: accepted, on the ONE lane.
const DISPATCHED = {
  plan: { method: 'POST', url: 'https://api.github.com/x', body: {}, runsUrl: 'https://github.com/Acme-Org/acme-omega/actions' },
  dispatched: true,
  lane: { mode: 'snapshot', ref: 'omega-deploy' },
};

/**
 * The executor's answer for one run, the sha included. That field is part of
 * the shape: the verb labels the dispatch with it and holds the followed
 * run's head to it, so a stub that dropped it hid both.
 *
 * @param {object} [args] - What the verb asked the executor for.
 * @returns {object} The dispatch answer.
 */
function dispatched(args) {
  return { ...DISPATCHED, sha: (args || {}).snapshot || null, lane: DISPATCHED.lane };
}

// A brand monorepo with one extension target: config/omega.json5 at the root,
// the target under targets/, which is what the config walk looks for.
function stageBrand(config) {
  const brandRoot = mkTmp('extension-brand-');
  const targetDir = path.join(brandRoot, 'targets', 'extension');
  fs.mkdirSync(path.join(brandRoot, 'config'), { recursive: true });
  fs.mkdirSync(targetDir, { recursive: true });
  fs.writeFileSync(path.join(brandRoot, 'config', 'omega.json5'), JSON.stringify(config));
  // A target is a package: the gulp tasks the verb loads read this one's
  // manifest as they load.
  fs.writeFileSync(path.join(targetDir, 'package.json'), JSON.stringify({ name: 'acme-extension', version: '0.0.0', private: true }));
  return { brandRoot, targetDir };
}

/**
 * The verb with every boundary stubbed: the scaffold, the version check, the
 * precheck, the dispatch and the follower. What is left is
 * the verb's own work, which is where the dispatch address is decided.
 *
 * @param {object} options
 * @param {Function} options.dispatch - Stands in for `deployViaDispatch`.
 * @param {object} options.follower - Stands in for the devkit follower.
 * @returns {Array<[object, object]>} `withStubs` pairs.
 */
function stubsFor({ dispatch, follower }) {
  return [
    [devkitDeploy, { deployViaDispatch: dispatch, resolveToken: () => 'tok' }],
    [devkitRecord, { recordDeploy: () => {} }],
    [brandVersion, { assertBrandVersion: () => {} }],
    [ensureTargetLib, { ensureTarget: async () => {} }],
    [deployPrecheckLib, { deployPrecheck: async () => {} }],
    [devkitFollow, follower],
  ];
}

/**
 * Run the verb from a staged target, and put the cwd back when it is done: the
 * verb reads the process' one cwd and takes no root in its place.
 */
async function inTarget(targetDir, run) {
  const previous = process.cwd();
  const restoreTee = attachLogFile.mark();
  process.chdir(targetDir);
  try {
    return await run();
  } finally {
    // The verb tees this process' writers: hand them back before the next
    // suite prints through a fixture that is about to be gone.
    restoreTee();
    process.chdir(previous);
  }
}

describe('deploy: the CI dispatch address comes from config', () => {
  const step = steps();

  test('the dispatch gets the helper\'s address: the CONFIG\'s repo and the COMPOSED workflow', step(async () => {
    const { brandRoot, targetDir } = stageBrand({
      brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' },
      repo: { provider: 'github', owner: 'Acme-Org' },
      targets: { extension: { type: 'extension' } },
    });
    const sent = [];
    const stubs = stubsFor({
      dispatch: async (args) => {
        sent.push(args);
        return dispatched(args);
      },
      follower: { followRun: async () => ({ run: {}, conclusion: 'success' }) },
    });

    try {
      await inTarget(targetDir, () => withStubs(stubs, (deploy) => deploy({})));

      // The one devkit helper answers both halves: the repo is the derived
      // `<brand.id>-omega` default (the config declares an owner and no repo of
      // its own), and the workflow is the per-target name the brand root's
      // scaffold composed.
      assert.strictEqual(sent.length, 1);
      assert.deepStrictEqual({ owner: sent[0].owner, repo: sent[0].repo, workflow: sent[0].workflow }, { owner: 'Acme-Org', repo: 'acme-omega', workflow: 'extension-publish.yml' });
    } finally {
      fs.rmSync(brandRoot, { recursive: true, force: true });
    }
  }));

  test('dispatch address: a config that names no repo REFUSES instead of dispatching somewhere', step(async () => {
    const { brandRoot, targetDir } = stageBrand({
      brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' },
      targets: { extension: { type: 'extension' } },
    });
    const sent = [];
    const stubs = stubsFor({
      dispatch: async (args) => {
        sent.push(args);
        return dispatched(args);
      },
      follower: { followRun: async () => ({ run: {}, conclusion: 'success' }) },
    });

    try {
      let thrown = null;
      await inTarget(targetDir, () => withStubs(stubs, (deploy) => deploy({})))
        .catch((error) => { thrown = error; });

      assert.match(thrown && thrown.message, /brand repo to dispatch on/);
      assert.strictEqual(sent.length, 0);
    } finally {
      fs.rmSync(brandRoot, { recursive: true, force: true });
    }
  }));

  // The brand root pushes the snapshot ONCE and hands every target of the run
  // the sha, so this verb dispatches against it and pushes nothing. The flag
  // is the root's word to the verb, never typed.
  test('--snapshot=<sha> reaches the executor as the run\'s snapshot', step(async (t) => {
    const { brandRoot, targetDir } = stageBrand({
      brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' },
      repo: { provider: 'github', owner: 'Acme-Org' },
      targets: { extension: { type: 'extension' } },
    });
    const sent = [];
    const followed = [];
    const stubs = stubsFor({
      dispatch: async (args) => {
        sent.push(args);
        return dispatched(args);
      },
      follower: {
        followRun: async (args) => {
          followed.push(args);
          return { run: {}, conclusion: 'success' };
        },
      },
    });
    const lines = captureConsole(t, ['log']);

    try {
      await inTarget(targetDir, () => withStubs(stubs, (deploy) => deploy({ snapshot: 'abc1234567890' })));

      assert.strictEqual(sent.length, 1);
      assert.strictEqual(sent[0].snapshot, 'abc1234567890');

      // And the sha the executor answers with is what the run is BOTH
      // labelled with and held to: the dispatch line names it, and
      // the follower refuses a run whose head is anything else.
      const said = lines.join('\n');
      assert.ok(said.includes('Dispatched extension-publish.yml (snapshot lane, ref omega-deploy @ abc1234)'), `expected ${JSON.stringify(said)} to include ${JSON.stringify('Dispatched extension-publish.yml (snapshot lane, ref omega-deploy @ abc1234)')}`);
      assert.strictEqual(followed.length, 1);
      assert.strictEqual(followed[0].headSha, 'abc1234567890');
    } finally {
      fs.rmSync(brandRoot, { recursive: true, force: true });
    }
  }));

  // The dispatch is not the verb's answer: the verb follows the run, so a run
  // that goes red minutes later fails the deploy.
  test('a dispatched deploy FOLLOWS its run, and a red run fails the verb', step(async () => {
    const { brandRoot, targetDir } = stageBrand({
      brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' },
      repo: { provider: 'github', owner: 'Acme-Org' },
      targets: { extension: { type: 'extension' } },
    });
    const followed = [];
    const follower = {
      followRun: async (args) => {
        followed.push(args);
        return { run: {}, conclusion: 'success' };
      },
    };
    const stubs = stubsFor({ dispatch: async (args) => dispatched(args), follower });

    try {
      // The tee declines under a runner; this case reads logs/deploy.log on every machine.
      await inTarget(targetDir, () => withStubs(stubs, (deploy) => withoutCI(() => deploy({}))));

      assert.strictEqual(followed.length, 1);
      assert.strictEqual(followed[0].owner, 'Acme-Org');
      assert.strictEqual(followed[0].repo, 'acme-omega');
      // The COMPOSED name, the one the dispatch itself named.
      assert.strictEqual(followed[0].workflow, 'extension-publish.yml');
      assert.strictEqual(followed[0].token, 'tok');
      assert.strictEqual(followed[0].since instanceof Date, true);
      // And the whole verb went to the target's own deploy log.
      assert.strictEqual(fs.existsSync(path.join(targetDir, 'logs', 'deploy.log')), true);

      // A follower that throws is the verb throwing: the CLI exits 1.
      let thrown = null;
      follower.followRun = async () => { throw new Error('extension-publish.yml concluded failure: https://github.com/x'); };
      await inTarget(targetDir, () => withStubs(stubs, (deploy) => deploy({})))
        .catch((error) => { thrown = error; });
      assert.strictEqual(thrown && thrown.message.includes('concluded failure'), true);
    } finally {
      fs.rmSync(brandRoot, { recursive: true, force: true });
    }
  }));
});
