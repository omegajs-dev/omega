/**
 * The scratch home for a part of a run: `takeScratchHome()` points the machine
 * home at a fresh temp folder and answers the function that gives it back, and
 * `fixtureScratchHome(project, bundled)` takes temp-home's whole-process home
 * only when the project is the bundled fixture.
 *
 * `fixtureScratchHome` changes the home for the process that calls it, so each
 * of its cases runs in a child with no `OMEGA_HOME` of its own.
 *
 * Run: npm test -- test/scratch-home.test.js
 */
const { describe, test, expect, mkTmp } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { takeScratchHome } = require('@omega.js/devkit/test/scratch-home');

const MODULE = require.resolve('@omega.js/devkit/test/scratch-home');
const TMP = [os.tmpdir(), fs.realpathSync(os.tmpdir())];

const underTmp = (dir) => TMP.some((root) => dir.startsWith(`${root}${path.sep}`));

// Put OMEGA_HOME back to `value` (unset when undefined) at the end of a case.
function restoreHome(t, value) {
  t.after(() => {
    if (value === undefined) delete process.env.OMEGA_HOME;
    else process.env.OMEGA_HOME = value;
  });
}

// Call fixtureScratchHome in a child with no OMEGA_HOME; it reports the answer and the home after.
function fixtureFrom(project, bundled) {
  const script = `
    const { fixtureScratchHome } = require(${JSON.stringify(MODULE)});
    const answer = fixtureScratchHome(${JSON.stringify(project)}, ${JSON.stringify(bundled)});
    process.stderr.write(JSON.stringify({ answer, home: process.env.OMEGA_HOME === undefined ? null : process.env.OMEGA_HOME }));
  `;
  const env = { ...process.env };
  delete env.OMEGA_HOME;

  const result = spawnSync(process.execPath, ['-e', script], { env, encoding: 'utf8' });
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stderr);
}

describe('scratch-home', () => {
  test('takeScratchHome over a set home: a new temp folder, then the earlier home back and the folder gone', (t) => {
    const earlier = mkTmp('devkit-scratch-earlier-');
    restoreHome(t, process.env.OMEGA_HOME);
    process.env.OMEGA_HOME = earlier;

    const giveBack = takeScratchHome();
    const scratch = process.env.OMEGA_HOME;

    expect(scratch, 'the home moved off the earlier one').not.toBe(earlier);
    expect(underTmp(scratch), `${scratch} is under the OS temp folder`).toBe(true);
    expect(path.basename(scratch), 'the folder carries the scratch home prefix').toMatch(/^omega-test-home-/);
    expect(fs.statSync(scratch).isDirectory(), `${scratch} exists while taken`).toBe(true);

    giveBack();

    expect(process.env.OMEGA_HOME).toBe(earlier);
    expect(fs.existsSync(scratch), `${scratch} is left behind`).toBe(false);
  });

  test('takeScratchHome over an unset home: the home is unset again after the give-back', (t) => {
    restoreHome(t, process.env.OMEGA_HOME);
    delete process.env.OMEGA_HOME;

    const giveBack = takeScratchHome();
    const scratch = process.env.OMEGA_HOME;

    expect(underTmp(scratch), `${scratch} is under the OS temp folder`).toBe(true);
    expect(path.basename(scratch), 'the folder carries the scratch home prefix').toMatch(/^omega-test-home-/);

    giveBack();

    expect('OMEGA_HOME' in process.env, `OMEGA_HOME is still ${process.env.OMEGA_HOME}`).toBe(false);
    expect(fs.existsSync(scratch), `${scratch} is left behind`).toBe(false);
  });

  test('fixtureScratchHome with the bundled fixture takes a scratch home for the process', () => {
    const bundled = mkTmp('devkit-scratch-bundled-');
    const { answer, home } = fixtureFrom(`${bundled}${path.sep}`, bundled);

    expect(answer, 'the bundled fixture takes the scratch home').toBe(true);
    expect(home && underTmp(home) && path.basename(home).startsWith('omega-test-home-'), `the home is ${home}`).toBe(true);
  });

  test('fixtureScratchHome with any other project leaves the home alone and answers false', () => {
    const root = mkTmp('devkit-scratch-other-');
    const { answer, home } = fixtureFrom(path.join(root, 'brand'), path.join(root, 'bundled'));

    expect(answer).toBe(false);
    expect(home, 'the home is still unset').toBe(null);
  });
});
