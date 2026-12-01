/**
 * defineCases outside the runner: a suite file run by `node --test <file>` or
 * `node <file>` registers its own cases, a row that needs a driver fails
 * naming `npx omega test`, and a case file a plain script requires only hands
 * back the spec.
 */
const fs = require('node:fs');
const { describe, test, expect } = require('@omega.js/devkit/test');
const { runNode, tempPath, removeAll, takeFile } = require('./_fixtures/helpers.js');

const MIXED = 'test/mixed.test.js';

describe('defineCases outside the runner', () => {
  test('case-37 node --test on a node-framework suite runs its cases', () => {
    const marker = tempPath('bare-test.txt');
    const run = runNode('bare-node', ['--test', '--test-reporter=tap', MIXED], { env: { FIXTURE_OUT: marker } });
    const ran = fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : '';
    removeAll(marker);

    expect(ran, 'the passing case body ran').toBe('passing case ran\n');
    expect(run.output).toMatch(/^# pass [1-9]/m);
    expect(run.output).toMatch(/^# fail [1-9]/m);
    expect(run.status, 'a failing case makes the process exit non-zero').not.toBe(0);
  });

  test('case-38 node <file> on the same suite runs its cases too', () => {
    const marker = tempPath('bare-direct.txt');
    const run = runNode('bare-node', [MIXED], { env: { FIXTURE_OUT: marker } });
    const ran = fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : '';
    removeAll(marker);

    expect(ran, 'the passing case body ran').toBe('passing case ran\n');
    expect(run.output).toContain('bare failing case');
    expect(run.status, 'a failing case makes the process exit non-zero').not.toBe(0);
  });

  test('case-39 node --test on a row that needs a driver fails naming npx omega test', () => {
    const run = runNode('bare-backend', ['--test', 'test/needs-driver.test.js']);

    expect(run.status).not.toBe(0);
    expect(run.output).toContain('npx omega test');
  });

  test('case-39 node --test in a brand target that depends on a driver framework fails naming npx omega test', () => {
    const run = runNode('bare-target', ['--test', 'test/needs-driver.test.js']);

    expect(run.status).not.toBe(0);
    expect(run.output).toContain('npx omega test');
  });

  test('case-39 node --test on a non-framework @omega.js package runs as node whatever it depends on', () => {
    const marker = tempPath('scoped-lib.txt');
    const run = runNode('scoped-lib', ['--test', 'test/lib.test.js'], { env: { FIXTURE_OUT: marker } });
    const ran = fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : '';
    removeAll(marker);

    expect(ran, `the case body ran:\n${run.output}`).toBe('library case ran\n');
    expect(run.status, run.output).toBe(0);
  });

  test('case-101 a case file required by a plain node <script> returns the same spec and registers nothing', () => {
    const marker = tempPath('plain-require.txt');
    const run = runNode('plain-require', ['script.js'], { env: { FIXTURE_OUT: marker } });
    const ran = takeFile(marker);

    expect(run.stdout, run.output).toContain('returned:same');
    expect(ran, 'the case body never ran').toBeNull();
    expect(run.output, 'no case was registered or run').not.toContain('must never register');
    expect(run.status, run.output).toBe(0);
  });
});
