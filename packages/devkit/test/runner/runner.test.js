/**
 * createRunner with drivers: app rows reporting by id, host rows handing out
 * ctx extras, the row filter, opt-in lanes and the default layer. Each run is
 * one scenario of _fixtures/drive-runner.js in its own process.
 */
const { describe, test, expect } = require('@omega.js/devkit/test');
const { runScenario, failureOf, names } = require('./_fixtures/helpers.js');

const IN_APP_STACK = 'AssertionError: in-app failure\n    at inApp (background.js:7:3)';

const byName = (result, name) => result.tests.find((t) => t.name === name);

describe('createRunner and drivers', () => {
  test('case-61 an app row driver reports pass, fail with its stack, and skip by id', () => {
    const { result, error, output } = runScenario('app-reports');

    expect(error, output).toBeNull();
    expect(result.passed).toBe(1);
    expect(result.failed).toBe(1);
    expect(result.skipped).toBe(1);
    expect(byName(result, 'reports pass')).toHaveProperty('status', 'pass');
    expect(byName(result, 'reports skip')).toHaveProperty('status', 'skip');
    const failure = byName(result, 'reports fail');
    expect(failure).toHaveProperty('status', 'fail');
    expect(failure).toHaveProperty('layer', 'background');
    expect(failure.error.stack).toBe(IN_APP_STACK);
  });

  test('case-62 an app case that never reports fails once the layer ends', () => {
    const { result, error, output } = runScenario('app-unreported');

    expect(error, output).toBeNull();
    expect(byName(result, 'reports pass')).toHaveProperty('status', 'pass');
    for (const name of ['reports fail', 'reports skip']) {
      const test = byName(result, name);
      expect(test, name).toHaveProperty('status', 'fail');
      expect(test.error.message, name).toContain('the background layer ended before this case reported');
    }
  });

  test('case-63 a host row case gets the extras its driver returned, and stop runs once after the last case', () => {
    const { result, error, calls, output } = runScenario('host-extras');

    expect(error, output).toBeNull();
    expect(result.failed, JSON.stringify(result.tests)).toBe(0);
    expect(result.passed).toBe(2);
    expect(calls.filter((call) => call === 'stop')).toStrictEqual(['stop']);
    const stopAt = calls.indexOf('stop');
    expect(calls.indexOf('case:first host case')).toBeLessThan(stopAt);
    expect(calls.indexOf('case:second host case')).toBeGreaterThan(-1);
    expect(calls.indexOf('case:second host case')).toBeLessThan(stopAt);
  });

  test('case-64 a row that needs a driver and has none fails the run naming the layer', () => {
    const scenario = runScenario('no-driver');
    const { failed, text } = failureOf(scenario);

    expect(failed, scenario.output).toBe(true);
    expect(text).toContain('background');
  });

  test('case-65 --layer runs one row, and an unknown name fails listing the rows', () => {
    const one = runScenario('layer', 'build');
    expect(one.error, one.output).toBeNull();
    expect(names(one.result)).toStrictEqual(['build case']);
    expect(one.result.tests[0]).toHaveProperty('status', 'pass');
    expect(one.calls, 'the main row driver never started').not.toContain('start');

    const unknown = runScenario('layer', 'nope');
    const { failed, text } = failureOf(unknown);
    expect(failed, unknown.output).toBe(true);
    for (const row of ['build', 'main', 'renderer', 'boot']) {
      expect(text, `names the ${row} row`).toContain(row);
    }
  });

  test('case-66 a lane directory is skipped by default and runs under --lane', () => {
    const plain = runScenario('lanes');
    expect(plain.error, plain.output).toBeNull();
    expect(names(plain.result)).toStrictEqual(['plain case']);

    const lane = runScenario('lanes', 'live');
    expect(lane.error, lane.output).toBeNull();
    expect(names(lane.result)).toContain('live case');
  });

  test('case-67 a suite naming no layer runs on the framework default layer', () => {
    const { result, error, output } = runScenario('default-layer');

    expect(error, output).toBeNull();
    expect(result.tests.length).toBe(1);
    expect(result.tests[0]).toHaveProperty('layer', 'build');
    expect(result.tests[0]).toHaveProperty('status', 'pass');
  });

  test('an extended run warns with the extendedModeLines the runner was given', () => {
    const { error, output } = runScenario('extended-lines');

    expect(error, output).toBeNull();
    expect(output).toContain('TEST_EXTENDED_MODE IS TRUE');
    expect(output).toContain('fixture extended detail');
    expect(output, 'the given lines replace the default').not.toContain('Suites call REAL external services');
  });
});
