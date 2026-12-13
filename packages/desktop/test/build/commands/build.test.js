// Build-layer tests for the canonical build verbs (build / package / publish).
// The synced projectScripts are thin `omega <verb>` aliases, so each verb must
// run the pipeline ITSELF (clean, gulp task) and never shell back to
// `npm run build` / `npm run publish` (that would recurse forever).
//
// There is no `setup` step: the local scaffold runs inside the gulp `defaults`
// task. Nothing COPIES signing material: the tree is read in place and the env
// load derives the paths to it.

const path = require('path');
const fs   = require('fs');

const commandsDir = path.join(__dirname, '..', '..', '..', 'dist', 'commands');
const pipeline    = require(path.join(__dirname, '..', '..', '..', 'dist', 'utils', 'build-pipeline.js'));

const build   = require(path.join(commandsDir, 'build.js'));
const pkg     = require(path.join(commandsDir, 'package.js'));
const publish = require(path.join(commandsDir, 'publish.js'));
const assert = require('node:assert/strict');
const { describe, test, steps, withEnv } = require('@omega.js/desktop/test');

// Record the steps a plan runs, in order, without executing anything real. The step
// implementations are the seam the pipeline takes as an argument: nothing is faked,
// it is handed a recorder instead of the real runners (no real gulp package build).
function recorder(log) {
  const record = (type) => (options, step) => { log.push(step.task ? `${type}:${step.task}` : type); };
  return {
    clean: record('clean'),
    'ship-keys': record('ship-keys'),
    'validate-certs': record('validate-certs'),
    gulp: record('gulp'),
  };
}

// OMEGA_ENVIRONMENT rides the list because it is the ONE environment input and
// src/build.js WRITES it at load from the lane, so clearing a lane flag
// without clearing it leaves the previous lane's word in the process.
const CLEARED = { OMEGA_ENVIRONMENT: undefined, OMEGA_BUILD_MODE: undefined, OMEGA_IS_PUBLISH: undefined };

