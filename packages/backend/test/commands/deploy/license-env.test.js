/**
 * Test: the deploy lane LOADS the .env cascade before it resolves the license.
 *
 * A backend deploy runs straight from the CLI, so the key never rides the
 * artifact: it comes out of this process's environment. Without the lane's
 * own load, a brand whose OMEGA_LICENSE_KEY sits in the brand-root .env
 * resolved `keyless` and gated every payment provider in production.
 *
 * The lane is driven for real up to the license call and stopped there by a
 * sentinel: nothing here stages, spawns firebase, or reaches the network.
 */
const fs = require('fs');
const path = require('path');
const jetpack = require('fs-jetpack');

const assert = require('node:assert/strict');
const { describe, test, mkTmp, withEnv } = require('@omega.js/backend/test');
const frameworkPackage = require('../../../package.json');
const { withoutCI } = require('../../../dist/vendor/devkit/test/without-ci.js');
require('../../../dist/vendor/devkit/test/temp-home.js');

// Thrown from the license seam: the deploy stops there, so nothing is staged
// and firebase is never spawned.
class ResolvedHere extends Error {}

/** A brand root holding the key, with a backend target under targets/. */
function makeBrand() {
  const brandRoot = fs.realpathSync(mkTmp('omega-deploy-license-'));
  const projectDir = path.join(brandRoot, 'targets', 'backend');

  jetpack.write(path.join(brandRoot, 'config', 'omega.json5'), JSON.stringify({
    brand: { id: 'lane', name: 'Lane' },
    // NOT a demo-* project: a demo id short-circuits the check before the key
    // is ever read, which would prove nothing.
    cloud: { config: { projectId: 'lane-live' } },
    targets: { backend: { type: 'backend' } },
  }, null, 2));
  jetpack.write(path.join(brandRoot, '.env'), 'OMEGA_LICENSE_KEY="brand-root-key"\n');

  // The brand's ONE version: the deploy reads it before either lane and
  // refuses a target that drifted, so the fixture carries the number at both
  // levels the way a real brand does.
  jetpack.write(path.join(brandRoot, 'package.json'), JSON.stringify({ name: 'lane-brand', version: '0.0.0', private: true }, null, 2));
  // The peers declared, so the verb's alignment step installs nothing here
  jetpack.write(path.join(projectDir, 'package.json'), JSON.stringify({ name: 'lane-backend', version: '0.0.0', private: true, dependencies: frameworkPackage.peerDependencies }, null, 2));

  return { projectDir };
}

/**
 * The deploy command, loaded fresh with the license seam mocked for the case:
 * deploy.js destructures the function at load, so the mock goes on first.
 * @param {object} t - The case's context.
 * @param {Function} resolveLicenseStamp - The seam's stand-in.
 * @returns {Function} DeployCommand.
 */
function deployWithSeam(t, resolveLicenseStamp) {
  const license = require('../../../dist/vendor/devkit/license.js');
  const deployPath = require.resolve('../../../dist/cli/commands/deploy.js');
  t.mock.method(license, 'resolveLicenseStamp', resolveLicenseStamp);
  delete require.cache[deployPath];
  t.after(() => { delete require.cache[deployPath]; });
  return require(deployPath);
}

describe('The deploy lane loads the .env cascade before the license check', () => {
  test('the-deploy-lane-resolves-the-license-with-the-brand-root-key', async (t) => {
    const { projectDir } = makeBrand();
    const attachLogFile = require('../../../dist/cli/utils/attach-log-file');
    const seen = [];
    t.after(attachLogFile.mark());

    // The stamp reads its key from process.env, so what the environment
    // carries AT THE CALL is the whole question.
    const DeployCommand = deployWithSeam(t, () => {
      seen.push(process.env.OMEGA_LICENSE_KEY);
      throw new ResolvedHere();
    });

    // The direct lane is the one that resolves the license: the bare verb
    // dispatches a runner, which runs `--direct` itself.
    const command = new DeployCommand({ firebaseProjectPath: projectDir, argv: { direct: true }, options: {} });
    command.log = () => {};

    await withEnv(['OMEGA_LICENSE_KEY'], () => assert.rejects(command.execute(), ResolvedHere));

    assert.deepStrictEqual(seen, ['brand-root-key'], 'the cascade is loaded first, so the brand root\'s key is the one the verdict answers for');
  });

  // A refusal thrown before the stage (here the license seam) still takes the
  // direct lane's own dist/deploy.log layer off, so the tee the run started
  // under keeps receiving and the firebase transcript stops at the refusal.
  test('a-refusal-before-the-stage-leaves-the-outer-tee-receiving', async (t) => {
    const { projectDir } = makeBrand();
    const attachLogFile = require('../../../dist/cli/utils/attach-log-file');
    const outerPath = path.join(path.dirname(path.dirname(projectDir)), 'outer.log');
    const laneLog = path.join(projectDir, 'dist', 'deploy.log');
    const verbLog = path.join(projectDir, 'logs', 'deploy.log');
    const DeployCommand = deployWithSeam(t, () => { throw new ResolvedHere(); });

    // The tee declines under a runner by design; this asserts what it does
    // when it does not decline.
    await withoutCI(async () => {
      const restoreOuter = attachLogFile.mark();
      attachLogFile(outerPath);
      const restoreTee = attachLogFile.mark();

      try {
        const command = new DeployCommand({ firebaseProjectPath: projectDir, argv: { direct: true }, options: {} });
        command.log = () => {};

        await assert.rejects(command.execute(), ResolvedHere);
        process.stdout.write('after the refusal\n');
        restoreTee();
        process.stdout.write('after the restore\n');
      } finally {
        restoreTee();
        restoreOuter();
      }
    });

    const outer = fs.readFileSync(outerPath, 'utf8');
    const lane = fs.readFileSync(laneLog, 'utf8');
    const verb = fs.readFileSync(verbLog, 'utf8');

    assert.match(outer, /^after the refusal$/m, 'the outer tee receives through the run');
    assert.match(outer, /^after the restore$/m, 'and after the harness restores to its mark');
    assert.ok(!lane.includes('after the refusal'), 'the direct lane took its own layer off at the refusal');
    assert.match(verb, /^after the refusal$/m, 'the verb log stays on for the rest of the process');
    assert.ok(!verb.includes('after the restore'), 'until the harness restores to its mark');
  });
});
