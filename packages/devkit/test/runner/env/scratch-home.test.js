/**
 * `fixtureScratchHome(project, bundled, { env })` takes temp-home's whole-process
 * home, and names it on `env`, only when the project is the bundled fixture. It changes
 * the home for the process that calls it, so each case runs in a child with no
 * `OMEGA_HOME` of its own.
 *
 * Run: npm test -- test/runner/env/scratch-home.test.js
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, run, describeRun } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MODULE = require.resolve('@omega.js/devkit/test/scratch-home');
const TMP = [os.tmpdir(), fs.realpathSync(os.tmpdir())];

const underTmp = (dir) => TMP.some((root) => dir.startsWith(`${root}${path.sep}`));

// Call fixtureScratchHome in a child with no OMEGA_HOME; it reports the answer and the home after.
function fixtureFrom(project, bundled) {
  const script = `
    const { fixtureScratchHome } = require(${JSON.stringify(MODULE)});
    const answer = fixtureScratchHome(${JSON.stringify(project)}, ${JSON.stringify(bundled)});
    process.stderr.write(JSON.stringify({ answer, home: process.env.OMEGA_HOME === undefined ? null : process.env.OMEGA_HOME }));
  `;
  const result = run(process.execPath, ['-e', script], { env: ownEnv(['OMEGA_HOME']) });
  assert.strictEqual(result.status, 0, describeRun(result));
  return JSON.parse(result.stderr);
}

describe('scratch-home', () => {
  test('an env handed to fixtureScratchHome holds both names the process got, and one of another project keeps its own', () => {
    const bundled = mkTmp('devkit-scratch-handed-');
    const script = `
    const { fixtureScratchHome } = require(${JSON.stringify(MODULE)});
    const other = { OMEGA_HOME: 'own' };
    fixtureScratchHome(${JSON.stringify(path.join(bundled, 'brand'))}, ${JSON.stringify(bundled)}, { env: other });
    const env = {};
    fixtureScratchHome(${JSON.stringify(bundled)}, ${JSON.stringify(bundled)}, { env });
    const { OMEGA_HOME, CLAUDE_CONFIG_DIR } = process.env;
    process.stderr.write(JSON.stringify({ other, env, taken: { OMEGA_HOME, CLAUDE_CONFIG_DIR } }));
  `;
    const result = run(process.execPath, ['-e', script], { env: ownEnv(['OMEGA_HOME', 'CLAUDE_CONFIG_DIR']) });
    assert.strictEqual(result.status, 0, describeRun(result));
    const { other, env, taken } = JSON.parse(result.stderr);

    assert.deepStrictEqual(other, { OMEGA_HOME: 'own' });
    assert.deepStrictEqual(env, taken);
    assert.ok(underTmp(env.OMEGA_HOME) && underTmp(env.CLAUDE_CONFIG_DIR), JSON.stringify(env));
  });

  test('fixtureScratchHome with the bundled fixture takes a scratch home for the process', () => {
    const bundled = mkTmp('devkit-scratch-bundled-');
    const { answer, home } = fixtureFrom(`${bundled}${path.sep}`, bundled);

    assert.strictEqual(answer, true, 'the bundled fixture takes the scratch home');
    assert.strictEqual(home && underTmp(home) && path.basename(home).startsWith('omega-test-home-'), true, `the home is ${home}`);
  });

  test('fixtureScratchHome with any other project leaves the home alone and answers false', () => {
    const root = mkTmp('devkit-scratch-other-');
    const { answer, home } = fixtureFrom(path.join(root, 'brand'), path.join(root, 'bundled'));

    assert.strictEqual(answer, false);
    assert.strictEqual(home, null, 'the home is still unset');
  });
});