describe('build verbs: the CLI owns the pipeline and its env flags', () => {
  const step = steps();

  test('build: OMEGA_BUILD_MODE + clean → gulp build', step(() => {
    const plan = build.plan({});
    assert.strictEqual(plan.env.OMEGA_BUILD_MODE, 'true');
    assert.deepStrictEqual(plan.steps.map((s) => (s.task ? `${s.type}:${s.task}` : s.type)), ['clean', 'gulp:build']);
  }));

  test('package: OMEGA_BUILD_MODE + clean → gulp packageBuild', step(() => {
    const plan = pkg.plan({});
    assert.strictEqual(plan.env.OMEGA_BUILD_MODE, 'true');
    assert.deepStrictEqual(plan.steps.map((s) => (s.task ? `${s.type}:${s.task}` : s.type)), ['clean', 'gulp:packageBuild']);
  }));

  test('package --quick: same steps, gulp packageQuick', step(() => {
    const plan = pkg.plan({ quick: true });
    assert.deepStrictEqual(plan.steps.map((s) => (s.task ? `${s.type}:${s.task}` : s.type)), ['clean', 'gulp:packageQuick']);
    assert.strictEqual(pkg.plan({ q: true }).steps[1].task, 'packageQuick');
  }));

  test('publish: both flags + ship-keys → validate-certs → gulp publish (no clean)', step(() => {
    const plan = publish.plan({});
    assert.strictEqual(plan.env.OMEGA_BUILD_MODE, 'true');
    assert.strictEqual(plan.env.OMEGA_IS_PUBLISH, 'true');
    assert.deepStrictEqual(plan.steps.map((s) => (s.task ? `${s.type}:${s.task}` : s.type)), ['ship-keys', 'validate-certs', 'gulp:publish']);
  }));

  test('publish --local: clean → ship-keys → validate-certs → gulp publish', step(() => {
    const plan = publish.plan({ local: true });
    assert.deepStrictEqual(plan.steps.map((s) => (s.task ? `${s.type}:${s.task}` : s.type)), ['clean', 'ship-keys', 'validate-certs', 'gulp:publish']);
  }));

  // A shipped format with no credential is a release that dies on a
  // runner, so publish refuses FIRST, before a minute of build time, naming
  // the key, the declaration that requires it, and the walk that collects it.
  // The SAME JS runs in both lanes: CI's `npm run release:local` is this verb.
  test('publish refuses a declared format with no ship credential, naming the key and the walk', step(() => {
    const { assertShipKeys } = require(path.join(__dirname, '..', '..', '..', 'dist', 'utils', 'ship-keys.js'));
    const config = { targets: { desktop: { type: 'desktop' } }, platforms: { linux: { formats: { snap: { channels: ['stable'] } } } } };
    const shipEnv = { SNAPCRAFT_STORE_CREDENTIALS: 'blob', WIN_EV_TOKEN_PATH: '/token', WIN_CSC_KEY_PASSWORD: 'secret' };

    let message = '';
    try {
      assertShipKeys({ config, env: {} });
    } catch (error) {
      message = error.message;
    }

    assert.ok(message.includes('SNAPCRAFT_STORE_CREDENTIALS (required by platforms.linux.formats.snap'), `expected ${JSON.stringify(message)} to include ${JSON.stringify('SNAPCRAFT_STORE_CREDENTIALS (required by platforms.linux.formats.snap')}`);
    assert.ok(message.includes('omega manage --service publishing'), `expected ${JSON.stringify(message)} to include ${JSON.stringify('omega manage --service publishing')}`);

    // With the snap login and the default self-hosted pair, the same declaration ships
    assert.strictEqual(assertShipKeys({ config, env: shipEnv }).length > 0, true);
  }));

  test('publish refuses the default formats of a desktop target with an empty env, and passes a brand with no desktop target', step(() => {
    const { assertShipKeys } = require(path.join(__dirname, '..', '..', '..', 'dist', 'utils', 'ship-keys.js'));

    let message = '';
    try {
      assertShipKeys({ config: { targets: { desktop: { type: 'desktop' } } }, env: {} });
    } catch (error) {
      message = error.message;
    }

    // The snap and the signed installer are on by default, so their keys are owed
    assert.ok(message.includes('platforms.linux.formats.snap'), `expected ${JSON.stringify(message)} to include ${JSON.stringify('platforms.linux.formats.snap')}`);
    assert.ok(message.includes('SNAPCRAFT_STORE_CREDENTIALS'), `expected ${JSON.stringify(message)} to include ${JSON.stringify('SNAPCRAFT_STORE_CREDENTIALS')}`);
    assert.ok(message.includes('WIN_EV_TOKEN_PATH'), `expected ${JSON.stringify(message)} to include ${JSON.stringify('WIN_EV_TOKEN_PATH')}`);
    assert.ok(message.includes('WIN_CSC_KEY_PASSWORD'), `expected ${JSON.stringify(message)} to include ${JSON.stringify('WIN_CSC_KEY_PASSWORD')}`);

    // A config with no desktop target owes none of them
    assert.strictEqual(assertShipKeys({ config: {}, env: {} }).length > 0, true);
  }));

  test('runPipeline sets the env flags and runs the steps in order', step(async () => {
    const log = [];
    await withEnv(CLEARED, async () => {
      await pipeline.runPipeline(publish.plan({ local: true }), {}, recorder(log));
      assert.strictEqual(process.env.OMEGA_BUILD_MODE, 'true');
      assert.strictEqual(process.env.OMEGA_IS_PUBLISH, 'true');
    });
    assert.deepStrictEqual(log, ['clean', 'ship-keys', 'validate-certs', 'gulp:publish']);
  }));

  test('gulp steps shell `npm run gulp -- <task>` (the one script with no alias to recurse through)', step(() => {
    assert.strictEqual(pipeline.gulpCommand('packageQuick'), 'npm run gulp -- packageQuick');
  }));

  test('no verb shells back to `npm run build` / `npm run package` / `npm run publish`', step(() => {
    const files = [
      path.join(commandsDir, 'build.js'),
      path.join(commandsDir, 'package.js'),
      path.join(commandsDir, 'publish.js'),
      // The pipeline owns the one execute() call: a recursive shell-out
      // reintroduced HERE would pass a commands-only scan.
      path.join(__dirname, '..', '..', '..', 'dist', 'utils', 'build-pipeline.js'),
    ];
    for (const file of files) {
      // Comments may NAME the forbidden commands (the pipeline header
      // documents the recursion rule); the guard polices code only.
      const source = fs.readFileSync(file, 'utf8')
        .replace(/\/\/[^\n]*/g, '')
        .replace(/\/\*[\s\S]*?\*\//g, '');
      assert.strictEqual(/npm run (build|package|publish)/.test(source), false);
    }
  }));

  test('every plan step type has a runner in the RUNNERS table', step(() => {
    const plans = [
      build.plan({}),
      pkg.plan({}),
      pkg.plan({ quick: true }),
      publish.plan({}),
      publish.plan({ local: true }),
    ];
    const known = Object.keys(pipeline.RUNNERS);
    for (const plan of plans) {
      for (const step of plan.steps) {
        assert.ok(known.includes(step.type), `expected ${JSON.stringify(known)} to include ${JSON.stringify(step.type)}`);
      }
    }
  }));
});
