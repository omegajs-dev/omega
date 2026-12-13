/**
 * `missingApp(reason)` and `skipMissingApp(door)`: a case whose app is missing
 * reports skipped with the reason, never failed, and so does every later case in
 * its file. Each case runs a scratch suite on the door's own words through the
 * kit's runner, so its file process starts with no reason recorded.
 *
 * Run: npm test -- test/runner/in-app/missing-app.test.js
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, runKitFixture, marked } = require('@omega.js/devkit/test');

const DOOR = require.resolve('@omega.js/devkit/test');
const MISSING_APP = require.resolve('@omega.js/devkit/test/missing-app');
const REASON = 'no built app: run npm run build first';

/**
 * Run one scratch suite, `<body>` on the door's words wrapped by skipMissingApp, through the kit's runner.
 * @param {string} body - the suite's cases
 * @returns {{status: number, output: string, lines: string[]}} the run
 */
function runSuite(body) {
  const dir = mkTmp('devkit-missing-app-');
  fs.writeFileSync(path.join(dir, 'cases.test.js'), [
    `const door = require(${JSON.stringify(DOOR)});`,
    `const { missingApp, skipMissingApp } = require(${JSON.stringify(MISSING_APP)});`,
    'const { describe } = door;',
    'const { test, it, before, beforeEach } = skipMissingApp(door);',
    `const REASON = ${JSON.stringify(REASON)};`,
    body,
  ].join('\n'));
  return runKitFixture(dir);
}

describe('missingApp and skipMissingApp', () => {
  test('a case body throwing missingApp(reason) reports skipped with that reason', () => {
    const { status, output } = runSuite(`
test('opens the app', () => { throw missingApp(REASON); });
`);
    assert.strictEqual(status, 0, output);
    assert.ok(marked(output, '⊘', `opens the app: ${REASON}`), output);
  });

  test('every later case in the file skips with the same reason, its body never run', () => {
    const { status, output } = runSuite(`
test('opens the app', () => { throw missingApp(REASON); });
it('a later it case', () => { console.log('a later body ran'); });
describe('a later group', () => {
  test('a nested case', () => { console.log('a later body ran'); });
});
`);
    assert.strictEqual(status, 0, output);
    assert.ok(marked(output, '⊘', `a later it case: ${REASON}`), output);
    assert.ok(marked(output, '⊘', `a nested case: ${REASON}`), output);
    assert.ok(!output.includes('a later body ran'), output);
  });

  test('a before or beforeEach hook throwing it does not fail, taken off the door or off test or it, and the cases it serves skip', () => {
    for (const hook of ['before', 'beforeEach', 'test.before', 'test.beforeEach', 'it.before', 'it.beforeEach']) {
      const { status, output } = runSuite(`
describe('served', () => {
  ${hook}(() => { throw missingApp(REASON); });
  test('first served', () => {});
  test('second served', () => {});
});
`);
      assert.strictEqual(status, 0, `${hook}: ${output}`);
      assert.ok(marked(output, '⊘', `first served: ${REASON}`), `${hook}: ${output}`);
      assert.ok(marked(output, '⊘', `second served: ${REASON}`), `${hook}: ${output}`);
    }
  });

  test('an error missingApp did not make still fails its case or hook, and later cases still run', () => {
    const { status, output } = runSuite(`
test('breaks', () => { throw new Error('a real break'); });
test('after the break', () => {});
describe('hooked', () => {
  before(() => { throw new Error('a real hook break'); });
  test('served by a broken hook', () => {});
});
`);
    assert.strictEqual(status, 1, output);
    assert.ok(marked(output, '✗', 'breaks'), output);
    assert.ok(marked(output, '✓', 'after the break'), output);
    assert.ok(marked(output, '✗', 'served by a broken hook'), output);
  });

  test('the only, todo and skip forms of test and it are wrapped as the words are', () => {
    const { status, output } = runSuite(`
test.only('an only test', () => { throw missingApp(REASON); });
it.only('an only it', () => { console.log('a wrapped body ran'); });
test.todo('a todo test', () => { console.log('a wrapped body ran'); });
it.todo('a todo it', () => { console.log('a wrapped body ran'); });
test.skip('a skip test', () => { console.log('a wrapped body ran'); });
it.skip('a skip it', () => { console.log('a wrapped body ran'); });
`);
    assert.strictEqual(status, 0, output);
    for (const name of ['an only test', 'an only it', 'a todo test', 'a todo it']) {
      assert.ok(marked(output, '⊘', `${name}: ${REASON}`), output);
    }
    assert.ok(marked(output, '⊘', 'a skip test: skipped'), output);
    assert.ok(marked(output, '⊘', 'a skip it: skipped'), output);
    assert.ok(!output.includes('a wrapped body ran'), output);
  });

  test('a two-parameter callback-form body is left as written, run even after the file found no app', () => {
    const { status, output } = runSuite(`
test('opens the app', () => { throw missingApp(REASON); });
test('a callback case', (t, done) => { console.log('the callback body ran'); done(); });
`);
    assert.strictEqual(status, 0, output);
    assert.ok(marked(output, '✓', 'a callback case'), output);
    assert.ok(output.includes('the callback body ran'), output);
  });
});
