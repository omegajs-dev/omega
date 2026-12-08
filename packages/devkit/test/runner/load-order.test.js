/**
 * When the runner loads a suite file: a one-row framework loads each file right
 * before its cases run, after the previous file's cleanup, and a framework with
 * several rows loads every file up front. Each run is one scenario of
 * _fixtures/drive-runner.js in its own process.
 */
const path = require('node:path');

const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const { runScenario, names } = require('./_fixtures/helpers.js');

const byName = (result, name) => result.tests.find((t) => t.name === name);

describe('createRunner suite load order', () => {
  test('a one-row framework: a module one file mocks at load and restores in cleanup never reaches the next file', () => {
    const { result, error, output } = runScenario('one-row', 'lazy-load');

    assert.strictEqual(error, null, output);
    const real = byName(result, 'reads the real module');
    assert.strictEqual(real.status, 'pass', JSON.stringify(result.tests));
    assert.strictEqual(result.passed, 2);
    assert.strictEqual(result.failed, 0);
  });

  test('a one-row framework: each file loads after the previous file has run its cases and its cleanup', () => {
    const { calls, error, output } = runScenario('one-row', 'lazy-load');

    assert.strictEqual(error, null, output);
    assert.deepStrictEqual(calls, ['load A', 'case A', 'cleanup A', 'load B', 'case B']);
  });

  test('a one-row framework: a file that throws on load fails the run naming it, and the files around it still run', () => {
    const { result, error, output } = runScenario('one-row', 'lazy-throw');

    assert.strictEqual(error, null, output);
    assert.strictEqual(result.failed, 1);
    const failure = result.tests.find((t) => t.status === 'fail');
    assert.strictEqual(path.basename(failure.file), 'b.test.js');
    assert.ok(failure.error.message.includes('broken at load'));
    assert.strictEqual(result.passed, 3);
    for (const name of ['first good case', 'second good case', 'last good case']) {
      const good = byName(result, name);
      assert.strictEqual(good.status, 'pass', name);
    }
  });

  test('a one-row framework: --filter on a suite description reports only that suite, its heading once', () => {
    const { result, error, output } = runScenario('one-row-filter', 'mocking suite');

    assert.strictEqual(error, null, output);
    assert.deepStrictEqual(names(result), ['mocking case']);
    assert.strictEqual(result.passed, 1);
    assert.strictEqual(output.split('⤷ mocking suite').length - 1, 1, output);
    assert.ok(!output.includes('reading suite'));
  });

  test('a framework with several rows loads every file up front to learn its row, and a host row loads each file again when its turn comes', () => {
    const { result, calls, error, output } = runScenario('several-rows');

    assert.strictEqual(error, null, output);
    assert.strictEqual(result.passed, 2);
    assert.deepStrictEqual(calls, ['load A', 'load B', 'load A', 'case A', 'load B', 'case B']);
  });
});
