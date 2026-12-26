/**
 * Test: the deploy LOADS the .env cascade from the project's own root before it
 * resolves the license.
 *
 * The key never rides the artifact: it comes out of the env the verb runs on.
 * The generated dist/.env leaves it out on purpose, so only the project root's
 * cascade carries it, for a backend used alone and a target's own .env alike.
 *
 * The lane is driven for real up to the license call and stopped there by a
 * sentinel: nothing here stages, and the Firebase CLI it asks for the project's
 * functions on the way is a stand-in, so nothing reaches the network.
 */
const fs = require('fs');
const path = require('path');
const jetpack = require('fs-jetpack');

const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv } = require('@omega.js/backend/test');
const frameworkPackage = require('../../../package.json');
const { SERVICE_ACCOUNT, cloudTools } = require('../../lib/_deploy-lane.js');
const { CI_FLAGS } = require('../../../dist/vendor/devkit/ci.js');
const { SERVICE_ACCOUNT_REL } = require('../../../dist/vendor/devkit/service-account.js');
const { NO_RECORDED_TOOLS } = require('../../../dist/vendor/devkit/test/recorded-tools.js');

// Thrown from the license seam: the deploy stops there, so nothing is staged or uploaded.
class ResolvedHere extends Error {}

/**
 * A backend project on disk: alone, with its config at its own root, or as a
 * target under a brand root's targets/.
 * @param {object} [options] - `inBrand: true` nests the target under a brand.
 * @returns {{ root: string, projectDir: string }} The brand root (or the project itself) and the target.
 */
