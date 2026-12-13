// Build-layer tests for the canonical `build` verb. The synced projectScripts
// `build` is the thin `omega build` alias, so the verb must run the pipeline
// ITSELF (clean, then the gulp build task under OMEGA_BUILD_MODE) and never
// shell back to `npm run build` (that would recurse forever). Mirrors desktop's
// suite of the same path.

const path = require('path');
const fs   = require('fs');
const assert = require('node:assert/strict');
const { describe, test, steps, withEnv, stubModule } = require('@omega.js/extension/test');
const { projectScripts } = require('../../../dist/vendor/devkit/verb-scripts.js');

const SRC          = path.join(__dirname, '..', '..', '..', 'dist');
const CLI_PATH     = path.join(SRC, 'cli.js');
const COMMANDS_DIR = path.join(SRC, 'commands');

const build = require(path.join(COMMANDS_DIR, 'build.js'));

// Record the steps a plan runs, in order, without executing anything real.
// The step implementations are the seam runPlan already takes as an argument:
// nothing is faked, we just hand it a recorder instead of the real runners (a
// real gulp package build has no place in a unit test).
function recorder(log) {
  const record = (type) => (options, step) => { log.push(step.task ? `${type}:${step.task}` : type); };
  return { clean: record('clean'), gulp: record('gulp') };
}

/** Seat `fn` as the command module `name`, answering the undo. */
function stubCommand(name, fn) {
  return stubModule(path.join(COMMANDS_DIR, `${name}.js`), fn);
}

function freshCli() {
  delete require.cache[CLI_PATH];
  return require(CLI_PATH);
}

// OMEGA_ENVIRONMENT rides the list because it is the ONE environment input and
// src/build.js WRITES it at load from the lane, so clearing the build-mode flag
// without it leaves the previous lane's word in the process for the next suite.
const CLEARED = { OMEGA_ENVIRONMENT: undefined, OMEGA_BUILD_MODE: undefined };

describe('build verb: the CLI owns the pipeline and its build-mode flag', () => {
  const step = steps();

  test('positional "build" routes to commands/build.js', step(async () => {
    let invoked = false;
    const undo = stubCommand('build', async () => { invoked = true; });
    try {
      const Main = freshCli();
      await new Main().process({ _: ['build'] });
      assert.strictEqual(invoked, true);
    } finally {
      undo();
    }
  }));

  test('alias "-b" routes to the build command, like every sibling CLI', step(async () => {
    let invoked = false;
    const undo = stubCommand('build', async () => { invoked = true; });
    try {
      const Main = freshCli();
      await new Main().process({ _: [], b: true });
      assert.strictEqual(invoked, true);
    } finally {
      undo();
    }

    const { aliases } = freshCli().config;
    assert.strictEqual(aliases.build.includes('-b'), true);
    assert.strictEqual(aliases.build.includes('--build'), true);
  }));

  test('build: OMEGA_BUILD_MODE + clean → gulp build', step(() => {
    const plan = build.plan({});
    assert.strictEqual(plan.env.OMEGA_BUILD_MODE, 'true');
    assert.deepStrictEqual(plan.steps.map((s) => (s.task ? `${s.type}:${s.task}` : s.type)), ['clean', 'gulp:build']);
  }));

  test('runPlan sets the env flag and runs the steps in order', step(async () => {
    const log = [];
    await withEnv(CLEARED, async () => {
      await build.runPlan(build.plan({}), {}, recorder(log));
      assert.strictEqual(process.env.OMEGA_BUILD_MODE, 'true');
    });
    assert.deepStrictEqual(log, ['clean', 'gulp:build']);
  }));

  test('build --cached-only hands the flag to the gulp lane, and a plain build does not', step(async () => {
    const lanes = [];
    const runners = { clean: () => {}, gulp: (options, step) => { lanes.push([step.task, ...step.args]); } };

    await withEnv(CLEARED, async () => {
      await build.runPlan(build.plan({ 'cached-only': true, cachedOnly: true }), {}, runners);
      await build.runPlan(build.plan({}), {}, runners);
    });

    // The translate task reads the flag off the gulp lane's own command line
    assert.deepStrictEqual(lanes, [['build', '--cached-only'], ['build']]);
  }));

  test('every plan step type has a runner in the RUNNERS table', step(() => {
    const known = Object.keys(build.RUNNERS);
    for (const step of build.plan({}).steps) {
      assert.strictEqual(known.includes(step.type), true);
    }
  }));

  test('the verb never shells back to `npm run build` (the recursion the alias would cause)', step(() => {
    // Comments may NAME the forbidden command (the header documents the
    // recursion rule); the guard polices code only.
    const source = fs.readFileSync(path.join(COMMANDS_DIR, 'build.js'), 'utf8')
      .replace(/\/\/[^\n]*/g, '')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    assert.strictEqual(/npm run build/.test(source), false);
    assert.strictEqual(source.includes('npm run gulp -- '), true);
  }));

  test('the scaffolded build script is the thin `omega build` alias the verb table derives', step(() => {
    const pkg = JSON.parse(fs.readFileSync(path.join(SRC, '..', 'package.json'), 'utf8'));
    assert.strictEqual(projectScripts(pkg).build, 'omega build');
  }));
});
