/**
 * An emulator command that can actually BOOT in a test: the real spawn, process
 * group, pid record and ports, over a `firebase` on its own PATH that stands in
 * for the minute a real stack takes and decides only whether the ready line
 * arrives and when the child exits. `_`-prefixed: a helper, never a suite.
 */
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { mkTmp, ownEnv, freePorts } = require('@omega.js/backend/test');
const EmulatorCommand = require('../../dist/cli/commands/emulator.js');
const { EMULATORS, emulatorsOn } = require('./_backend-target.js');
const { firebaseScript } = require('./_firebase-stand-in.js');

// A `firebase emulators:start` that comes up, and goes half a second later.
const FIREBASE_READY_THEN_EXITS = firebaseScript('echo "All emulators ready!"\nsleep 0.5\n');

/**
 * The command over a throwaway project whose firebase.json names ports nothing
 * else uses; one it does not name is a test's own. What reaches outside the project stands down: attachVerbLog,
 * ensureStaged, startStageWatch and reapMachineOrphans, the machine-wide sweep,
 * which signals every REAL orphan whoever left it.
 * @param {string} script - The `firebase` on its PATH.
 * @returns {Promise<{ command: object, lines: string[], ports: object }>} The command, what it logged, emulator name to port.
 */
async function bootableCommand(script) {
  const projectDir = mkTmp('omega-boot-');
  const ports = await freePorts(EMULATORS);
  jetpack.write(path.join(projectDir, 'firebase.json'), JSON.stringify({ emulators: emulatorsOn(ports) }, null, 2));
  jetpack.dir(path.join(projectDir, 'dist'));
  jetpack.file(path.join(projectDir, 'bin', 'firebase'), { content: script, mode: '755' });

  const command = new EmulatorCommand({
    firebaseProjectPath: projectDir,
    argv: { https: false, seed: false },
    options: {},
    env: ownEnv({ PATH: `${path.join(projectDir, 'bin')}${path.delimiter}${process.env.PATH}`, OMEGA_TEST_PORTS: 'true' }),
  });
  const lines = [];

  command.log = (message) => lines.push(String(message));
  command.logWarning = (message) => lines.push(String(message));
  command.logError = (message) => lines.push(String(message));
  command.attachVerbLog = () => '';
  command.ensureStaged = () => {};
  command.startStageWatch = () => ({ close: () => {} });
  command.reapMachineOrphans = async () => {};

  return { command, lines, ports };
}

module.exports = { FIREBASE_READY_THEN_EXITS, bootableCommand };
