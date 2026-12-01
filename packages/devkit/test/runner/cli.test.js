/**
 * The runner end to end: `cli.js` driven on a fixture in a child process,
 * read through `--reporter=json` (or the pretty report), with its exit code.
 */
const fs = require('node:fs');
const { describe, test, expect } = require('@omega.js/devkit/test');
const { runCli, tempPath, removeAll, takeFile, basenames, names } = require('./_fixtures/helpers.js');

const RUN_SHAPE_KEYS = ['durationMs', 'failed', 'noMatch', 'passed', 'skipped', 'tests'];
const TEST_SHAPE_KEYS = ['durationMs', 'file', 'id', 'layer', 'name', 'source', 'status', 'suite'];
const OPTIONAL_TEST_KEYS = ['reason', 'error'];
const ANSI = /\u001b\[[0-9;]*m/g;

describe('runner and cli', () => {
  test('case-47 discovery runs .test.js files and skips names starting with _', () => {
    const run = runCli('basic');
    removeAll(run.log);

    expect(run.json, run.output).not.toBeNull();
    expect(basenames(run.json)).toStrictEqual(['a.test.js', 'b.test.js']);
    expect(names(run.json)).not.toContain('gamma case');
  });

  test('case-48 counts and exit code', () => {
    const run = runCli('counts');
    removeAll(run.log);

    expect(run.json, run.output).not.toBeNull();
    expect(run.json.passed).toBe(2);
    expect(run.json.failed).toBe(1);
    expect(run.json.skipped).toBe(1);
    expect(run.status).toBe(1);
  });

  test('case-49 an all-passing fixture exits 0', () => {
    const run = runCli('basic');
    removeAll(run.log);

    expect(run.json, run.output).not.toBeNull();
    expect(run.json.failed).toBe(0);
    expect(run.status).toBe(0);
  });

  test('case-50 every suite runs in the cli.js process', () => {
    const out = tempPath('pids.txt');
    const run = runCli('pids', [], { env: { FIXTURE_OUT: out } });
    removeAll(run.log);
    const pids = (takeFile(out) || '').trim().split('\n');

    expect(run.status, run.output).toBe(0);
    expect(pids).toStrictEqual([String(run.pid), String(run.pid)]);
  });

  test('case-51 a path target runs that file only, and one matching nothing sets noMatch', () => {
    const hit = runCli('basic', ['sub/b.test.js']);
    removeAll(hit.log);
    expect(hit.json, hit.output).not.toBeNull();
    expect(basenames(hit.json)).toStrictEqual(['b.test.js']);
    expect(hit.status).toBe(0);

    const miss = runCli('basic', ['nope/missing.test.js']);
    removeAll(miss.log);
    expect(miss.json, miss.output).not.toBeNull();
    expect(miss.json.noMatch).toBe('nope/missing.test.js');
    expect(miss.status).toBe(1);
  });

  test('a scoped target matches a nested suite in slash or backslash form, and a scoped directory every suite under it', () => {
    for (const target of ['project:build/runner', 'project:build\\runner', 'project:build/runner.test.js']) {
      const run = runCli('scoped-sep', [target]);
      removeAll(run.log);
      expect(run.json, run.output).not.toBeNull();
      expect(run.json.noMatch, target).toBeNull();
      expect(names(run.json), target).toStrictEqual(['nested runner']);
    }

    const dir = runCli('scoped-sep', ['project:build/']);
    removeAll(dir.log);
    expect(dir.json, dir.output).not.toBeNull();
    expect(names(dir.json)).toStrictEqual(['nested other', 'nested runner']);
  });

  test('case-52 --filter keeps cases whose name or suite description contains the text', () => {
    const byDescription = runCli('basic', ['--filter=second']);
    removeAll(byDescription.log);
    expect(byDescription.json, byDescription.output).not.toBeNull();
    expect(names(byDescription.json)).toStrictEqual(['beta one', 'beta two']);

    const byName = runCli('basic', ['--filter=one']);
    removeAll(byName.log);
    expect(byName.json, byName.output).not.toBeNull();
    expect(names(byName.json)).toStrictEqual(['beta one']);
  });

  test('case-53 a .test.js that exports no defineCases spec fails the run naming the file', () => {
    const run = runCli('not-a-spec');
    removeAll(run.log);

    expect(run.status).toBe(1);
    expect(run.output).toContain('plain.test.js');
  });

  test('case-54 a failing _init.js runs no case, names the file, and exits 1', () => {
    const out = tempPath('init-fail.txt');
    const run = runCli('init-fail', [], { env: { FIXTURE_OUT: out } });
    removeAll(run.log);

    expect(takeFile(out), 'the case body never ran').toBeNull();
    expect(run.json, run.output).not.toBeNull();
    expect(run.json.passed).toBe(0);
    expect(run.json.failed).toBeGreaterThanOrEqual(1);
    expect(run.output).toContain('_init.js');
    expect(run.status).toBe(1);
  });

  test('case-55 a passing _init.js runs its setup once before any case', () => {
    const out = tempPath('init-pass.txt');
    const run = runCli('init-pass', [], { env: { FIXTURE_OUT: out } });
    removeAll(run.log);
    const marker = takeFile(out);

    expect(run.json, run.output).not.toBeNull();
    expect(run.json.passed).toBe(2);
    expect(run.json.failed).toBe(0);
    expect(marker).toBe('setup\n');
  });

  test('case-56 --reporter=json writes one JSON document with the run() shape', () => {
    const run = runCli('counts');
    removeAll(run.log);

    expect(run.json, `stdout is not one JSON document:\n${run.stdout}`).not.toBeNull();
    expect(Object.keys(run.json).sort()).toStrictEqual(RUN_SHAPE_KEYS);
    expect(run.json.tests.length).toBe(4);
    for (const test of run.json.tests) {
      const keys = Object.keys(test).filter((key) => !OPTIONAL_TEST_KEYS.includes(key)).sort();
      expect(keys, test.name).toStrictEqual(TEST_SHAPE_KEYS);
    }
    const failure = run.json.tests.find((t) => t.status === 'fail');
    expect(failure.error.message).toContain('deliberate mismatch');
    const skipped = run.json.tests.find((t) => t.status === 'skip');
    expect(skipped).toHaveProperty('reason', 'later');
  });

  test('case-57 the pretty report has one Results block and the failure message under its line', () => {
    const run = runCli('counts', [], { reporter: 'pretty' });
    removeAll(run.log);
    const text = run.stdout.replace(ANSI, '');

    expect(text.match(/Results/g), text).toHaveProperty('length', 1);
    const results = text.indexOf('Results');
    expect(text.slice(results)).toMatch(/\b2 passing\b/);
    expect(text.slice(results)).toMatch(/\b1 failing\b/);
    expect(text.slice(results)).toMatch(/\b1 skipped\b/);
    expect(text.slice(results)).toMatch(/Total: 4 tests in \d+ms/);

    const failedLine = text.search(/✗[^\n]*fails on purpose/);
    expect(failedLine, text).toBeGreaterThan(-1);
    const message = text.indexOf('deliberate mismatch', failedLine);
    expect(message, 'the message sits under the failed line').toBeGreaterThan(failedLine);
    expect(message, 'and before the Results block').toBeLessThan(results);
  });

  test('case-58 --log holds the run output with no ANSI codes, replaced per run', () => {
    const log = tempPath('tee.log');
    // The tee is skipped under CI by design, so this child runs as a local one.
    const env = { FORCE_COLOR: '1', CI: undefined, GITHUB_ACTIONS: undefined };
    try {
      runCli('counts', [], { reporter: 'pretty', env, log });
      const first = fs.readFileSync(log, 'utf8');
      expect(first).toContain('fails on purpose');
      expect(first).not.toMatch(/\u001b\[/);

      runCli('basic', [], { reporter: 'pretty', env, log });
      const second = fs.readFileSync(log, 'utf8');
      expect(second).toContain('alpha case');
      expect(second, 'the second run replaced the first').not.toContain('fails on purpose');
    } finally {
      removeAll(log);
    }
  });

  test('case-59 --extended sets TEST_EXTENDED_MODE, and without it it is unset', () => {
    const extendedOut = tempPath('extended-on.json');
    const extended = runCli('extended', ['--extended'], { env: { FIXTURE_OUT: extendedOut } });
    removeAll(extended.log);
    const on = JSON.parse(takeFile(extendedOut) || '{}');
    expect(on.value, extended.output).toBeTruthy();

    const plainOut = tempPath('extended-off.json');
    const plain = runCli('extended', [], { env: { FIXTURE_OUT: plainOut } });
    removeAll(plain.log);
    const off = JSON.parse(takeFile(plainOut) || '{}');
    expect(off, plain.output).toStrictEqual({ value: null });
  });

  test('case-60 a timer handle left open does not hold the process', () => {
    const run = runCli('open-handle');
    removeAll(run.log);

    expect(run.signal, 'the process ended by itself, not by the spawn timeout').toBeNull();
    expect(run.json, run.output).not.toBeNull();
    expect(run.json.passed).toBe(1);
    expect(run.status).toBe(0);
  });

  test('case-82 an error a passed case leaves behind fails the run', () => {
    const run = runCli('late-errors');
    removeAll(run.log);

    expect(run.json, run.output).not.toBeNull();
    expect(run.json.failed).toBeGreaterThanOrEqual(1);
    expect(run.stdout, 'the json report names the late error').toMatch(/late throw|late reject/);
    expect(run.status).toBe(1);
  });

  test('case-83 a case that calls process.exit ends the run non-zero, saying it ended before its report', () => {
    const run = runCli('early-exit');
    removeAll(run.log);

    expect(run.status, run.output).not.toBe(0);
    expect(run.stderr).toMatch(/before.*report/i);
  });

  test('case-84 a child writing to inherited stdout leaves the json report one clean document', () => {
    const run = runCli('child-output');
    removeAll(run.log);

    expect(run.json, `stdout is not one JSON document:\n${run.stdout}`).not.toBeNull();
    expect(run.json.passed).toBe(1);
    expect(run.stdout).not.toContain('CHILD OUTPUT');
  });
});