function makeProject({ inBrand = false } = {}) {
  const root = fs.realpathSync(mkTmp('omega-deploy-license-'));
  const projectDir = inBrand ? path.join(root, 'targets', 'backend') : root;

  jetpack.write(path.join(root, 'config', 'omega.json5'), JSON.stringify({
    brand: { id: 'lane', name: 'Lane' },
    // NOT a demo-* project: a demo id short-circuits the check before the key
    // is ever read, which would prove nothing.
    cloud: { config: { projectId: 'lane-live' } },
    targets: { backend: { type: 'backend' } },
  }, null, 2));

  // The brand's ONE version: the deploy reads it before either lane and
  // refuses a target that drifted, so the fixture carries the number at both
  // levels the way a real brand does.
  if (inBrand) {
    jetpack.write(path.join(root, 'package.json'), JSON.stringify({ name: 'lane-brand', version: '0.0.0', private: true }, null, 2));
  }
  // The peers declared, so the verb's alignment step installs nothing here
  jetpack.write(path.join(projectDir, 'package.json'), JSON.stringify({ name: 'lane-backend', version: '0.0.0', private: true, dependencies: frameworkPackage.peerDependencies }, null, 2));
  // The Admin account's key, which a deploy of functions stops without
  jetpack.write(path.join(root, inBrand ? SERVICE_ACCOUNT_REL : 'service-account.json'), SERVICE_ACCOUNT);

  return { root, projectDir };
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

/**
 * Run `deploy --direct` up to the license check and answer what the env handed
 * to it carried under `key`, once per call. The stamp reads its key from that
 * env, so what it carries AT THE CALL is the whole question.
 * @param {object} t - The case's context.
 * @param {string} projectDir - The backend target.
 * @param {object} [options] - `key`: the name to read (default the license key);
 *   `env`: the shell the deploy runs in (default one without that key).
 * @returns {Promise<Array<string|undefined>>} The values seen.
 */
async function seenAtLicenseCheck(t, projectDir, { key = 'OMEGA_LICENSE_KEY', env = ownEnv([key]) } = {}) {
  const attachLogFile = require('../../../dist/cli/utils/attach-log-file');
  const seen = [];
  t.after(attachLogFile.mark());

  const DeployCommand = deployWithSeam(t, ({ env: handed }) => {
    seen.push(handed[key]);
    throw new ResolvedHere();
  });

  // The direct lane is the one that resolves the license: the bare verb
  // dispatches a runner, which runs `--direct` itself.
  const command = new DeployCommand({ firebaseProjectPath: projectDir, argv: { direct: true }, options: {}, env: { ...env, PATH: cloudTools().PATH } });
  command.log = () => {};

  await assert.rejects(command.execute(), ResolvedHere);
  return seen;
}

describe('The deploy loads the project root\'s .env cascade before the license check', { skip: NO_RECORDED_TOOLS }, () => {
  test('a-backend-used-alone-hands-the-license-check-its-root-key', async (t) => {
    const { projectDir } = makeProject();
    jetpack.write(path.join(projectDir, '.env'), 'OMEGA_LICENSE_KEY="alone-root-key"\n');

    assert.deepStrictEqual(await seenAtLicenseCheck(t, projectDir), ['alone-root-key'], 'nothing sits above a project alone, so its own root .env is where the key lives');
  });

  test('the-root-env-wins-over-a-dist-env-an-earlier-build-left', async (t) => {
    const { projectDir } = makeProject();
    jetpack.write(path.join(projectDir, '.env'), 'LANE_PROBE="root-value"\n');
    // A development build's leftover: older, and not what this deploy is for
    jetpack.write(path.join(projectDir, 'dist', '.env'), 'LANE_PROBE="dist-build-value"\n');

    assert.deepStrictEqual(await seenAtLicenseCheck(t, projectDir, { key: 'LANE_PROBE' }), ['root-value'], 'the deploy runs on the root file, never on what the last build wrote');
  });

  test('a-target-env-key-wins-over-the-brand-root-key', async (t) => {
    const { root, projectDir } = makeProject({ inBrand: true });
    jetpack.write(path.join(root, '.env'), 'OMEGA_LICENSE_KEY="brand-root-key"\n');
    jetpack.write(path.join(projectDir, '.env'), 'OMEGA_LICENSE_KEY="target-key"\n');

    assert.deepStrictEqual(await seenAtLicenseCheck(t, projectDir), ['target-key'], 'the target\'s own .env is the per-target override');
  });

  test('a-brand-root-key-reaches-the-license-check-with-no-target-env', async (t) => {
    const { root, projectDir } = makeProject({ inBrand: true });
    jetpack.write(path.join(root, '.env'), 'OMEGA_LICENSE_KEY="brand-root-key"\n');

    assert.deepStrictEqual(await seenAtLicenseCheck(t, projectDir), ['brand-root-key'], 'the cascade walks on to the brand root');
  });

  test('the-root-env-production-overlay-is-the-key-checked', async (t) => {
    const { projectDir } = makeProject();
    jetpack.write(path.join(projectDir, '.env'), 'OMEGA_LICENSE_KEY="base-key"\n');
    jetpack.write(path.join(projectDir, '.env.production'), 'OMEGA_LICENSE_KEY="production-key"\n');

    // A laptop's shell, whose own sniff answers development: a deploy is
    // production all the same, so the production overlay is the one read.
    const env = ownEnv({ OMEGA_LICENSE_KEY: undefined, OMEGA_ENVIRONMENT: undefined, ENVIRONMENT: undefined, FUNCTIONS_EMULATOR: undefined, TERM_PROGRAM: 'vscode' });

    assert.deepStrictEqual(await seenAtLicenseCheck(t, projectDir, { env }), ['production-key'], 'the production overlay wins over its own .env');
  });

  // A refusal thrown before the stage (here the license seam) still takes the
  // direct lane's own dist/deploy.log layer off, so the tee the run started
  // under keeps receiving and the firebase transcript stops at the refusal.
  test('a-refusal-before-the-stage-leaves-the-outer-tee-receiving', async (t) => {
    const { projectDir } = makeProject({ inBrand: true });
    const attachLogFile = require('../../../dist/cli/utils/attach-log-file');
    const outerPath = path.join(path.dirname(path.dirname(projectDir)), 'outer.log');
    const laneLog = path.join(projectDir, 'dist', 'deploy.log');
    const verbLog = path.join(projectDir, 'logs', 'deploy.log');
    const DeployCommand = deployWithSeam(t, () => { throw new ResolvedHere(); });

    // The tee declines under a runner by design; this asserts what it does
    // when it does not decline.
    const env = { ...ownEnv(CI_FLAGS), PATH: cloudTools().PATH };
    const restoreOuter = attachLogFile.mark();
    attachLogFile(outerPath, { env });
    const restoreTee = attachLogFile.mark();

    try {
      const command = new DeployCommand({ firebaseProjectPath: projectDir, argv: { direct: true }, options: {}, env });
      command.log = () => {};

      await assert.rejects(command.execute(), ResolvedHere);
      // Each on a line of its own: Node's test runner writes its reports to this stdout, with no line end
      process.stdout.write('\nafter the refusal\n');
      restoreTee();
      process.stdout.write('\nafter the restore\n');
    } finally {
      restoreTee();
      restoreOuter();
    }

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
