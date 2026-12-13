// The dispatch lane's run follower: `omega deploy` delegates to `omega release`,
// which dispatches, then calls the ONE devkit follower with the repo and
// workflow the dispatch used; its verdict is the verb's exit code. The
// follower's own behavior is pinned in devkit's `test/commands/deploy/follow.test.js`.

require('../../../../dist/vendor/devkit/test/temp-home.js');
const path = require('path');
const fs = require('fs');
const assert = require('node:assert/strict');
const { describe, test, steps, mkTmp, withEnv, captureConsole, assertStubsLoaded } = require('@omega.js/desktop/test');

const RELEASE = path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'release.js');

// The vendored devkit the command loads, so each patch lands on the instance it calls.
const devkitDeploy = require('../../../../dist/vendor/devkit/deploy.js');
const devkitFollow = require('../../../../dist/vendor/devkit/deploy-follow.js');
const devkitRecord = require('../../../../dist/vendor/devkit/deploy-record.js');
const attachLogFile = require('../../../../dist/vendor/devkit/attach-log-file.js');
const { withoutCI } = require('../../../../dist/vendor/devkit/test/without-ci.js');

// The dispatch a stub stands in for: accepted, on the ONE lane.
const LANE = { mode: 'snapshot', ref: 'omega-deploy' };

/**
 * A desktop target inside a brand that names its repo, run as cwd.
 *
 * @returns {{ brandRoot: string, targetDir: string }} The staged tree.
 */
function stageBrand() {
  const brandRoot = mkTmp('desktop-dispatch-');
  const targetDir = path.join(brandRoot, 'targets', 'desktop');

  fs.mkdirSync(path.join(brandRoot, 'config'), { recursive: true });
  fs.writeFileSync(path.join(brandRoot, 'config', 'omega.json5'), JSON.stringify({
    brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' },
    repo: { provider: 'github', owner: 'Acme-Org' },
    targets: { desktop: { type: 'desktop' } },
  }));
  fs.writeFileSync(path.join(brandRoot, 'package.json'), '{"name":"acme-brand","version":"0.0.0"}');
  fs.mkdirSync(targetDir, { recursive: true });
  fs.writeFileSync(path.join(targetDir, 'package.json'), '{"name":"acme-desktop","version":"0.0.0"}');

  return { brandRoot, targetDir };
}

/**
 * Run the release verb from a staged target with the network steps swapped out. The verb
 * DESTRUCTURES its imports at load, so it is dropped from the cache and re-required inside the patch.
 * @param {import('node:test').TestContext} t - The case, which keeps what the verb prints.
 * @param {object} follower - What `followRun` does for this run.
 * @param {object} [options] - Extra verb options for this run (the fan-out's `--snapshot`).
 * @param {object} [token] - `env`: what `GH_TOKEN` holds (null: never exported); `resolved`: what
 *   devkit's `resolveToken()` chain answers (null: no token anywhere, `gh` included).
 * @returns {Promise<{ sent: object[], followed: object[], error: Error|null, lines: string[], targetDir: string, brandRoot: string }>} The run's record.
 */
