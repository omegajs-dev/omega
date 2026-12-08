/**
 * createRunner with drivers: app rows reporting by id, host rows handing out
 * ctx extras, the row filter, opt-in lanes and the default layer. Each run is
 * one scenario of _fixtures/drive-runner.js in its own process.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const { runScenario, failureOf, names } = require('./_fixtures/helpers.js');

const IN_APP_STACK = 'AssertionError: in-app failure\n    at inApp (background.js:7:3)';

const byName = (result, name) => result.tests.find((t) => t.name === name);

describe('createRunner and drivers', () => {
  test('case-61 an app row driver reports pass, fail with its stack, and skip by id', () => {
    const { result, error, output } = runScenario('app-reports');

    assert.strictEqual(error, null, output);
    assert.strictEqual(result.passed, 1);
    assert.strictEqual(result.failed, 1);
    assert.strictEqual(result.skipped, 1);
    const passed = byName(result, 'reports pass');
    assert.strictEqual(passed.status, 'pass');
    const skipped = byName(result, 'reports skip');
    assert.strictEqual(skipped.status, 'skip');
    const failure = byName(result, 'reports fail');
    assert.strictEqual(failure.status, 'fail');
    assert.strictEqual(failure.layer, 'background');
    assert.strictEqual(failure.error.stack, IN_APP_STACK);
  });

  test('case-62 an app case that never reports fails once the layer ends', () => {
    const { result, error, output } = runScenario('app-unreported');

    assert.strictEqual(error, null, output);
    const passed = byName(result, 'reports pass');
    assert.strictEqual(passed.status, 'pass');
    for (const name of ['reports fail', 'reports skip']) {
      const test = byName(result, name);
      assert.strictEqual(test.status, 'fail', name);
      assert.ok(test.error.message.includes('the background layer ended before this case reported'), name);
    }
  });

  test('case-63 a host row case gets the extras its driver returned, and stop runs once after the last case', () => {
    const { result, error, calls, output } = runScenario('host-extras');

    assert.strictEqual(error, null, output);
    assert.strictEqual(result.failed, 0, JSON.stringify(result.tests));
    assert.strictEqual(result.passed, 2);
    assert.deepStrictEqual(calls.filter((call) => call === 'stop'), ['stop']);
    const stopAt = calls.indexOf('stop');
    assert.ok(calls.indexOf('case:first host case') < stopAt);
    assert.ok(calls.indexOf('case:second host case') > (-1));
    assert.ok(calls.indexOf('case:second host case') < stopAt);
  });

  test('case-64 a row that needs a driver and has none fails the run naming the layer', () => {
    const scenario = runScenario('no-driver');
    const { failed, text } = failureOf(scenario);

    assert.strictEqual(failed, true, scenario.output);
    assert.ok(text.includes('background'));
  });

  test('case-65 --layer runs one row, and an unknown name fails listing the rows', () => {
    const one = runScenario('layer', 'build');
    assert.strictEqual(one.error, null, one.output);
    assert.deepStrictEqual(names(one.result), ['build case']);
    assert.strictEqual(one.result.tests[0].status, 'pass');
    assert.ok(!one.calls.includes('start'), 'the main row driver never started');

    const unknown = runScenario('layer', 'nope');
    const { failed, text } = failureOf(unknown);
    assert.strictEqual(failed, true, unknown.output);
    for (const row of ['build', 'main', 'renderer', 'boot']) {
      assert.ok(text.includes(row), `names the ${row} row`);
    }
  });

  test('case-66 a lane directory is skipped by default and runs under --lane', () => {
    const plain = runScenario('lanes');
    assert.strictEqual(plain.error, null, plain.output);
    assert.deepStrictEqual(names(plain.result), ['plain case']);

    const lane = runScenario('lanes', 'live');
    assert.strictEqual(lane.error, null, lane.output);
    assert.ok(names(lane.result).includes('live case'));
  });

  test('case-67 a suite naming no layer runs on the framework default layer', () => {
    const { result, error, output } = runScenario('default-layer');

    assert.strictEqual(error, null, output);
    assert.strictEqual(result.tests.length, 1);
    assert.strictEqual(result.tests[0].layer, 'build');
    assert.strictEqual(result.tests[0].status, 'pass');
  });

  test('an extended run warns with the extendedModeLines the runner was given', () => {
    const { error, output } = runScenario('extended-lines');

    assert.strictEqual(error, null, output);
    assert.ok(output.includes('TEST_EXTENDED_MODE IS TRUE'));
    assert.ok(output.includes('fixture extended detail'));
    assert.ok(!output.includes('Suites call REAL external services'), 'the given lines replace the default');
  });
});
