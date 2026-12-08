/**
 * defineCases outside the runner: a suite file run by `node --test <file>` or
 * `node <file>` registers its own cases, a row that needs a driver fails
 * naming `npx omega test`, and a case file a plain script requires only hands
 * back the spec.
 */
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const { runNode, tempPath, removeAll, takeFile } = require('./_fixtures/helpers.js');

const MIXED = 'test/mixed.test.js';

describe('defineCases outside the runner', () => {
  test('case-37 node --test on a node-framework suite runs its cases', () => {
    const marker = tempPath('bare-test.txt');
    const run = runNode('bare-node', ['--test', '--test-reporter=tap', MIXED], { env: { FIXTURE_OUT: marker } });
    const ran = fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : '';
    removeAll(marker);

    assert.strictEqual(ran, 'passing case ran\n', 'the passing case body ran');
    assert.match(run.output, /^# pass [1-9]/m);
    assert.match(run.output, /^# fail [1-9]/m);
    assert.notStrictEqual(run.status, 0, 'a failing case makes the process exit non-zero');
  });

  test('case-38 node <file> on the same suite runs its cases too', () => {
    const marker = tempPath('bare-direct.txt');
    const run = runNode('bare-node', [MIXED], { env: { FIXTURE_OUT: marker } });
    const ran = fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : '';
    removeAll(marker);

    assert.strictEqual(ran, 'passing case ran\n', 'the passing case body ran');
    assert.ok(run.output.includes('bare failing case'));
    assert.notStrictEqual(run.status, 0, 'a failing case makes the process exit non-zero');
  });

  test('case-39 node --test on a row that needs a driver fails naming npx omega test', () => {
    const run = runNode('bare-backend', ['--test', 'test/needs-driver.test.js']);

    assert.notStrictEqual(run.status, 0);
    assert.ok(run.output.includes('npx omega test'));
  });

  test('case-39 node --test in a brand target that depends on a driver framework fails naming npx omega test', () => {
    const run = runNode('bare-target', ['--test', 'test/needs-driver.test.js']);

    assert.notStrictEqual(run.status, 0);
    assert.ok(run.output.includes('npx omega test'));
  });

  test('case-39 node --test on a non-framework @omega.js package runs as node whatever it depends on', () => {
    const marker = tempPath('scoped-lib.txt');
    const run = runNode('scoped-lib', ['--test', 'test/lib.test.js'], { env: { FIXTURE_OUT: marker } });
    const ran = fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : '';
    removeAll(marker);

    assert.strictEqual(ran, 'library case ran\n', `the case body ran:\n${run.output}`);
    assert.strictEqual(run.status, 0, run.output);
  });

  test('case-101 a case file required by a plain node <script> returns the same spec and registers nothing', () => {
    const marker = tempPath('plain-require.txt');
    const run = runNode('plain-require', ['script.js'], { env: { FIXTURE_OUT: marker } });
    const ran = takeFile(marker);

    assert.ok(run.stdout.includes('returned:same'), run.output);
    assert.strictEqual(ran, null, 'the case body never ran');
    assert.ok(!run.output.includes('must never register'), 'no case was registered or run');
    assert.strictEqual(run.status, 0, run.output);
  });
});