async function runRelease(t, follower, options = {}, token = {}) {
  const envToken = 'env' in token ? token.env : 'tok';
  const resolvedToken = 'resolved' in token ? token.resolved : 'tok';
  const { brandRoot, targetDir } = stageBrand();
  const followed = [];
  const sent = [];
  const patched = [
    [devkitDeploy, 'deployViaDispatch', async (args) => {
      sent.push(args);
      // The executor's own answer shape (`buildDispatch`): the verb prints the
      // plan's runs url, and labels the dispatch with the `sha` and holds the
      // followed run's head to it, so a stub that dropped it hid both.
      return {
        sha: args.snapshot || null,
        plan: {
          method: 'POST',
          url: `https://api.github.com/repos/${args.owner}/${args.repo}/actions/workflows/${args.workflow}/dispatches`,
          body: { ref: LANE.ref, ...(args.inputs ? { inputs: args.inputs } : {}) },
          runsUrl: `https://github.com/${args.owner}/${args.repo}/actions/workflows/${args.workflow}`,
        },
        dispatched: !args.dryRun,
        lane: LANE,
      };
    }],
    [devkitDeploy, 'resolveToken', () => resolvedToken],
    [devkitRecord, 'recordDeploy', () => {}],
    [devkitFollow, 'followRun', async (args) => {
      followed.push(args);
      return follower(args);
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
    await withEnv({ GH_TOKEN: envToken === null ? undefined : envToken }, () => withoutCI(() => require(RELEASE)(options)));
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

  return { sent, followed, error, lines, targetDir, brandRoot };
}

describe('deploy dispatch: the run is followed, and its conclusion is the verb\'s', () => {
  const step = steps();

  test('the dispatched run is followed with the repo and workflow the dispatch used', step(async (t) => {
    const { sent, followed, error, targetDir, brandRoot } = await runRelease(t, async () => ({ run: {}, conclusion: 'success' }));

    try {
      assert.strictEqual(error, null);

      // The dispatch address is devkit's ONE helper's: the repo the brand's
      // config names, and the per-target workflow the scaffold composed at
      // the brand root.
      assert.strictEqual(sent.length, 1);
      assert.deepStrictEqual({ owner: sent[0].owner, repo: sent[0].repo, workflow: sent[0].workflow }, { owner: 'Acme-Org', repo: 'acme-omega', workflow: 'desktop-build.yml' });
      assert.strictEqual(followed.length, 1);
      assert.strictEqual(followed[0].owner, 'Acme-Org');
      assert.strictEqual(followed[0].repo, 'acme-omega');
      // The COMPOSED name, the one the dispatch itself named.
      assert.strictEqual(followed[0].workflow, 'desktop-build.yml');
      assert.strictEqual(followed[0].token, 'tok');
      assert.strictEqual(followed[0].since instanceof Date, true);
      // And the whole verb went to the target's own deploy log, the name
      // every target's deploy writes, never logs/ci.log.
      assert.strictEqual(fs.existsSync(path.join(targetDir, 'logs', 'deploy.log')), true);
      assert.strictEqual(fs.existsSync(path.join(targetDir, 'logs', 'ci.log')), false);
    } finally {
      fs.rmSync(brandRoot, { recursive: true, force: true });
    }
  }));

  // The brand root pushes the snapshot ONCE and hands every target of the
  // run the sha, so this verb dispatches against it and pushes nothing.
  // The flag is the root's word to the verb, never typed.
  test('--snapshot=<sha> reaches the executor as the run\'s snapshot', step(async (t) => {
    const { sent, followed, error, lines, brandRoot } = await runRelease(
      t,
      async () => ({ run: {}, conclusion: 'success' }),
      { snapshot: 'abc1234567890' },
    );

    try {
      assert.strictEqual(error, null);
      assert.strictEqual(sent.length, 1);
      assert.strictEqual(sent[0].snapshot, 'abc1234567890');

      // And the sha the executor answers with is what the run is BOTH
      // labelled with and held to: the dispatch line names it, and the
      // follower refuses a run whose head is anything else.
      const said = lines.join('\n');
      const dispatchLine = 'Dispatched desktop-build.yml (snapshot lane, ref omega-deploy @ abc1234)';
      assert.ok(said.includes(dispatchLine), `expected ${JSON.stringify(said)} to include ${JSON.stringify(dispatchLine)}`);
      assert.strictEqual(followed.length, 1);
      assert.strictEqual(followed[0].headSha, 'abc1234567890');
    } finally {
      fs.rmSync(brandRoot, { recursive: true, force: true });
    }
  }));

  // The token chain is devkit's ONE resolver, `GH_TOKEN` → `GITHUB_TOKEN` →
  // `gh auth token`, which every other target and this verb's own follower
  // already use, so a machine signed in with `gh` and holding no variable
  // at all still dispatches.
  test('a signed-in `gh` and no GH_TOKEN in the env still dispatches: the token chain is the one resolver', step(async (t) => {
    const { sent, followed, error, brandRoot } = await runRelease(
      t,
      async () => ({ run: {}, conclusion: 'success' }),
      {},
      { env: null, resolved: 'gh-cli-token' },
    );

    try {
      assert.strictEqual(error, null);
      assert.strictEqual(sent.length, 1);
      assert.strictEqual(followed[0].token, 'gh-cli-token');
    } finally {
      fs.rmSync(brandRoot, { recursive: true, force: true });
    }
  }));

  test('no token anywhere refuses by name, before the dispatch', step(async (t) => {
    const { sent, error, brandRoot, targetDir } = await runRelease(
      t,
      async () => ({ run: {}, conclusion: 'success' }),
      {},
      { env: null, resolved: null },
    );

    try {
      assert.strictEqual(error === null, false);
      assert.ok(error.message.includes('GH_TOKEN'), `expected ${JSON.stringify(error.message)} to include "GH_TOKEN"`);
      assert.ok(error.message.includes('gh auth login'), `expected ${JSON.stringify(error.message)} to include "gh auth login"`);
      assert.strictEqual(sent.length, 0);
      // The tee attached before the token check, so the harness's detach
      // above popped this verb's layer and not the `omega test` log under it.
      assert.strictEqual(fs.existsSync(path.join(targetDir, 'logs', 'deploy.log')), true);
    } finally {
      fs.rmSync(brandRoot, { recursive: true, force: true });
    }
  }));

  // The preview and the dispatch are ONE call, so `--dry-run --snapshot=<sha>`
  // prints the plan built with the sha the fan-out pushed and its ref.
  test('a --dry-run threads the snapshot and sends nothing, and the runs url is the PLAN\'s', step(async (t) => {
    const { sent, followed, error, lines, brandRoot } = await runRelease(
      t,
      async () => ({ run: {}, conclusion: 'success' }),
      { dryRun: true, snapshot: 'abc1234567890', platforms: 'mac' },
      // A dry run resolves no token: every step under it is a read or a plan.
      { env: null, resolved: null },
    );

    try {
      assert.strictEqual(error, null);
      assert.strictEqual(sent.length, 1);
      assert.strictEqual(sent[0].dryRun, true);
      assert.strictEqual(sent[0].snapshot, 'abc1234567890');
      assert.strictEqual(followed.length, 0);

      const preview = lines.join('\n');
      // The header names the LANE, the same spelling the other three verbs
      // print (docs/shared/deploys.md); the sha rides the Dispatched line only.
      const header = 'DRY RUN (snapshot lane, ref omega-deploy)';
      const runsUrl = 'https://github.com/Acme-Org/acme-omega/actions/workflows/desktop-build.yml';
      assert.ok(preview.includes(header), `expected ${JSON.stringify(preview)} to include ${JSON.stringify(header)}`);
      assert.ok(!preview.includes('abc1234'), `expected ${JSON.stringify(preview)} not to include "abc1234"`);
      assert.ok(preview.includes(runsUrl), `expected ${JSON.stringify(preview)} to include ${JSON.stringify(runsUrl)}`);
    } finally {
      fs.rmSync(brandRoot, { recursive: true, force: true });
    }
  }));

  test('a follower that throws is the verb throwing, so a red run exits 1', step(async (t) => {
    const { error, brandRoot } = await runRelease(t, async () => {
      throw new Error('desktop-build.yml concluded failure: https://github.com/Acme-Org/acme-omega/actions/runs/7');
    });

    try {
      const message = error && error.message;
      assert.ok(message.includes('concluded failure'), `expected ${JSON.stringify(message)} to include "concluded failure"`);
      assert.ok(message.includes('actions/runs/7'), `expected ${JSON.stringify(message)} to include "actions/runs/7"`);
    } finally {
      fs.rmSync(brandRoot, { recursive: true, force: true });
    }
  }));
});
