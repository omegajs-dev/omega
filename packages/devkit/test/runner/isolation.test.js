/**
 * `--isolation=process`: each suite file in its own child, read back through
 * the same json report, filter, init hooks and log tee as the one-process run.
 */
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const { runCli, tempPath, removeAll, takeFile, names } = require('./_fixtures/helpers.js');

const PROCESS = '--isolation=process';

// The pids a fixture recorded that are not the cli's own.
function childPids(text, cliPid) {
  return (text || '').split('\n').filter((pid) => pid && pid !== String(cliPid));
}

// The parts of a json report two isolation modes must share: its keys, counts and each entry's keys.
function shapeOf(json) {
  return {
    keys: Object.keys(json).sort(),
    counts: { passed: json.passed, failed: json.failed, skipped: json.skipped, tests: json.tests.length },
    entries: json.tests.map((t) => Object.keys(t).sort().join(',')).sort(),
    names: json.tests.map((t) => t.name).sort(),
  };
}

describe('isolation', () => {
  test('case-91 under process each suite file runs in its own child, with the same report as under none', () => {
    const out = tempPath('iso-pids.txt');
    const isolated = runCli('pids', [PROCESS], { env: { FIXTURE_OUT: out } });
    removeAll(isolated.log);
    const pids = (takeFile(out) || '').trim().split('\n').filter(Boolean);

    assert.notStrictEqual(isolated.json, null, isolated.output);
    assert.strictEqual(pids.length, 2, `two pids recorded: ${pids}`);
    assert.notStrictEqual(pids[0], pids[1], 'the two files ran in different processes');
    assert.ok(!pids.includes(String(isolated.pid)), 'no file ran in the cli process');

    const sharedOut = tempPath('none-pids.txt');
    const shared = runCli('pids', ['--isolation=none'], { env: { FIXTURE_OUT: sharedOut } });
    removeAll(shared.log, sharedOut);
    assert.notStrictEqual(shared.json, null, shared.output);
    assert.deepStrictEqual(shapeOf(isolated.json), shapeOf(shared.json));
    assert.strictEqual(isolated.status, 0);
  });

  test('case-92 under process a string a case writes to stdout stays out of the json report', () => {
    const out = tempPath('iso-stdout.txt');
    const run = runCli('iso-output', [PROCESS], { env: { FIXTURE_OUT: out } });
    removeAll(run.log);

    assert.notStrictEqual(run.json, null, `stdout is not one JSON document:\n${run.stdout}`);
    assert.strictEqual(run.json.passed, 1);
    assert.ok(!run.stdout.includes('ISO STDOUT LINE'));
    const pids = childPids(takeFile(out), run.pid);
    assert.strictEqual(pids.length, 1, 'the case ran in a child');
  });

  test('case-93 under process --filter runs only the cases whose name contains the text', () => {
    const out = tempPath('iso-filter.txt');
    const run = runCli('pids', [PROCESS, '--filter=two'], { env: { FIXTURE_OUT: out } });
    removeAll(run.log);

    assert.notStrictEqual(run.json, null, run.output);
    assert.deepStrictEqual(names(run.json), ['records pid two']);
    const pids = childPids(takeFile(out), run.pid);
    assert.strictEqual(pids.length, 1, 'one case ran, in a child');
    assert.strictEqual(run.status, 0);
  });

  test('case-94 under process a failing _init.js runs no case, names the file, and exits 1', () => {
    const out = tempPath('iso-init-fail.txt');
    const run = runCli('init-fail', [PROCESS], { env: { FIXTURE_OUT: out } });
    removeAll(run.log);

    assert.strictEqual(takeFile(out), null, 'the case body never ran');
    assert.ok(run.output.includes('_init.js'));
    assert.strictEqual(run.status, 1);
  });

  test('case-95 under process a line a case writes to stderr reaches the --log file', () => {
    const log = tempPath('iso-tee.log');
    const out = tempPath('iso-stderr.txt');
    // The tee is skipped under CI by design, so this child runs as a local one.
    const env = { FIXTURE_OUT: out, CI: undefined, GITHUB_ACTIONS: undefined };
    try {
      const run = runCli('iso-output', [PROCESS], { reporter: 'pretty', env, log });
      const text = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
      assert.ok(text.includes('ISO STDERR LINE'), run.output);
      const pids = childPids(takeFile(out), run.pid);
      assert.strictEqual(pids.length, 1, 'the case ran in a child');
    } finally {
      removeAll(log, out);
    }
  });

  test('case-115 under process an error a case throws after it settled fails its file entry and reaches the --log file', () => {
    const log = tempPath('iso-late.log');
    // The tee is skipped under CI by design, so this child runs as a local one.
    const env = { CI: undefined, GITHUB_ACTIONS: undefined };
    try {
      const run = runCli('iso-late', [PROCESS], { env, log });
      assert.notStrictEqual(run.json, null, run.output);
      assert.ok(run.json.failed >= (1));
      // Node marks the case itself passed, so the failure rides the file's own entry.
      const entry = run.json.tests.find((t) => t.status === 'fail' && t.file.endsWith('late.test.js')
        && t.error && t.error.message.includes('after its cases reported'));
      assert.notStrictEqual(entry, undefined, JSON.stringify(run.json.tests, null, 2));
      assert.ok(entry.error.message.includes('late boom'));
      assert.strictEqual(run.status, 1);
      assert.ok((takeFile(log) || '').includes('late boom'), 'the log holds the late error');
    } finally {
      removeAll(log);
    }
  });

  test('case-96 an unknown --isolation value exits 1 naming none and process', () => {
    const run = runCli('basic', ['--isolation=bogus']);
    removeAll(run.log);

    assert.strictEqual(run.status, 1, run.output);
    assert.match(run.output, /\bnone\b[^\n]*\bprocess\b|\bprocess\b[^\n]*\bnone\b/);
  });
});
