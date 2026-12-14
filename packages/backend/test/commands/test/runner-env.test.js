/**
 * Test: the env every process of a backend test run reads (`runEnv`), which the
 * verb sets in its own process and hands the kit's runner and each suite.
 *
 * Without the PROJECT the emulator hosts belong to, `GCLOUD_PROJECT` was empty
 * and the auth bulk-clear URL fell back to a default project, which the
 * emulator answers 200 for: the wipe cleared a store the run never touched.
 * The wipe's own behavior against a real emulator is test/runner/seed/wipe-auth-project.test.js.
 */
const assert = require('node:assert/strict');
const { runEnv } = require('../../../dist/cli/utils/test-run.js');
const { describe, test } = require('@omega.js/backend/test');

const PROJECT_ID = 'demo-omega-backend';

// A resolved run config the way the verb builds one (loadProjectConfig has
// already hard-failed on a missing cloud.config.projectId by this point).
const TEST_CONFIG = {
  cloud: { config: { projectId: PROJECT_ID } },
  emulatorPorts: { firestore: 8080, auth: 9099, hosting: 5002 },
};

describe('the test runner child is told which project it is testing', () => {
  test('the-command-exports-gcloud-project-from-the-resolved-config', () => {
    assert.strictEqual(runEnv(TEST_CONFIG).GCLOUD_PROJECT, PROJECT_ID);
  });

  test('the-emulator-hosts-still-ride-along-with-it', () => {
    const env = runEnv(TEST_CONFIG);

    assert.strictEqual(env.FIRESTORE_EMULATOR_HOST, '127.0.0.1:8080');
    assert.strictEqual(env.FIREBASE_AUTH_EMULATOR_HOST, '127.0.0.1:9099');
  });

  test('both-storage-clients-are-pointed-at-the-local-emulator', () => {
    // The plain @google-cloud/storage client reads a URL, firebase-admin a bare host.
    for (const [storage, port] of [[undefined, 9199], [9200, 9200]]) {
      const env = runEnv({ ...TEST_CONFIG, emulatorPorts: { ...TEST_CONFIG.emulatorPorts, storage } });

      assert.strictEqual(env.STORAGE_EMULATOR_HOST, `http://127.0.0.1:${port}`);
      assert.strictEqual(env.FIREBASE_STORAGE_EMULATOR_HOST, `127.0.0.1:${port}`);
    }
  });

  test('bumped-ports-and-the-project-id-travel-together', () => {
    // After a boot the run reads the RESOLVED ports; the project id is the same either way.
    const env = runEnv({ ...TEST_CONFIG, emulatorPorts: { firestore: 8081, auth: 9100, hosting: 5003 } });

    assert.strictEqual(env.GCLOUD_PROJECT, PROJECT_ID);
    assert.strictEqual(env.FIREBASE_AUTH_EMULATOR_HOST, '127.0.0.1:9100');
  });

  test('the-resolved-port-map-rides-along-with-the-command', () => {
    // Journey suites call route handlers IN-PROCESS, so a suite's omega builds
    // URLs from OMEGA_*_PORT exactly like a function worker does: unset, every
    // getter answers for the classic ports, a stack that may not be there.
    const env = runEnv({ ...TEST_CONFIG, emulatorPorts: { firestore: 8081, auth: 9100, hosting: 5003, functions: 5004 } });

    assert.strictEqual(env.OMEGA_HOSTING_PORT, '5003');
    assert.strictEqual(env.OMEGA_FUNCTIONS_PORT, '5004');
    assert.strictEqual(env.OMEGA_FIRESTORE_PORT, '8081');
  });

  test('the-https-front-is-never-handed-to-the-runner', () => {
    // `omega emulator` puts the mkcert proxy on the classic hosting port and
    // hosting on an internal plain one. A suite has no CA for that cert, so it
    // gets hosting's INTERNAL port and never the TLS front.
    const env = runEnv({ ...TEST_CONFIG, emulatorPorts: { firestore: 8080, auth: 9099, hosting: 5443, https: 5002 } });

    assert.strictEqual(env.OMEGA_HOSTING_PORT, '5443');
    assert.strictEqual(env.OMEGA_HTTPS_PORT, undefined);
  });
});
