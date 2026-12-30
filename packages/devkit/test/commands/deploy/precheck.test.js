/**
 * Unit tests for src/deploy-precheck.js: the shared runner behind every
 * framework's `omega deploy` network precheck.
 *
 * The STEPS are each framework's, but the runner's own first one, `omega-release`,
 * which names a newer omega and installs none, and its last, `stale-secrets`, which
 * deletes the keys at GitHub that omega sends for no target. The guarantees tested
 * here are the runner's: those two, the `--no-secrets` opt-out, list order, a soft
 * failure (a throwing step warns and the run continues, because a precheck reports),
 * a FATAL step that stops the run instead, and the `dryRun` every step receives.
 */

const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, start, writeTree, SPAWN_TIMEOUT } = require('@omega.js/devkit/test');
const { NO_REGISTRY } = require('@omega.js/devkit/test/loopback-registry');
const { omegaOut } = require('@omega.js/devkit/test/omega-out');
const { recordTools, INSTALL_TOOLS, NO_RECORDED_TOOLS } = require('@omega.js/devkit/test/recorded-tools');

const { runDeployPrecheck } = require('../../../src/deploy-precheck');
const { publishTargetSecrets } = require('../../../src/target-secrets.js');
const { hangingNpu } = require('../../lib/_hanging-npu.js');
const { keyedBrand, SOURCE, MADE_KEYS, LIVE_PROJECT } = require('../../lib/_keyed-brand.js');

const FRAMEWORK = '@omega.js/web';

// The runner's own steps, ahead of every framework's and behind them. The last says nothing of a folder with no config
const FIRST = 'omega-release';
const LAST = 'stale-secrets';

function recorder() {
  const lines = { log: [], warn: [] };
  return {
    lines,
    logger: { log: (l) => lines.log.push(l), warn: (l) => lines.warn.push(l), error: (l) => lines.warn.push(l) },
  };
}

function steps(names, throwing) {
  const ran = [];
  return {
    ran,
    steps: names.map((name) => ({
      name,
      run: () => {
        if (name === throwing) throw new Error(`${name} exploded`);
        ran.push(name);
      },
    })),
  };
}

// Linked to a folder, so there is no newer omega to look for and the first step says nothing
const LINKED = writeTree({
  'package.json': JSON.stringify({ name: 'site', private: true, dependencies: { [FRAMEWORK]: 'file:../../../omega/packages/web' } }),
}, 'devkit-precheck-');

/** The precheck of a target with no newer omega, over whatever `given` names. */
const precheck = (given) => runDeployPrecheck({ projectDir: LINKED, options: {}, framework: FRAMEWORK, env: ownEnv(NO_REGISTRY), ...given });

/**
 * The precheck of a target with omega `installed`, npm set to a registry whose newest omega is `latest`. Its npu, sfw and
 * npm are stand-ins.
 * @param {object} t - The case
 * @param {string} installed
 * @param {string} latest
 * @param {{ options?: object, setting?: object }} [given] - The deploy's own flags, and npm's setting in place of that registry
 * @returns {Promise<{ result: object, said: string[], lines: object, ran: string[], installs: string[], asked: string[] }>} The
 *   answer; every line in order, and by level; the framework's steps that ran; each install started; and the paths the registry was asked for
 */
async function precheckBehind(t, installed, latest, { options = {}, setting = {} } = {}) {
  const projectDir = mkTmp('devkit-precheck-');
  const { setting: own, asked } = await omegaOut(t, projectDir, FRAMEWORK, { installed, latest });
  const { env: { PATH }, ran: commands } = recordTools(INSTALL_TOOLS);
  const { logger, lines } = recorder();
  const said = [];
  const heard = (write) => (line) => { said.push(line); write(line); };
  const { ran, steps: list } = steps(['first', 'second']);
  list[0].run = ({ log }) => { ran.push('first'); log('the first step speaks'); };

  const result = await runDeployPrecheck({
    projectDir, options, framework: FRAMEWORK, steps: list,
    logger: { log: heard(logger.log), warn: heard(logger.warn), error: heard(logger.error) },
    env: ownEnv({ ...own, PATH, ...setting }),
  });
  return { result, said, lines, ran, installs: commands().filter((command) => command.includes(' install')), asked };
}

// What the framework's step says in DEPLOY
const NEXT = 'THE NEXT STEP';

// A target's precheck as a process of its own, since a look that blocks would hold this one, and the registry in it
const DEPLOY = `const { runDeployPrecheck } = require(${JSON.stringify(require.resolve('../../../src/deploy-precheck'))});
const say = (line) => console.log(line);
runDeployPrecheck({
  projectDir: process.cwd(), options: {}, framework: ${JSON.stringify(FRAMEWORK)},
  steps: [{ name: 'next', run: () => say(${JSON.stringify(NEXT)}) }], logger: { log: say, warn: say, error: say },
});
`;

