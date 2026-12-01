/**
 * When the runner loads a suite file: a one-row framework loads each file right
 * before its cases run, after the previous file's cleanup, and a framework with
 * several rows loads every file up front. Each run is one scenario of
 * _fixtures/drive-runner.js in its own process.
 */
const path = require('node:path');

const { describe, test, expect } = require('@omega.js/devkit/test');
const { runScenario, names } = require('./_fixtures/helpers.js');

const byName = (result, name) => result.tests.find((t) => t.name === name);

describe('createRunner suite load order', () => {
  test('a one-row framework: a module one file mocks at load and restores in cleanup never reaches the next file', () => {
    const { result, error, output } = runScenario('one-row', 'lazy-load');

    expect(error, output).toBeNull();
    expect(byName(result, 'reads the real module'), JSON.stringify(result.tests)).toHaveProperty('status', 'pass');
    expect(result.passed).toBe(2);
    expect(result.failed).toBe(0);
  });

  test('a one-row framework: each file loads after the previous file has run its cases and its cleanup', () => {
    const { calls, error, output } = runScenario('one-row', 'lazy-load');

    expect(error, output).toBeNull();
    expect(calls).toStrictEqual(['load A', 'case A', 'cleanup A', 'load B', 'case B']);
  });

  test('a one-row framework: a file that throws on load fails the run naming it, and the files around it still run', () => {
    const { result, error, output } = runScenario('one-row', 'lazy-throw');

    expect(error, output).toBeNull();
    expect(result.failed).toBe(1);
    const failure = result.tests.find((t) => t.status === 'fail');
    expect(path.basename(failure.file)).toBe('b.test.js');
    expect(failure.error.message).toContain('broken at load');
    expect(result.passed).toBe(3);
    for (const name of ['first good case', 'second good case', 'last good case']) {
      expect(byName(result, name), name).toHaveProperty('status', 'pass');
    }
  });

  test('a one-row framework: --filter on a suite description reports only that suite, its heading once', () => {
    const { result, error, output } = runScenario('one-row-filter', 'mocking suite');

    expect(error, output).toBeNull();
    expect(names(result)).toStrictEqual(['mocking case']);
    expect(result.passed).toBe(1);
    expect(output.split('⤷ mocking suite').length - 1, output).toBe(1);
    expect(output).not.toContain('reading suite');
  });

  test('a framework with several rows loads every file up front to learn its row, and a host row loads each file again when its turn comes', () => {
    const { result, calls, error, output } = runScenario('several-rows');

    expect(error, output).toBeNull();
    expect(result.passed).toBe(2);
    expect(calls).toStrictEqual(['load A', 'load B', 'load A', 'case A', 'load B', 'case B']);
  });
});
