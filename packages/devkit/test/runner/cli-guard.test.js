/**
 * The json stdout guard, errors raised while a case runs, and a bare run a
 * case starts, driven through `cli.js` on a fixture in a child process.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const { runCli, tempPath, removeAll, takeFile } = require('./_fixtures/helpers.js');

const byName = (json, name) => json.tests.find((t) => t.name === name);

describe('stdout guard and in-case errors', () => {
  test('case-86 a runner started under an inherited NODE_TEST_CONTEXT still reports on stdout', () => {
    const env = { NODE_TEST_CONTEXT: 'child-v8' };

    const json = runCli('guard-context', [], { env });
    removeAll(json.log);
    assert.notStrictEqual(json.json, null, `stdout is not one JSON document:\n${json.output}`);
    assert.strictEqual(json.json.passed, 1);

    const pretty = runCli('guard-context', [], { reporter: 'pretty', env });
    removeAll(pretty.log);
    assert.ok(pretty.stdout.includes('Results'), pretty.output);
  });

  test('case-102 a bare node <file> a case starts inside the runner runs its own cases, with no env mask', () => {
    const marker = tempPath('nested-bare.txt');
    const run = runCli('nested-bare', [], { env: { FIXTURE_OUT: marker } });
    const ran = takeFile(marker);
    removeAll(run.log);

    assert.notStrictEqual(run.json, null, run.output);
    assert.strictEqual(ran, 'inner case ran\n', `the inner case ran:\n${JSON.stringify(run.json, null, 2)}`);
    assert.strictEqual(run.json.passed, 1);
    assert.strictEqual(run.status, 0);
  });

  test('case-87 a Buffer a case writes to stdout stays out of the json report', () => {
    const run = runCli('guard-buffer');
    removeAll(run.log);

    assert.notStrictEqual(run.json, null, `stdout is not one JSON document:\n${run.stdout}`);
    assert.strictEqual(run.json.passed, 1);
    assert.ok(!run.stdout.includes('RAW BUFFER'));
  });

  test('case-88 execSync and execFileSync children with inherited stdio stay out of the json report', () => {
    const run = runCli('guard-exec');
    removeAll(run.log);

    assert.notStrictEqual(run.json, null, `stdout is not one JSON document:\n${run.stdout}`);
    assert.strictEqual(run.json.passed, 1);
    assert.ok(!run.stdout.includes('EXECSYNC OUT'));
    assert.ok(!run.stdout.includes('EXECFILESYNC OUT'));
  });

  test('case-89 an error raised while a case runs fails that case and adds no extra entry', () => {
    const run = runCli('during-errors');
    removeAll(run.log);

    assert.notStrictEqual(run.json, null, run.output);
    assert.strictEqual(run.json.tests.length, 2, JSON.stringify(run.json.tests, null, 2));
    assert.strictEqual(run.json.failed, 2);
    const rejected = byName(run.json, 'rejects a promise nobody awaits');
    assert.strictEqual(rejected.status, 'fail');
    assert.ok(rejected.error.message.includes('during reject'));
    const thrown = byName(run.json, 'throws from a timer while running');
    assert.strictEqual(thrown.status, 'fail');
    assert.ok(thrown.error.message.includes('during throw'));
    assert.strictEqual(run.status, 1);
  });
});
