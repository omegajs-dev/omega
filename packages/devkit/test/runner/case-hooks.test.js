/**
 * `ctx.after`, suite `setup` and `cleanup`, and each one's time limit, driven through
 * `cli.js` on a fixture under both isolation modes, so the one-process run and the
 * per-file child agree.
 */
const { describe, test, expect } = require('@omega.js/devkit/test');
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

      expect(run.json, `${isolation}:\n${run.output}`).not.toBeNull();
      expect(lines.filter((l) => l.startsWith('pass:')), isolation).toStrictEqual(['pass:body', 'pass:b', 'pass:a']);
      expect(lines.filter((l) => l.startsWith('fail:')), isolation).toStrictEqual(['fail:b', 'fail:a']);
      const failed = byName(run.json, 'after runs on a failure');
      expect(failed, isolation).toHaveProperty('status', 'fail');
      expect(failed.error.message, isolation).toContain('own failure');
    }
  });

  test('case-98 a passing case whose after throws reports fail with that error', () => {
    for (const isolation of MODES) {
      const { run } = runRecorded('after-hooks', isolation);

      expect(run.json, `${isolation}:\n${run.output}`).not.toBeNull();
      expect(byName(run.json, 'after runs in reverse on a pass'), isolation).toHaveProperty('status', 'pass');
      const thrown = byName(run.json, 'after throws on a pass');
      expect(thrown, isolation).toHaveProperty('status', 'fail');
      expect(thrown.error.message, isolation).toContain('after boom');
    }
  });

  test('case-99 suite setup runs once before the first case and its state reaches it', () => {
    for (const isolation of MODES) {
      const { run, lines } = runRecorded('suite-setup', isolation);

      expect(run.json, `${isolation}:\n${run.output}`).not.toBeNull();
      expect(lines, isolation).toStrictEqual(['setup', 'first:true', 'second', 'third']);
      expect(run.json.passed, isolation).toBe(3);
      expect(run.status, isolation).toBe(0);
    }
  });

  test('case-100 a setup that throws fails every case with its error, runs no body, and still runs cleanup', () => {
    for (const isolation of MODES) {
      const { run, lines } = runRecorded('setup-fail', isolation);

      expect(run.json, `${isolation}:\n${run.output}`).not.toBeNull();
      expect(run.json.tests.length, isolation).toBe(3);
      for (const test of run.json.tests) {
        expect(test.status, `${isolation} ${test.name}`).toBe('fail');
        expect(test.error.message, `${isolation} ${test.name}`).toContain('setup boom');
      }
      expect(lines, `${isolation}: no case body ran, cleanup did`).toStrictEqual(['cleanup']);
      expect(run.status, isolation).toBe(1);
    }
  });

  test('case-9 an after that never settles fails its case at the case timeout, the older after still runs, and so does the next case', () => {
    for (const isolation of MODES) {
      const { run, lines } = runRecorded('after-hang', isolation);

      expect(run.json, `${isolation}:\n${run.output}`).not.toBeNull();
      const hung = byName(run.json, 'an after that never settles');
      expect(hung, isolation).toHaveProperty('status', 'fail');
      expect(hung.error.message, isolation).toContain('after hook timed out after 300ms');
      expect(byName(run.json, 'the next case'), isolation).toHaveProperty('status', 'pass');
      expect(lines, isolation).toStrictEqual(['body', 'older after', 'next case']);
    }
  });

  test('case-10 a setup that never settles fails every case of its suite at the suite timeout, runs no body, and the next suite runs', () => {
    for (const isolation of MODES) {
      const { run, lines } = runRecorded('setup-hang', isolation);

      expect(run.json, `${isolation}:\n${run.output}`).not.toBeNull();
      for (const name of ['one', 'two']) {
        const test = byName(run.json, name);
        expect(test, `${isolation} ${name}`).toHaveProperty('status', 'fail');
        expect(test.error.message, `${isolation} ${name}`).toContain('setup timed out after 300ms');
      }
      expect(byName(run.json, 'the next suite runs'), isolation).toHaveProperty('status', 'pass');
      expect([...lines].sort(), `${isolation}: no body ran, cleanup did`).toStrictEqual(['cleanup', 'next suite']);
      expect(run.status, isolation).toBe(1);
    }
  });

  test('case-11 a cleanup that never settles records one failure at the suite timeout and the run ends with its report', () => {
    for (const isolation of MODES) {
      const { run } = runRecorded('cleanup-hang', isolation);

      expect(run.json, `${isolation}:\n${run.output}`).not.toBeNull();
      expect(run.json.failed, `${isolation}: ${JSON.stringify(run.json.tests)}`).toBe(1);
      const failure = run.json.tests.find((t) => t.status === 'fail');
      expect(failure.error.message, isolation).toContain('cleanup timed out after 300ms');
      expect(run.status, isolation).toBe(1);
    }
  });

  test('case-12 a setup, cleanup and after that settle inside their limit leave the report as it was', () => {
    for (const isolation of MODES) {
      const { run, lines } = runRecorded('hooks-settle', isolation);

      expect(run.json, `${isolation}:\n${run.output}`).not.toBeNull();
      expect(run.json.tests.map((t) => `${t.name}:${t.status}`), isolation).toStrictEqual(['first:pass', 'second:pass']);
      expect(lines, isolation).toStrictEqual(['setup', 'first', 'after', 'second', 'cleanup']);
      expect(run.status, isolation).toBe(0);
    }
  });
});
