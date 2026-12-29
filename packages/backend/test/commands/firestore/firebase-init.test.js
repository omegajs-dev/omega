/**
 * Test: the firebase-admin a `--production` subcommand works with is the framework's own copy,
 * though the target has one too: omega's reading and writing of a document knows a time and a
 * link by the classes of its own copy. The service account is made up, and the connect trap is
 * armed, so nothing leaves the machine.
 *
 * Run (from packages/backend): npm test -- test/commands/firestore/firebase-init.test.js
 */
const assert = require('node:assert/strict');
const admin = require('firebase-admin');
const { describe, test, ownEnv, writeTree } = require('@omega.js/backend/test');
const connectTrap = require('../../../dist/vendor/devkit/test/connect-trap.js');
const { initFirebase } = require('../../../dist/cli/commands/firebase-init.js');
const { buildDemoServiceAccount } = require('../../../dist/cli/commands/setup-tests/service-account.js');

const PROJECT = 'demo-firebase-init';

// As much of a second copy as the live branch calls
const SECOND_COPY = `module.exports = { apps: [], credential: { cert: (key) => key }, initializeApp: () => {} };\n`;

describe('initFirebase() for the live stack', () => {
  test('hands back the framework\'s firebase-admin, on the target\'s project, in a target with a copy of its own', async (t) => {
    connectTrap.install();
    t.after(() => Promise.all(admin.apps.map((app) => app.delete())));
    const firebaseProjectPath = writeTree({
      'package.json': JSON.stringify({ name: 'firebase-init-target' }),
      'service-account.json': JSON.stringify(buildDemoServiceAccount(PROJECT)),
      'node_modules/firebase-admin/package.json': JSON.stringify({ name: 'firebase-admin', main: 'index.js' }),
      'node_modules/firebase-admin/index.js': SECOND_COPY,
    }, 'omega-firebase-init-');

    const { admin: given, projectId } = await initFirebase({ firebaseProjectPath, emulator: false, env: ownEnv() });

    // By itself, never by a deep comparison: a diff of two whole SDKs says nothing
    assert.ok(given === admin, 'the copy the framework itself loads');
    assert.deepStrictEqual([projectId, ...given.apps.map((app) => app.options.credential.projectId)], [PROJECT, PROJECT]);
  });
});
