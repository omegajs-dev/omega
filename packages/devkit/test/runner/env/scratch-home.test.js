/**
 * The scratch home for a part of a run: `takeScratchHome()` points the machine
 * home at a fresh temp folder and answers the function that gives it back, and
 * `fixtureScratchHome(project, bundled)` takes temp-home's whole-process home
 * only when the project is the bundled fixture.
 *
 * `fixtureScratchHome` changes the home for the process that calls it, so each
 * of its cases runs in a child with no `OMEGA_HOME` of its own.
 *
 * Run: npm test -- test/runner/env/scratch-home.test.js
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, run, withEnv, describeRun } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { takeScratchHome } = require('@omega.js/devkit/test/scratch-home');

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
  const env = { ...process.env };
  delete env.OMEGA_HOME;

  const result = run(process.execPath, ['-e', script], { env });
  assert.strictEqual(result.status, 0, describeRun(result));
  return JSON.parse(result.stderr);
}

describe('scratch-home', () => {
  test('takeScratchHome over a set home: a new temp folder, then the earlier home back and the folder gone', () => {
    const earlier = mkTmp('devkit-scratch-earlier-');
    withEnv({ OMEGA_HOME: earlier }, () => {
      const giveBack = takeScratchHome();
      const scratch = process.env.OMEGA_HOME;

      assert.notStrictEqual(scratch, earlier, 'the home moved off the earlier one');
      assert.strictEqual(underTmp(scratch), true, `${scratch} is under the OS temp folder`);
      assert.match(path.basename(scratch), /^omega-test-home-/, 'the folder carries the scratch home prefix');
      assert.strictEqual(fs.statSync(scratch).isDirectory(), true, `${scratch} exists while taken`);

      giveBack();

      assert.strictEqual(process.env.OMEGA_HOME, earlier);
      assert.strictEqual(fs.existsSync(scratch), false, `${scratch} is left behind`);
    });
  });

  test('takeScratchHome over an unset home: the home is unset again after the give-back', () => {
    withEnv({ OMEGA_HOME: undefined }, () => {
      const giveBack = takeScratchHome();
      const scratch = process.env.OMEGA_HOME;

      assert.strictEqual(underTmp(scratch), true, `${scratch} is under the OS temp folder`);
      assert.match(path.basename(scratch), /^omega-test-home-/, 'the folder carries the scratch home prefix');

      giveBack();

      assert.strictEqual('OMEGA_HOME' in process.env, false, `OMEGA_HOME is still ${process.env.OMEGA_HOME}`);
      assert.strictEqual(fs.existsSync(scratch), false, `${scratch} is left behind`);
    });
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