describe('deploy-precheck', () => {
  // ─── A newer omega ───────────────────────────────────────────────────
  test('a target that is behind hears it ahead of the first step, goes on with every step, and installs nothing', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const { result, said, installs } = await precheckBehind(t, '0.57.0', '0.58.0');

    assert.deepStrictEqual(said, [
      "omega 0.58.0 is out, and this target has 0.57.0, which is what this deploy sends out. To move every target: npx omega update at the project's root.",
      'the first step speaks',
    ]);
    assert.deepStrictEqual(result.ran, [FIRST, 'first', 'second', LAST]);
    assert.deepStrictEqual(installs, []);
  });

  test('a breaking release is named with the command that takes it', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const { said } = await precheckBehind(t, '0.57.0', '1.0.0');

    assert.ok(said[0].startsWith('omega 1.0.0 is out, and this target has 0.57.0'), said.join('\n'));
    assert.ok(said[0].includes('npx omega update --major'), said[0]);
  });

  test('a registry that does not answer is one warning, and every step runs', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const { result, lines } = await precheckBehind(t, '0.57.0', '0.58.0', { setting: NO_REGISTRY });

    assert.deepStrictEqual(result.ran, ['first', 'second', LAST]);
    assert.strictEqual(lines.warn.length, 1, lines.warn.join('\n'));
    assert.ok(lines.warn[0].startsWith(`${FIRST} failed during the deploy precheck (non-fatal): `), lines.warn[0]);
  });

  // The npu is let go only once the case is over, so whatever went on did not wait for it
  test('an npu that hangs, asked for itself or for what it holds back, is given up on: one warning, the next step runs, and the deploy ends with nothing of npu left', { skip: NO_RECORDED_TOOLS }, async (t) => {
    await Promise.all(['', '--version'].map(async (answers) => {
      const npu = hangingNpu(t, answers);
      const dir = writeTree({ 'deploy.js': DEPLOY }, 'devkit-precheck-');
      const { setting } = await omegaOut(t, dir, FRAMEWORK, { installed: '0.57.0', latest: '0.58.0' });

      const run = start(process.execPath, ['deploy.js'], { cwd: dir, env: ownEnv({ ...setting, PATH: npu.PATH }) });
      t.after(() => run.end('SIGKILL'));
      const { status } = await run.done;

      const what = `npu answers ${answers || 'nothing'}\n${run.output()}`;
      const lines = run.output().split('\n').filter(Boolean);
      assert.strictEqual(npu.isAsked(), true, what);
      assert.strictEqual(status, 0, what);
      assert.strictEqual(lines.length, 2, what);
      assert.ok(lines[0].startsWith(`${FIRST} failed during the deploy precheck (non-fatal): `), what);
      assert.strictEqual(lines[1], NEXT, what);
      await t.waitFor(() => assert.deepStrictEqual(npu.left(), [], what), { timeout: SPAWN_TIMEOUT });
    }));
  });

  test('--no-secrets skips every step, asks the registry nothing and returns the opt-out marker', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const { result, lines, ran, asked } = await precheckBehind(t, '0.57.0', '0.58.0', { options: { secrets: false } });

    assert.deepStrictEqual(result, { skipped: 'opt-out' });
    assert.deepStrictEqual(ran, [], 'no step runs');
    assert.deepStrictEqual(asked, []);
    assert.match(lines.log.join('\n'), /--no-secrets/, 'the opt-out is announced');
  });

  // ─── The framework's own steps ───────────────────────────────────────
  test('steps run in list order and `ran` names the ones that finished', async () => {
    const { logger } = recorder();
    const { ran, steps: list } = steps(['first', 'second', 'third']);

    const result = await precheck({ logger, steps: list });

    assert.deepStrictEqual(ran, ['first', 'second', 'third']);
    assert.deepStrictEqual(result.ran, [FIRST, ...ran, LAST]);
  });

  test('a throwing step is a warning, not a stop: a precheck reports', async () => {
    const { logger, lines } = recorder();
    const { ran, steps: list } = steps(['first', 'boom', 'third'], 'boom');

    const result = await precheck({ logger, steps: list });

    assert.deepStrictEqual(ran, ['first', 'third'], 'the run continues past the failure');
    assert.deepStrictEqual(result.ran, [FIRST, 'first', 'third', LAST], 'a failed step is not reported as run');
    assert.match(lines.warn.join('\n'), /boom failed during the deploy precheck \(non-fatal\): boom exploded/);
  });

  test('every step gets the projectDir, the env object the caller passed and the two loggers', async () => {
    const { logger, lines } = recorder();
    const seen = [];
    const list = [{ name: 'probe', run: (input) => { seen.push(input); input.log('hi'); input.warn('careful'); } }];
    const env = ownEnv({ ...NO_REGISTRY, OMEGA_ENVIRONMENT: 'testing' });

    await precheck({ logger, env, steps: list });

    assert.strictEqual(seen[0].projectDir, LINKED);
    assert.ok(seen[0].env === env, 'the very object, so a key a step writes reaches the deploy');
    assert.deepStrictEqual(lines.log, ['hi']);
    assert.deepStrictEqual(lines.warn, ['careful']);
  });

  test('a FATAL step STOPS the run: the deploy never reaches its dispatch', async () => {
    const { logger } = recorder();
    const ran = [];
    const list = [
      { name: 'first', run: () => ran.push('first') },
      { name: 'push-secrets', fatal: true, run: () => { throw new Error('3 secret(s) are empty'); } },
      { name: 'third', run: () => ran.push('third') },
    ];

    await assert.rejects(precheck({ logger, steps: list }), { message: /push-secrets failed during the deploy precheck: 3 secret\(s\) are empty/ });

    assert.deepStrictEqual(ran, ['first'], 'nothing after the fatal step runs');
  });

  test('a step that answers failed keys failed: fatal, it stops the run naming each one and its reason', async () => {
    const { logger, lines } = recorder();
    const run = () => ({ published: ['GOOD'], failed: [{ key: 'ONE', message: 'HTTP 403: no access' }, { key: 'TWO', message: 'HTTP 422: too long' }] });

    await assert.rejects(precheck({ logger, steps: [{ name: 'push-secrets', fatal: true, run }] }), {
      message: 'push-secrets failed during the deploy precheck: ONE: HTTP 403: no access; TWO: HTTP 422: too long',
    });

    assert.deepStrictEqual(await precheck({ logger, steps: [{ name: 'soft', run }] }), { ran: [FIRST, LAST] });
    assert.strictEqual(lines.warn.length, 1);
    // Nothing failed is a step that ran
    assert.deepStrictEqual(await precheck({ logger, steps: [{ name: 'all sent', fatal: true, run: () => ({ published: ['GOOD'], failed: [] }) }] }), { ran: [FIRST, 'all sent', LAST] });
  });

  test('dryRun reaches every step, and defaults to false', async () => {
    const { logger } = recorder();
    const seen = [];
    const list = [{ name: 'probe', run: ({ dryRun }) => seen.push(dryRun) }];

    await precheck({ logger, steps: list, dryRun: true });
    await precheck({ logger, steps: list });

    assert.deepStrictEqual(seen, [true, false]);
  });
});

