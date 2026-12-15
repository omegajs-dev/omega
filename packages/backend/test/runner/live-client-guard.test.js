/**
 * No test or dev process holds a live firebase-admin client: the CLI's
 * `initFirebase({ emulator: true })` replaces a live app the process opened
 * first with emulatorAdmin's own, no target check opens an app or reads or
 * writes the live project, and Omega booted in a test-run process outside the emulator
 * refuses the brand's service account. Offline: the connect trap is armed, so
 * nothing these cases do can leave the machine.
 */
require('../../dist/vendor/devkit/test/temp-home.js');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const admin = require('firebase-admin');
const { describe, test, applyEnv, ownEnv, writeTree } = require('@omega.js/backend/test');
const connectTrap = require('../../dist/test/connect-trap.js');
const { recordAttempts } = require('../lib/_connect-attempts.js');
const { refuseSpawns } = require('../lib/_spawn-attempts.js');
const { assertEmulator } = require('../../dist/test/emulator-admin.js');
const { initFirebase } = require('../../dist/cli/commands/firebase-init.js');
const { emulatorHostsEnv } = require('../../dist/cli/utils/emulator-hosts.js');
const { loadFiles, getRulesFile } = require('../../dist/cli/utils/target-checks.js');
const { getTests } = require('../../dist/cli/commands/setup-tests/index.js');
const helpers = require('../../dist/cli/commands/setup-tests/helpers.js');
const backendPackage = require('../../package.json');
const { buildDemoServiceAccount } = require('../../dist/cli/commands/setup-tests/service-account.js');
const { Omega } = require('../../dist/omega/index.js');

// The vars initFirebase points the process with, off from the start. Its own case
// sets them for good, so it comes last.
applyEnv([...Object.keys(emulatorHostsEnv({})), 'GCLOUD_PROJECT']);

// The commands the target checks spawn: a tool's version and the CLI's login, none naming a project.
const CHECK_SPAWNS = ['firebase projects:list', 'gcloud --version'];

const suffix = () => crypto.randomBytes(4).toString('hex');

/**
 * A backend target of the case's own: its emulator project in `.firebaserc`,
 * firebase-admin resolving from its root to this process's copy, and any extra files.
 * @param {string} projectId - The emulator project the target names
 * @param {Object<string, string>} [files] - More files, relative path to contents
 * @returns {string} The target root
 */
function target(projectId, files = {}) {
  return writeTree({
    'package.json': JSON.stringify({ name: 'live-client-guard-target' }),
    '.firebaserc': JSON.stringify({ projects: { default: projectId } }),
    // A live initFirebase resolves firebase-admin from the target: without it a target
    // check could open no app whatever it did, and its case would pass with nothing proven
    'node_modules/firebase-admin/package.json': JSON.stringify({ name: 'firebase-admin', main: 'index.js' }),
    'node_modules/firebase-admin/index.js': `module.exports = require(${JSON.stringify(require.resolve('firebase-admin'))});\n`,
    ...files,
  }, 'live-client-guard-');
}

// Each app the case leaves open, deleted when it ends.
const deleteApps = () => Promise.all(admin.apps.map((app) => app.delete()));

describe('no test or dev process holds a live firebase-admin client', () => {
  test('no target check opens an app or reads or writes the live project, its service account at hand', async (t) => {
    const attempts = recordAttempts(t);
    t.after(deleteApps);
    const liveId = `real-brand-${suffix()}`;
    const root = target(liveId, { 'service-account.json': JSON.stringify(buildDemoServiceAccount(liveId)) });
    // The main as the target checks' runner builds it before the registry
    const main = loadFiles({ firebaseProjectPath: root, default: {}, argv: { _: ['test'] }, packageJSON: backendPackage });
    getRulesFile(main);
    main.projectId = liveId;
    const checks = getTests({ main, package: main.package, packageJSON: backendPackage, gitignore: main.gitignore, hasContent: helpers.hasContent, loadJSON: helpers.loadJSON });
    const spawned = refuseSpawns(t);

    for (const check of checks) {
      await check.run().catch((error) => error);
    }

    assert.ok(checks.length > 0, 'the registry built its checks');
    assert.deepStrictEqual(admin.apps.map((app) => app.name), [], 'no firebase-admin app was opened');
    assert.deepStrictEqual(attempts, [], 'no connect or lookup was attempted');
    assert.deepStrictEqual(spawned.filter((command) => !CHECK_SPAWNS.includes(command)), [], 'no check spawns a command past the named ones');
  });

  test('Omega booted in a test-run process outside the emulator refuses the brand\'s service account and opens no app', async (t) => {
    connectTrap.install();
    t.after(deleteApps);
    const liveId = `real-brand-${suffix()}`;
    const root = target(liveId, {
      'dist/package.json': JSON.stringify({ name: 'live-client-guard-backend', version: '0.0.0' }),
      'dist/service-account.json': JSON.stringify(buildDemoServiceAccount(liveId)),
    });
    // A suite's env: the run named testing, and no emulator, cloud runtime or ambient credential
    const env = ownEnv({ OMEGA_ENVIRONMENT: 'testing', FUNCTIONS_EMULATOR: undefined, K_SERVICE: undefined, FUNCTION_TARGET: undefined, GOOGLE_APPLICATION_CREDENTIALS: undefined, FIREBASE_CONFIG: undefined });

    assert.throws(() => new Omega().initialize({ cwd: path.join(root, 'dist'), sentry: false, env }), { message: /test run never opens the live project/ }, 'the boot refused, saying why');
    assert.deepStrictEqual(admin.apps.map((app) => app.name), [], 'no firebase-admin app was opened');
  });

  test('initFirebase with emulator: true replaces a live app opened first with its own on the emulator', async (t) => {
    connectTrap.install();
    t.after(deleteApps);
    const liveId = `real-brand-${suffix()}`;
    const demoId = `demo-init-${suffix()}`;
    const root = target(demoId);
    admin.initializeApp({ projectId: liveId });

    const { admin: given, projectId } = await initFirebase({ firebaseProjectPath: root, emulator: true });

    assert.strictEqual(projectId, demoId, 'the project is the target\'s, never the live app\'s');
    assert.deepStrictEqual(given.apps.map((app) => app.options.projectId), [demoId], 'the live app is gone, the one app left is the emulator\'s');
    assertEmulator(given, { firestore: true, auth: true, database: given.database(), ownApp: true });
  });
});
