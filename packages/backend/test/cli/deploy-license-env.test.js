/**
 * Test: the deploy lane LOADS the .env cascade before it resolves the license
 * ([#320](https://github.com/Omega-JS-Stack/omega/issues/320)).
 *
 * A backend deploy runs straight from the CLI, so the key never rides the
 * artifact — it comes out of this process's environment. But nothing else in
 * the CLI boot loads a .env: without the lane's own load, a brand whose
 * OMEGA_LICENSE_KEY sits in the brand-root .env resolved `keyless`, baked
 * OMEGA_LICENSE_STATUS=keyless into dist/.env, and gated every payment
 * provider in production behind one gray log line.
 *
 * The lane is driven for real up to the license call and stopped there by a
 * sentinel: nothing here stages, spawns firebase, or reaches the network.
 *
 * Run: npx omega test backend:cli/deploy-license-env
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const jetpack = require('fs-jetpack');
const expect = require('../../dist/vendor/devkit/test/expect.js');

const defineCases = require('../../dist/vendor/devkit/test/define-cases.js');
const frameworkPackage = require('../../package.json');
const { withoutCI } = require('../../dist/vendor/devkit/test/without-ci.js');
const { withScratchHome } = require('../helpers/_scratch-home.js');

// Thrown from the license seam: the deploy stops there, so nothing is staged
// and firebase is never spawned.
class ResolvedHere extends Error {}

/** A brand root holding the key, with a backend target under targets/. */
function makeBrand() {
  const brandRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'omega-deploy-license-')));
  const projectDir = path.join(brandRoot, 'targets', 'backend');

  jetpack.write(path.join(brandRoot, 'config', 'omega.json5'), JSON.stringify({
    brand: { id: 'lane', name: 'Lane' },
    // NOT a demo-* project: a demo id short-circuits the check before the key
    // is ever read, which would prove nothing.
    cloud: { config: { projectId: 'lane-live' } },
    targets: { backend: { type: 'backend' } },
  }, null, 2));
  jetpack.write(path.join(brandRoot, '.env'), 'OMEGA_LICENSE_KEY="brand-root-key"\n');

  // The brand's ONE version (#869): the deploy reads it before either lane and
  // refuses a target that drifted, so the fixture carries the number at both
  // levels the way a real brand does.
  jetpack.write(path.join(brandRoot, 'package.json'), JSON.stringify({ name: 'lane-brand', version: '0.0.0', private: true }, null, 2));
  // The peers declared, so the verb's alignment step installs nothing here
  jetpack.write(path.join(projectDir, 'package.json'), JSON.stringify({ name: 'lane-backend', version: '0.0.0', private: true, dependencies: frameworkPackage.peerDependencies }, null, 2));

  return { projectDir, cleanup: () => jetpack.remove(brandRoot) };
}

module.exports = defineCases(withScratchHome({
  description: 'The deploy lane loads the .env cascade before the license check (#320)',
  type: 'group',
  timeout: 30000,

  tests: [
    {
      name: 'the-deploy-lane-resolves-the-license-with-the-brand-root-key',
      auth: 'none',

      async run({ expect }) {
        const { projectDir, cleanup } = makeBrand();
        const license = require('../../dist/vendor/devkit/license.js');
        const attachLogFile = require('../../dist/cli/utils/attach-log-file');
        const deployPath = require.resolve('../../dist/cli/commands/deploy.js');
        const realResolve = license.resolveLicenseStamp;
        const savedKey = process.env.OMEGA_LICENSE_KEY;
        const seen = [];
        const restoreTee = attachLogFile.mark();

        try {
          delete process.env.OMEGA_LICENSE_KEY;

          // The stamp reads its key from process.env — so what the environment
          // carries AT THE CALL is the whole question. Patched before the
          // command is required: deploy.js destructures the function at load.
          license.resolveLicenseStamp = () => {
            seen.push(process.env.OMEGA_LICENSE_KEY);
            throw new ResolvedHere();
          };
          delete require.cache[deployPath];
          const DeployCommand = require(deployPath);

          // The direct lane is the one that resolves the license (#872): the bare
          // verb dispatches a runner, which runs `--direct` itself.
          const command = new DeployCommand({ firebaseProjectPath: projectDir, argv: { direct: true }, options: {} });
          command.log = () => {};

          try {
            await command.execute();
          } catch (error) {
            if (!(error instanceof ResolvedHere)) throw error;
          }

          expect(seen, 'the cascade is loaded first, so the brand root\'s key is the one the verdict answers for').toEqual(['brand-root-key']);
        } finally {
          restoreTee();
          license.resolveLicenseStamp = realResolve;
          delete require.cache[deployPath];
          if (savedKey === undefined) delete process.env.OMEGA_LICENSE_KEY;
          else process.env.OMEGA_LICENSE_KEY = savedKey;
          cleanup();
        }
      },
    },

    {
      // A refusal thrown before the stage (here the license seam) still takes the
      // direct lane's own dist/deploy.log layer off, so the tee the run started
      // under keeps receiving and the firebase transcript stops at the refusal.
      name: 'a-refusal-before-the-stage-leaves-the-outer-tee-receiving',
      auth: 'none',

      async run() {
        const { projectDir, cleanup } = makeBrand();
        const license = require('../../dist/vendor/devkit/license.js');
        const attachLogFile = require('../../dist/cli/utils/attach-log-file');
        const deployPath = require.resolve('../../dist/cli/commands/deploy.js');
        const realResolve = license.resolveLicenseStamp;
        const outerPath = path.join(path.dirname(path.dirname(projectDir)), 'outer.log');
        const laneLog = path.join(projectDir, 'dist', 'deploy.log');
        const verbLog = path.join(projectDir, 'logs', 'deploy.log');

        // The tee declines under a runner by design; this asserts what it does
        // when it does not decline.
        await withoutCI(async () => {
          const restoreOuter = attachLogFile.mark();
          attachLogFile(outerPath);
          const restoreTee = attachLogFile.mark();

          try {
            license.resolveLicenseStamp = () => { throw new ResolvedHere(); };
            delete require.cache[deployPath];
            const DeployCommand = require(deployPath);
            const command = new DeployCommand({ firebaseProjectPath: projectDir, argv: { direct: true }, options: {} });
            command.log = () => {};

            await expect((() => command.execute())()).rejects.toThrow(ResolvedHere);
            process.stdout.write('after the refusal\n');
            restoreTee();
            process.stdout.write('after the restore\n');
          } finally {
            restoreTee();
            restoreOuter();
            license.resolveLicenseStamp = realResolve;
            delete require.cache[deployPath];
          }
        });

        const outer = fs.readFileSync(outerPath, 'utf8');
        const lane = fs.readFileSync(laneLog, 'utf8');
        const verb = fs.readFileSync(verbLog, 'utf8');
        cleanup();

        expect(outer, 'the outer tee receives through the run').toMatch(/^after the refusal$/m);
        expect(outer, 'and after the harness restores to its mark').toMatch(/^after the restore$/m);
        expect(!lane.includes('after the refusal'), 'the direct lane took its own layer off at the refusal').toBeTruthy();
        expect(verb, 'the verb log stays on for the rest of the process').toMatch(/^after the refusal$/m);
        expect(!verb.includes('after the restore'), 'until the harness restores to its mark').toBeTruthy();
      },
    },
  ],
}));
