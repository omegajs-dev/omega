// Build-layer tests for the `dev` verb, what the target's `start` script runs:
// clean, then the gulp default task (build, then launch electron), with the
// `--` flags it was given forwarded to the gulp lane. No build-mode flag, and
// never a shell-out back to `npm start` (that script IS this verb).

const path = require('path');
const fs   = require('fs');
const assert = require('node:assert/strict');
const { describe, test, steps, withEnv } = require('@omega.js/desktop/test');

const SRC      = path.join(__dirname, '..', '..', '..', '..', 'dist');
const pipeline = require(path.join(SRC, 'utils', 'build-pipeline.js'));
const dev      = require(path.join(SRC, 'commands', 'dev.js'));

const stepsOf = (plan) => plan.steps.map((s) => (s.task ? `${s.type}:${s.task}` : s.type));

describe('dev verb: clean, then the gulp default task', () => {
  const step = steps();

  test('dev: clean → gulp default, no build-mode flag', step(() => {
    const plan = dev.plan({}, []);
    assert.deepStrictEqual(stepsOf(plan), ['clean', 'gulp:default']);
    assert.strictEqual(plan.env.OMEGA_BUILD_MODE, undefined);
  }));

  test('dev forwards its `--` flags to the gulp lane (`npm start -- --remote-debugging-port=9222`)', step(() => {
    const plan = dev.plan({}, ['dev', '--remote-debugging-port=9222', 'stray', '--debug']);
    assert.deepStrictEqual(plan.steps[1].args, ['--remote-debugging-port=9222', '--debug']);
    assert.strictEqual(pipeline.gulpCommand('default', plan.steps[1].args), 'npm run gulp -- default --remote-debugging-port=9222 --debug');
  }));

  test('runPipeline runs the dev plan in order and leaves the build-mode flag unset', step(async () => {
    const log = [];
    const record = (type) => (options, step) => { log.push(step.task ? `${type}:${step.task}` : type); };
    await withEnv(['OMEGA_BUILD_MODE'], async () => {
      await pipeline.runPipeline(dev.plan({}, []), {}, { clean: record('clean'), gulp: record('gulp') });
      assert.strictEqual(process.env.OMEGA_BUILD_MODE, undefined);
    });
    assert.deepStrictEqual(log, ['clean', 'gulp:default']);
  }));

  test('the CLI answers dev and its aliases, and the verb never shells back to `npm start`', step(() => {
    const { aliases } = require(path.join(SRC, 'cli.js')).config;
    assert.deepStrictEqual(aliases.dev, ['serve', 'start', '--dev']);

    const source = fs.readFileSync(path.join(SRC, 'commands', 'dev.js'), 'utf8')
      .replace(/\/\/[^\n]*/g, '')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    assert.strictEqual(/npm (run )?start/.test(source), false);
  }));
});