describe('the last step of a deploy\'s check: the keys GitHub keeps', { skip: NO_RECORDED_TOOLS }, () => {
  const KEYS = { ...MADE_KEYS, MY_KEY: 'made-up-own' };
  const WITH_OLD_KEY = [...Object.keys(KEYS), 'OLD_KEY'];
  const WITH_EDGE_KEY = [...WITH_OLD_KEY, 'OMEGA_EDGE_KEY'];

  /** A brand with a website and a backend on a live project, whose repo holds the key of each, and an old one. */
  const brandWithOldKey = (options) => keyedBrand({ web: 'web', backend: 'backend' }, { lines: LIVE_PROJECT, keys: KEYS, held: WITH_OLD_KEY, ...options });

  /** The lines that name each of these. */
  const naming = (said, ...words) => said.filter((line) => words.every((word) => line.includes(word)));

  /** The check of the website's deploy, whose own step sends its keys as every framework's does: its answer, and all it said. */
  async function deployWebsite(brand, given) {
    const { logger, lines } = recorder();
    const send = {
      name: 'push-secrets',
      fatal: true,
      run: ({ projectDir, log, warn, dryRun, env }) => publishTargetSecrets({ targetDir: projectDir, target: 'web', logger: { log, warn, error: warn }, dryRun, env }),
    };
    const result = await precheck({ projectDir: brand.dirOf('web'), env: { ...brand.env, ...NO_REGISTRY }, logger, steps: [send], ...given });
    return { result, lines, said: [...lines.log, ...lines.warn] };
  }

  /** What was written at GitHub, in order. */
  const writesOf = (brand) => brand.gh().filter((call) => /^secret (set|delete) /.test(call));

  test('a key that omega sends for no target is deleted after the keys are sent, one line names it, and the backend\'s keys stay', async () => {
    const brand = brandWithOldKey();

    const { result, said } = await deployWebsite(brand);

    assert.deepStrictEqual(result.ran, [FIRST, 'push-secrets', LAST]);
    assert.deepStrictEqual(writesOf(brand), [`secret set MY_KEY --repo ${SOURCE}`, `secret delete OLD_KEY --repo ${SOURCE}`]);
    assert.strictEqual(naming(said, 'OLD_KEY', SOURCE).length, 1, said.join('\n'));
  });

  // The next backend deploy from here stops on that key, and only while GitHub lists it
  test('the edge key that this .env lacks stays at GitHub, though the other old key goes: one line names it with the way to bring it and to drop it by hand, and no value is shown', async () => {
    const brand = brandWithOldKey({ held: WITH_EDGE_KEY });

    const { result, said } = await deployWebsite(brand);

    assert.deepStrictEqual(result.ran, [FIRST, 'push-secrets', LAST]);
    assert.deepStrictEqual(writesOf(brand), [`secret set MY_KEY --repo ${SOURCE}`, `secret delete OLD_KEY --repo ${SOURCE}`]);
    assert.strictEqual(naming(said, 'OLD_KEY', SOURCE).length, 1, said.join('\n'));
    assert.strictEqual(naming(said, 'Copy it here', `gh secret delete OMEGA_EDGE_KEY --repo ${SOURCE}`).length, 1, said.join('\n'));
    assert.deepStrictEqual(Object.values(KEYS).filter((value) => said.some((line) => line.includes(value))), []);
  });

  test('where the edge key is all that this .env lacks, a deploy deletes nothing', async () => {
    const brand = brandWithOldKey({ held: [...Object.keys(KEYS), 'OMEGA_EDGE_KEY'] });

    const { result } = await deployWebsite(brand);

    assert.deepStrictEqual(result.ran, [FIRST, 'push-secrets', LAST]);
    assert.deepStrictEqual(writesOf(brand), [`secret set MY_KEY --repo ${SOURCE}`]);
  });

  test('a dry run plans the same delete by name, never the edge key\'s, and writes nothing', async () => {
    const brand = brandWithOldKey({ held: WITH_EDGE_KEY });

    const { said } = await deployWebsite(brand, { dryRun: true });

    const plans = naming(said, 'Dry run: would delete');
    assert.strictEqual(plans.length, 1, said.join('\n'));
    assert.deepStrictEqual(['OLD_KEY', 'OMEGA_EDGE_KEY'].map((name) => plans[0].includes(name)), [true, false], plans[0]);
    assert.deepStrictEqual(writesOf(brand), []);
  });

  test('--no-secrets asks GitHub nothing, so nothing is deleted', async () => {
    const brand = brandWithOldKey();

    await deployWebsite(brand, { options: { secrets: false } });

    assert.deepStrictEqual(brand.gh(), []);
  });

  test('where GitHub refuses one of two deletes, one line names the key that went and one warning the refused key and the reason, and the deploy goes on', async () => {
    const brand = brandWithOldKey({ held: [...WITH_OLD_KEY, 'OLDER_KEY'], answers: { 'secret delete OLD_KEY': { status: 1, stderr: 'HTTP 403: Must have admin rights to Repository.\n' } } });

    const { result, lines } = await deployWebsite(brand);

    assert.strictEqual(naming(lines.log, 'OLDER_KEY').length, 1, lines.log.join('\n'));
    assert.deepStrictEqual(result.ran, [FIRST, 'push-secrets']);
    assert.strictEqual(lines.warn.length, 1, lines.warn.join('\n'));
    for (const words of ['OLD_KEY', 'HTTP 403: Must have admin rights']) assert.ok(lines.warn[0].includes(words), lines.warn[0]);
  });

  test('a send that GitHub refuses stops the deploy, and nothing is deleted', async () => {
    const brand = brandWithOldKey({ answers: { 'secret set MY_KEY': { status: 1, stdin: true, stderr: 'HTTP 403: no access\n' } } });

    await assert.rejects(deployWebsite(brand), { message: 'push-secrets failed during the deploy precheck: MY_KEY: HTTP 403: no access' });

    assert.deepStrictEqual(writesOf(brand), [`secret set MY_KEY --repo ${SOURCE}`]);
  });

  test('where the keys that may stay cannot be told, nothing is deleted, one line says why, and the deploy goes on', async () => {
    const brand = brandWithOldKey({ keys: MADE_KEYS });

    const { said } = await deployWebsite(brand);

    assert.strictEqual(naming(said, '.env', 'MY_KEY', 'OLD_KEY').length, 1, said.join('\n'));
    assert.deepStrictEqual(writesOf(brand), []);
  });
});
