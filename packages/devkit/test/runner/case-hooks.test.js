/**
 * `ctx.after`, suite `setup` and `cleanup`, and each one's time limit, driven through
 * `cli.js` on a fixture under both isolation modes, so the one-process run and the
 * per-file child agree.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const { runCli, tempPath, removeAll, takeFile } = require('./_fixtures/helpers.js');

const MODES = ['none', 'process'];

const byName = (json, name) => json.tests.find((t) => t.name === name);

// Run a fixture under one isolation mode; resolve to the run and the lines its cases recorded.
function runRecorded(fixture, isolation) {
  const out = tempPath(`${fixture}-${isolation}.txt`);
  const run = runCli(fixture, [`--isolation=${isolation}`], { env: { FIXTURE_OUT: out } });
  removeAll(run.log);
  return { run, lines: (takeFile(out) || '').split('\n').filter(Boolean) };
}

describe('ctx.after and suite setup', () => {
  test('case-97 ctx.after functions run in reverse once the case ends, and after a failure the case error stands', () => {
    for (const isolation of MODES) {
      const { run, lines } = runRecorded('after-hooks', isolation);

      assert.notStrictEqual(run.json, null, `${isolation}:\n${run.output}`);
      assert.deepStrictEqual(lines.filter((l) => l.startsWith('pass:')), ['pass:body', 'pass:b', 'pass:a'], isolation);
      assert.deepStrictEqual(lines.filter((l) => l.startsWith('fail:')), ['fail:b', 'fail:a'], isolation);
      const failed = byName(run.json, 'after runs on a failure');
      assert.strictEqual(failed.status, 'fail', isolation);
      assert.ok(failed.error.message.includes('own failure'), isolation);
    }
  });

  test('case-98 a passing case whose after throws reports fail with that error', () => {
    for (const isolation of MODES) {
      const { run } = runRecorded('after-hooks', isolation);

      assert.notStrictEqual(run.json, null, `${isolation}:\n${run.output}`);
      const reversed = byName(run.json, 'after runs in reverse on a pass');
      assert.strictEqual(reversed.status, 'pass', isolation);
      const thrown = byName(run.json, 'after throws on a pass');
      assert.strictEqual(thrown.status, 'fail', isolation);
      assert.ok(thrown.error.message.includes('after boom'), isolation);
    }
  });

  test('case-99 suite setup runs once before the first case and its state reaches it', () => {
    for (const isolation of MODES) {
      const { run, lines } = runRecorded('suite-setup', isolation);

      assert.notStrictEqual(run.json, null, `${isolation}:\n${run.output}`);
      assert.deepStrictEqual(lines, ['setup', 'first:true', 'second', 'third'], isolation);
      assert.strictEqual(run.json.passed, 3, isolation);
      assert.strictEqual(run.status, 0, isolation);
    }
  });

  test('case-100 a setup that throws fails every case with its error, runs no body, and still runs cleanup', () => {
    for (const isolation of MODES) {
      const { run, lines } = runRecorded('setup-fail', isolation);

      assert.notStrictEqual(run.json, null, `${isolation}:\n${run.output}`);
      assert.strictEqual(run.json.tests.length, 3, isolation);
      for (const test of run.json.tests) {
        assert.strictEqual(test.status, 'fail', `${isolation} ${test.name}`);
        assert.ok(test.error.message.includes('setup boom'), `${isolation} ${test.name}`);
      }
      assert.deepStrictEqual(lines, ['cleanup'], `${isolation}: no case body ran, cleanup did`);
      assert.strictEqual(run.status, 1, isolation);
    }
  });

  test('case-9 an after that never settles fails its case at the case timeout, the older after still runs, and so does the next case', () => {
    for (const isolation of MODES) {
      const { run, lines } = runRecorded('after-hang', isolation);

      assert.notStrictEqual(run.json, null, `${isolation}:\n${run.output}`);
      const hung = byName(run.json, 'an after that never settles');
      assert.strictEqual(hung.status, 'fail', isolation);
      assert.ok(hung.error.message.includes('after hook timed out after 300ms'), isolation);
      const next = byName(run.json, 'the next case');
      assert.strictEqual(next.status, 'pass', isolation);
      assert.deepStrictEqual(lines, ['body', 'older after', 'next case'], isolation);
    }
  });

  test('case-10 a setup that never settles fails every case of its suite at the suite timeout, runs no body, and the next suite runs', () => {
    for (const isolation of MODES) {
      const { run, lines } = runRecorded('setup-hang', isolation);

      assert.notStrictEqual(run.json, null, `${isolation}:\n${run.output}`);
      for (const name of ['one', 'two']) {
        const test = byName(run.json, name);
        assert.strictEqual(test.status, 'fail', `${isolation} ${name}`);
        assert.ok(test.error.message.includes('setup timed out after 300ms'), `${isolation} ${name}`);
      }
      const nextSuite = byName(run.json, 'the next suite runs');
      assert.strictEqual(nextSuite.status, 'pass', isolation);
      assert.deepStrictEqual([...lines].sort(), ['cleanup', 'next suite'], `${isolation}: no body ran, cleanup did`);
      assert.strictEqual(run.status, 1, isolation);
    }
  });

  test('case-11 a cleanup that never settles records one failure at the suite timeout and the run ends with its report', () => {
    for (const isolation of MODES) {
      const { run } = runRecorded('cleanup-hang', isolation);

      assert.notStrictEqual(run.json, null, `${isolation}:\n${run.output}`);
      assert.strictEqual(run.json.failed, 1, `${isolation}: ${JSON.stringify(run.json.tests)}`);
      const failure = run.json.tests.find((t) => t.status === 'fail');
      assert.ok(failure.error.message.includes('cleanup timed out after 300ms'), isolation);
      assert.strictEqual(run.status, 1, isolation);
    }
  });

  test('case-12 a setup, cleanup and after that settle inside their limit leave the report as it was', () => {
    for (const isolation of MODES) {
      const { run, lines } = runRecorded('hooks-settle', isolation);

      assert.notStrictEqual(run.json, null, `${isolation}:\n${run.output}`);
      assert.deepStrictEqual(run.json.tests.map((t) => `${t.name}:${t.status}`), ['first:pass', 'second:pass'], isolation);
      assert.deepStrictEqual(lines, ['setup', 'first', 'after', 'second', 'cleanup'], isolation);
      assert.strictEqual(run.status, 0, isolation);
    }
  });
});
