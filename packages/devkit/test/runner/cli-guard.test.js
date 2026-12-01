/**
 * The json stdout guard, errors raised while a case runs, and a bare run a
 * case starts, driven through `cli.js` on a fixture in a child process.
 */
const { describe, test, expect } = require('@omega.js/devkit/test');
const { runCli, tempPath, removeAll, takeFile } = require('./_fixtures/helpers.js');

const byName = (json, name) => json.tests.find((t) => t.name === name);

describe('stdout guard and in-case errors', () => {
  test('case-86 a runner started under an inherited NODE_TEST_CONTEXT still reports on stdout', () => {
    const env = { NODE_TEST_CONTEXT: 'child-v8' };

    const json = runCli('guard-context', [], { env });
    removeAll(json.log);
    expect(json.json, `stdout is not one JSON document:\n${json.output}`).not.toBeNull();
    expect(json.json.passed).toBe(1);

    const pretty = runCli('guard-context', [], { reporter: 'pretty', env });
    removeAll(pretty.log);
    expect(pretty.stdout, pretty.output).toContain('Results');
  });

  test('case-102 a bare node <file> a case starts inside the runner runs its own cases, with no env mask', () => {
    const marker = tempPath('nested-bare.txt');
    const run = runCli('nested-bare', [], { env: { FIXTURE_OUT: marker } });
    const ran = takeFile(marker);
    removeAll(run.log);

    expect(run.json, run.output).not.toBeNull();
    expect(ran, `the inner case ran:\n${JSON.stringify(run.json, null, 2)}`).toBe('inner case ran\n');
    expect(run.json.passed).toBe(1);
    expect(run.status).toBe(0);
  });

  test('case-87 a Buffer a case writes to stdout stays out of the json report', () => {
    const run = runCli('guard-buffer');
    removeAll(run.log);

    expect(run.json, `stdout is not one JSON document:\n${run.stdout}`).not.toBeNull();
    expect(run.json.passed).toBe(1);
    expect(run.stdout).not.toContain('RAW BUFFER');
  });

  test('case-88 execSync and execFileSync children with inherited stdio stay out of the json report', () => {
    const run = runCli('guard-exec');
    removeAll(run.log);

    expect(run.json, `stdout is not one JSON document:\n${run.stdout}`).not.toBeNull();
    expect(run.json.passed).toBe(1);
    expect(run.stdout).not.toContain('EXECSYNC OUT');
    expect(run.stdout).not.toContain('EXECFILESYNC OUT');
  });

  test('case-89 an error raised while a case runs fails that case and adds no extra entry', () => {
    const run = runCli('during-errors');
    removeAll(run.log);

    expect(run.json, run.output).not.toBeNull();
    expect(run.json.tests.length, JSON.stringify(run.json.tests, null, 2)).toBe(2);
    expect(run.json.failed).toBe(2);
    const rejected = byName(run.json, 'rejects a promise nobody awaits');
    expect(rejected).toHaveProperty('status', 'fail');
    expect(rejected.error.message).toContain('during reject');
    const thrown = byName(run.json, 'throws from a timer while running');
    expect(thrown).toHaveProperty('status', 'fail');
    expect(thrown.error.message).toContain('during throw');
    expect(run.status).toBe(1);
  });
});
