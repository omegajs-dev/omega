/**
 * The runner end to end: `cli.js` driven on a fixture in a child process,
 * read through `--reporter=json` (or the pretty report), with its exit code.
 */
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const { runCli, tempPath, removeAll, takeFile, basenames, names } = require('./_fixtures/helpers.js');
const { FANOUT_ENV, UNMATCHED_ENV } = require('../../src/test/scope.js');

const RUN_SHAPE_KEYS = ['durationMs', 'failed', 'passed', 'skipped', 'tests', 'unmatched'];
const TEST_SHAPE_KEYS = ['durationMs', 'file', 'id', 'layer', 'name', 'source', 'status', 'suite'];
const OPTIONAL_TEST_KEYS = ['reason', 'error'];
const ANSI = /\u001b\[[0-9;]*m/g;

describe('runner and cli', () => {
  test('case-47 discovery runs .test.js files and skips names starting with _', () => {
    const run = runCli('basic');
    removeAll(run.log);

    assert.notStrictEqual(run.json, null, run.output);
    assert.deepStrictEqual(basenames(run.json), ['a.test.js', 'b.test.js']);
    assert.ok(!names(run.json).includes('gamma case'));
  });

  test('case-48 counts and exit code', () => {
    const run = runCli('counts');
    removeAll(run.log);

    assert.notStrictEqual(run.json, null, run.output);
    assert.strictEqual(run.json.passed, 2);
    assert.strictEqual(run.json.failed, 1);
    assert.strictEqual(run.json.skipped, 1);
    assert.strictEqual(run.status, 1);
  });

  test('case-49 an all-passing fixture exits 0', () => {
    const run = runCli('basic');
    removeAll(run.log);

    assert.notStrictEqual(run.json, null, run.output);
    assert.strictEqual(run.json.failed, 0);
    assert.strictEqual(run.status, 0);
  });

  test('case-50 every suite runs in the cli.js process', () => {
    const out = tempPath('pids.txt');
    const run = runCli('pids', [], { env: { FIXTURE_OUT: out } });
    removeAll(run.log);
    const pids = (takeFile(out) || '').trim().split('\n');

    assert.strictEqual(run.status, 0, run.output);
    assert.deepStrictEqual(pids, [String(run.pid), String(run.pid)]);
  });

  test('case-51 a path target runs that file only, and one matching nothing is named in unmatched', () => {
    const hit = runCli('basic', ['sub/b.test.js']);
    removeAll(hit.log);
    assert.notStrictEqual(hit.json, null, hit.output);
    assert.deepStrictEqual(basenames(hit.json), ['b.test.js']);
    assert.strictEqual(hit.status, 0);

    const miss = runCli('basic', ['nope/missing.test.js']);
    removeAll(miss.log);
    assert.notStrictEqual(miss.json, null, miss.output);
    assert.deepStrictEqual(miss.json.unmatched, ['nope/missing.test.js']);
    assert.strictEqual(miss.status, 1);
  });

  test('every path matching nothing is named, and alone it fails the run though another path ran', () => {
    const run = runCli('basic', ['sub/b.test.js', 'nope/one.test.js', 'nope/two.test.js']);
    removeAll(run.log);

    assert.notStrictEqual(run.json, null, run.output);
    assert.deepStrictEqual(basenames(run.json), ['b.test.js']);
    assert.deepStrictEqual(run.json.unmatched, ['nope/one.test.js', 'nope/two.test.js']);
    assert.strictEqual(run.status, 1);
  });

  test('under a brand fan-out, the paths a run carries run, each other is named in the walk\'s file, and the code is the run\'s own', () => {
    const unmatched = tempPath('unmatched');
    const run = runCli('basic', ['sub/b.test.js', 'nope/one.test.js', 'nope/two.test.js'], { env: { [FANOUT_ENV]: '1', [UNMATCHED_ENV]: unmatched } });
    removeAll(run.log);

    assert.deepStrictEqual(basenames(run.json), ['b.test.js'], run.output);
    assert.strictEqual(takeFile(unmatched), '"nope/one.test.js"\n"nope/two.test.js"\n');
    assert.strictEqual(run.status, 0, run.output);
  });

  test('under a brand fan-out, paths none of which match answer the no-match code 3, each named in the walk\'s file', () => {
    const unmatched = tempPath('unmatched');
    const run = runCli('basic', ['nope/one.test.js', 'nope/two.test.js'], { env: { [FANOUT_ENV]: '1', [UNMATCHED_ENV]: unmatched } });
    removeAll(run.log);

    assert.strictEqual(takeFile(unmatched), '"nope/one.test.js"\n"nope/two.test.js"\n');
    assert.strictEqual(run.status, 3, run.output);
  });

  test('a scoped target matches a nested suite in slash or backslash form, and a scoped directory every suite under it', () => {
    for (const target of ['project:build/runner', 'project:build\\runner', 'project:build/runner.test.js']) {
      const run = runCli('scoped-sep', [target]);
      removeAll(run.log);
      assert.notStrictEqual(run.json, null, run.output);
      assert.deepStrictEqual(run.json.unmatched, [], target);
      assert.deepStrictEqual(names(run.json), ['nested runner'], target);
    }

    const dir = runCli('scoped-sep', ['project:build/']);
    removeAll(dir.log);
    assert.notStrictEqual(dir.json, null, dir.output);
    assert.deepStrictEqual(names(dir.json), ['nested other', 'nested runner']);
  });

  test('case-52 --filter keeps cases whose name or suite description contains the text', () => {
    const byDescription = runCli('basic', ['--filter=second']);
    removeAll(byDescription.log);
    assert.notStrictEqual(byDescription.json, null, byDescription.output);
    assert.deepStrictEqual(names(byDescription.json), ['beta one', 'beta two']);

    const byName = runCli('basic', ['--filter=one']);
    removeAll(byName.log);
    assert.notStrictEqual(byName.json, null, byName.output);
    assert.deepStrictEqual(names(byName.json), ['beta one']);
  });

  test('case-53 a .test.js that exports no defineCases spec fails the run naming the file', () => {
    const run = runCli('not-a-spec');
    removeAll(run.log);

    assert.strictEqual(run.status, 1);
    assert.ok(run.output.includes('plain.test.js'));
  });

  test('case-54 a failing _init.js runs no case, names the file, and exits 1', () => {
    const out = tempPath('init-fail.txt');
    const run = runCli('init-fail', [], { env: { FIXTURE_OUT: out } });
    removeAll(run.log);

    assert.strictEqual(takeFile(out), null, 'the case body never ran');
    assert.notStrictEqual(run.json, null, run.output);
    assert.strictEqual(run.json.passed, 0);
    assert.ok(run.json.failed >= (1));
    assert.ok(run.output.includes('_init.js'));
    assert.strictEqual(run.status, 1);
  });

  test('case-55 a passing _init.js runs its setup once before any case', () => {
    const out = tempPath('init-pass.txt');
    const run = runCli('init-pass', [], { env: { FIXTURE_OUT: out } });
    removeAll(run.log);
    const marker = takeFile(out);

    assert.notStrictEqual(run.json, null, run.output);
    assert.strictEqual(run.json.passed, 2);
    assert.strictEqual(run.json.failed, 0);
    assert.strictEqual(marker, 'setup\n');
  });

  test('case-56 --reporter=json writes one JSON document with the run() shape', () => {
    const run = runCli('counts');
    removeAll(run.log);

    assert.notStrictEqual(run.json, null, `stdout is not one JSON document:\n${run.stdout}`);
    assert.deepStrictEqual(Object.keys(run.json).sort(), RUN_SHAPE_KEYS);
    assert.strictEqual(run.json.tests.length, 4);
    for (const test of run.json.tests) {
      const keys = Object.keys(test).filter((key) => !OPTIONAL_TEST_KEYS.includes(key)).sort();
      assert.deepStrictEqual(keys, TEST_SHAPE_KEYS, test.name);
    }
    const failure = run.json.tests.find((t) => t.status === 'fail');
    assert.ok(failure.error.message.includes('deliberate mismatch'));
    const skipped = run.json.tests.find((t) => t.status === 'skip');
    assert.strictEqual(skipped.reason, 'later');
  });

  test('case-57 the pretty report has one Results block and the failure message under its line', () => {
    const run = runCli('counts', [], { reporter: 'pretty' });
    removeAll(run.log);
    const text = run.stdout.replace(ANSI, '');

    const blocks = text.match(/Results/g);
    assert.strictEqual(blocks.length, 1, text);
    const results = text.indexOf('Results');
    assert.match(text.slice(results), /\b2 passing\b/);
    assert.match(text.slice(results), /\b1 failing\b/);
    assert.match(text.slice(results), /\b1 skipped\b/);
    assert.match(text.slice(results), /Total: 4 tests in \d+ms/);

    const failedLine = text.search(/✗[^\n]*fails on purpose/);
    assert.ok(failedLine > (-1), text);
    const message = text.indexOf('deliberate mismatch', failedLine);
    assert.ok(message > failedLine, 'the message sits under the failed line');
    assert.ok(message < results, 'and before the Results block');
  });

  test('case-58 --log holds the run output with no ANSI codes, replaced per run', () => {
    const log = tempPath('tee.log');
    // The tee is skipped under CI by design, so this child runs as a local one.
    const env = { FORCE_COLOR: '1', CI: undefined, GITHUB_ACTIONS: undefined };
    try {
      runCli('counts', [], { reporter: 'pretty', env, log });
      const first = fs.readFileSync(log, 'utf8');
      assert.ok(first.includes('fails on purpose'));
      assert.doesNotMatch(first, /\u001b\[/);

      runCli('basic', [], { reporter: 'pretty', env, log });
      const second = fs.readFileSync(log, 'utf8');
      assert.ok(second.includes('alpha case'));
      assert.ok(!second.includes('fails on purpose'), 'the second run replaced the first');
    } finally {
      removeAll(log);
    }
  });

  test('case-59 --extended sets TEST_EXTENDED_MODE, and without it it is unset', () => {
    const extendedOut = tempPath('extended-on.json');
    const extended = runCli('extended', ['--extended'], { env: { FIXTURE_OUT: extendedOut } });
    removeAll(extended.log);
    const on = JSON.parse(takeFile(extendedOut) || '{}');
    assert.ok(on.value, extended.output);

    const plainOut = tempPath('extended-off.json');
    const plain = runCli('extended', [], { env: { FIXTURE_OUT: plainOut } });
    removeAll(plain.log);
    const off = JSON.parse(takeFile(plainOut) || '{}');
    assert.deepStrictEqual(off, { value: null }, plain.output);
  });

  test('case-60 a timer handle left open does not hold the process', () => {
    const run = runCli('open-handle');
    removeAll(run.log);

    assert.strictEqual(run.signal, null, 'the process ended by itself, not by the spawn timeout');
    assert.notStrictEqual(run.json, null, run.output);
    assert.strictEqual(run.json.passed, 1);
    assert.strictEqual(run.status, 0);
  });

  test('case-82 an error a passed case leaves behind fails the run', () => {
    const run = runCli('late-errors');
    removeAll(run.log);

    assert.notStrictEqual(run.json, null, run.output);
    assert.ok(run.json.failed >= (1));
    assert.match(run.stdout, /late throw|late reject/, 'the json report names the late error');
    assert.strictEqual(run.status, 1);
  });

  test('case-83 a case that calls process.exit ends the run non-zero, saying it ended before its report', () => {
    const run = runCli('early-exit');
    removeAll(run.log);

    assert.notStrictEqual(run.status, 0, run.output);
    assert.match(run.stderr, /before.*report/i);
  });

  test('case-84 a child writing to inherited stdout leaves the json report one clean document', () => {
    const run = runCli('child-output');
    removeAll(run.log);

    assert.notStrictEqual(run.json, null, `stdout is not one JSON document:\n${run.stdout}`);
    assert.strictEqual(run.json.passed, 1);
    assert.ok(!run.stdout.includes('CHILD OUTPUT'));
  });
});
