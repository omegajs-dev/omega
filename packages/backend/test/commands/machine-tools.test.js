/**
 * Test: the backend reads its machine tools from the one devkit list.
 *
 * The emulator test lane cannot run without Java and the Firebase CLI, so it
 * refuses with the list's one line and exit code 1. A custom backend has no
 * emulator, so its setup checks drop the Java and Firebase CLI checks.
 *
 * The missing tool is a real PATH with nothing on it, so the lane's own probe
 * finds nothing and no case touches this machine's java or firebase.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const { MACHINE_TOOLS, machineToolLine } = require('../../dist/vendor/devkit/machine-tools.js');
const { FIREBASE_ONLY_SETUP_CHECKS } = require('../../dist/cli/utils/project-type.js');
const TestCommand = require('../../dist/cli/commands/test.js');
const { getTests } = require('../../dist/cli/commands/setup-tests/index.js');
require('../../dist/vendor/devkit/test/temp-home.js');
const { describe, test, mkTmp, ownEnv, captureConsole } = require('@omega.js/backend/test');

/** A backend target named `backend` on disk, its project type as given (omitted = firebase). */
function targetDir({ projectType } = {}) {
  const dir = fs.realpathSync(mkTmp('omega-machine-tools-'));
  const backend = projectType ? { type: 'backend', projectType } : { type: 'backend' };

  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'fixture-backend', version: '0.0.0' }));
  fs.mkdirSync(path.join(dir, 'config'));
  fs.writeFileSync(path.join(dir, 'config', 'omega.json5'), JSON.stringify({
    brand: { id: 'fixture', name: 'Fixture Brand', url: 'https://fixture.test' },
    targets: { backend },
  }));
  return dir;
}

/** The target checks a target actually runs, by class name. */
function setupCheckNames(dir) {
  return getTests({ main: { firebaseProjectPath: dir } }).map((test) => test.constructor.name);
}

describe('Backend machine tools: the emulator lane refuses on a missing tool, a custom backend skips the tool checks', () => {
  test('the emulator test lane with Java missing refuses with the line and exit code 1', async (t) => {
    const dir = targetDir();
    const java = MACHINE_TOOLS.backend.find((tool) => tool.name === 'java');
    const line = machineToolLine({ target: 'backend', type: 'backend', name: java.name, why: java.why, install: java.install[process.platform] });
    const printed = captureConsole(t, ['log', 'warn', 'error']);

    const command = new TestCommand({ firebaseProjectPath: dir, argv: { _: [] }, options: {}, env: ownEnv({ PATH: mkTmp('omega-empty-path-') }) });
    const { exitCode: code } = await command.bootEmulator({});
    const output = printed.join('\n');

    assert.ok(output.includes(line), `the refusal is the list's one line: ${output}`);
    assert.strictEqual(code, 1, 'a refused lane fails the process');
    assert.doesNotMatch(output, /Starting Firebase emulator/, 'the refusal comes before the emulator boot');
  });

  test('a custom backend runs no Java or Firebase CLI setup check, a Firebase backend runs both', () => {
    for (const check of ['java-installed', 'firebase-cli']) {
      assert.ok(FIREBASE_ONLY_SETUP_CHECKS.includes(check), `${check} is in the Firebase-only set`);
    }

    const kept = setupCheckNames(targetDir({ projectType: 'custom' }));
    assert.strictEqual(kept.includes('JavaInstalledTest'), false, 'a custom backend has no emulator to need Java');
    assert.strictEqual(kept.includes('FirebaseCliTest'), false, 'a custom backend never calls the Firebase CLI');

    const full = setupCheckNames(targetDir());
    assert.strictEqual(full.includes('JavaInstalledTest'), true);
    assert.strictEqual(full.includes('FirebaseCliTest'), true);
  });
});
